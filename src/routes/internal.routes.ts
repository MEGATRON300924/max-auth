import { Router, raw } from "express";
import crypto from "crypto";
import jwt from "jsonwebtoken";
import { z } from "zod";
import { prisma } from "../database/prisma";
import { ok } from "../utils/response";
import { authenticateMaxService } from "../middleware/serviceAuthenticate";
import { personalizationController } from "../controllers/personalization.controller";
import { internalGoogleController } from "../controllers/internalGoogle.controller";
import { internalNotionController } from "../controllers/internalNotion.controller";
import { internalSlackController } from "../controllers/internalSlack.controller";
import { internalTrelloController } from "../controllers/internalTrello.controller";
import { internalSpotifyController } from "../controllers/internalSpotify.controller";
import { tiktokService } from "../services/tiktok.service";
import { escapeEmailHtml, mailService } from "../services/mail.service";
import { env } from "../config/env";
import { spotlightReviewAccessController } from "../controllers/spotlightReviewAccess.controller";
import { sanitizeDiagnosticPath } from "../utils/diagnostics";
import { maxCodeController } from "../controllers/maxCode.controller";
import { resolveSubscriptionEntitlement } from "../services/subscriptionEntitlement.service";
import { cloudinaryService } from "../services/cloudinary.service";

const router = Router();

// Trusted service-only identity lookup for external MAX channels (for example Discord).
function authenticateMaxServiceToken(req: import("express").Request, res: import("express").Response, next: import("express").NextFunction) {
  const supplied = req.header("x-max-auth-service-token") || "";
  const expected = env.MAX_AUTH_SERVICE_TOKEN || "";
  const left = Buffer.from(supplied);
  const right = Buffer.from(expected);
  if (!expected || left.length !== right.length || !crypto.timingSafeEqual(left, right)) {
    return res.status(401).json({ success: false, error: { code: "SERVICE_UNAUTHORIZED", message: "Invalid MAX service authorization." } });
  }
  next();
}

const diagnosticBatchSchema = z.object({
  events: z.array(z.object({
    method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"]),
    path: z.string().trim().min(1).max(1000),
    statusCode: z.number().int().min(100).max(599),
    durationMs: z.number().int().min(0).max(600000),
    occurredAt: z.string().datetime().optional(),
  }).strict()).min(1).max(50),
}).strict();

// MAX Backend sends only sanitised request metadata; no bodies, headers, IPs or user data.
router.post("/diagnostics/events", authenticateMaxServiceToken, async (req, res, next) => {
  const parsed = diagnosticBatchSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: { code: "INVALID_DIAGNOSTIC_BATCH", message: "A valid bounded diagnostics event batch is required." } });
  }
  try {
    const data = parsed.data.events.map((event) => {
      const path = sanitizeDiagnosticPath(event.path) || "/";
      return {
        userId: null,
        method: event.method,
        path: `/__service/max-backend${path.startsWith("/") ? path : `/${path}`}`.slice(0, 255),
        statusCode: event.statusCode,
        durationMs: event.durationMs,
        ...(event.occurredAt ? { createdAt: new Date(event.occurredAt) } : {}),
      };
    });
    const result = await prisma.usageEvent.createMany({ data });
    res.setHeader("Cache-Control", "no-store");
    return res.status(202).json({ success: true, data: { accepted: result.count } });
  } catch (error) {
    next(error);
  }
});

router.get("/identity/discord/:providerAccountId", authenticateMaxServiceToken, async (req, res, next) => {
  try {
    const providerAccountId = String(req.params.providerAccountId || "").trim();
    if (!/^\d{17,20}$/.test(providerAccountId)) {
      return res.status(400).json({ success: false, error: { code: "INVALID_DISCORD_ID", message: "A valid Discord account ID is required." } });
    }
    const account = await prisma.connectedAccount.findUnique({
      where: { provider_providerAccountId: { provider: "DISCORD", providerAccountId } },
      select: {
        user: { select: { id: true, username: true, displayName: true, avatarUrl: true, country: true, status: true } }
      }
    });
    if (!account || account.user.status !== "ACTIVE") {
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { matched: false, provider: "DISCORD", identityVerified: false });
    }
    res.setHeader("Cache-Control", "no-store");
    return ok(res, {
      matched: true,
      provider: "DISCORD",
      identityVerified: true,
      identity: {
        maxUserId: account.user.id,
        username: account.user.username,
        displayName: account.user.displayName?.trim() || account.user.username,
        avatarUrl: account.user.avatarUrl
      }
    });
  } catch (error) { next(error); }
});

router.use("/users/:userId", authenticateMaxService);

router.get("/users/:userId/trello/me", internalTrelloController.me);
router.get("/users/:userId/trello/boards", internalTrelloController.boards);
router.get("/users/:userId/trello/boards/:boardId/lists", internalTrelloController.lists);
router.get("/users/:userId/trello/boards/:boardId/cards", internalTrelloController.cards);
router.get("/users/:userId/trello/cards/:cardId", internalTrelloController.card);
router.post("/users/:userId/trello/search", internalTrelloController.search);
router.post("/users/:userId/trello/cards", internalTrelloController.createCard);
router.patch("/users/:userId/trello/cards/:cardId", internalTrelloController.updateCard);
router.post("/users/:userId/trello/cards/:cardId/comments", internalTrelloController.comment);
router.post("/users/:userId/trello/cards/:cardId/archive", internalTrelloController.archive);

const schoolLogoVerifySchema = z.object({
  publicId: z.string().trim().min(1).max(255),
  version: z.number().int().positive(),
  signature: z.string().regex(/^[a-f0-9]{40}$/i)
}).strict();

router.post("/users/:userId/schools/:schoolId/logo/upload-signature", async (req, res, next) => {
  try {
    const schoolId = z.string().uuid().parse(req.params.schoolId);
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { upload: cloudinaryService.createSchoolLogoUpload(schoolId) });
  } catch (error) { next(error); }
});

router.post("/users/:userId/schools/:schoolId/logo/verify", async (req, res, next) => {
  try {
    const schoolId = z.string().uuid().parse(req.params.schoolId);
    const input = schoolLogoVerifySchema.parse(req.body);
    const logo = await cloudinaryService.verifySchoolLogoUpload(schoolId, input);
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { logo });
  } catch (error) { next(error); }
});

router.delete("/users/:userId/schools/:schoolId/logo", async (req, res, next) => {
  try {
    const schoolId = z.string().uuid().parse(req.params.schoolId);
    const input = z.object({ publicId: z.string().trim().min(1).max(255) }).strict().parse(req.body);
    const result = await cloudinaryService.deleteSchoolLogo(schoolId, input.publicId);
    res.setHeader("Cache-Control", "no-store");
    return ok(res, result);
  } catch (error) { next(error); }
});


 // Public-profile affiliation lookup. This service-only endpoint returns no contact,
 // billing, legal-address, or private organisation data.
 router.get("/users/:userId/organisations", async (req, res, next) => {
   try {
     const memberships = await prisma.businessMembership.findMany({
       where: {
         userId: req.params.userId,
         status: "ACTIVE",
         business: {
           status: "ACTIVE",
           verificationStatus: "VERIFIED",
           emailVerifiedAt: { not: null }
         }
       },
       orderBy: { createdAt: "asc" },
       select: {
         role: true,
         createdAt: true,
         business: {
           select: {
             businessId: true,
             displayName: true,
             businessType: true,
             logoUrl: true
           }
         }
       }
     });
     res.setHeader("Cache-Control", "no-store");
     return ok(res, {
       organisations: memberships.map(({ role, createdAt, business }) => ({
         id: business.businessId,
         name: business.displayName,
         type: business.businessType.trim().toUpperCase() === "EDUCATION" ? "EDUCATION" : "BUSINESS",
         logoUrl: business.logoUrl,
         role,
         joinedAt: createdAt
       }))
     });
   } catch (error) { next(error); }
 });

router.post("/users/:userId/max-code/usage/consume", (req, res, next) => maxCodeController.consume(req, res, next));
router.post("/users/:userId/max-code/usage/release", (req, res, next) => maxCodeController.release(req, res, next));

const internalEmailSchema = z.object({
  to: z.string().trim().email().max(255),
  subject: z.string().trim().min(1).max(200),
  text: z.string().min(1).max(10000),
  html: z.string().max(30000).optional()
});

const partnerConnectorTokenSchema = z.object({
  applicationId: z.string().uuid(),
  linkId: z.string().uuid(),
  resourceId: z.string().trim().min(1).max(180).optional(),
  operation: z.enum(["servers.list", "servers.get", "console.read", "files.list", "files.read", "plugins.install", "config.write", "server.start", "server.stop", "server.restart"]),
  conversationId: z.string().trim().min(1).max(180),
  planId: z.string().trim().max(180).optional(),
  usageBudget: z.number().int().min(0).max(1000000).optional(),
  confirmed: z.boolean().default(false)
}).strict();

const connectorScopeByOperation: Record<z.infer<typeof partnerConnectorTokenSchema>["operation"], string> = {
  "servers.list": "hosting.servers.read",
  "servers.get": "hosting.servers.read",
  "console.read": "hosting.console.read",
  "files.list": "hosting.files.read",
  "files.read": "hosting.files.read",
  "plugins.install": "hosting.plugins.install",
  "config.write": "hosting.config.write",
  "server.start": "hosting.server.control",
  "server.stop": "hosting.server.control",
  "server.restart": "hosting.server.control"
};
const connectorWriteOperations = new Set(["plugins.install", "config.write", "server.start", "server.stop", "server.restart"]);

router.get("/users/:userId/partner-links", async (req, res, next) => {
  try {
    const links = await prisma.partnerAccountLink.findMany({
      where: {
        userId: req.params.userId,
        revokedAt: null,
        application: { status: "APPROVED", business: { status: "ACTIVE" } }
      },
      include: {
        application: {
          select: {
            id: true,
            integrationName: true,
            websiteUrl: true,
            connectorBaseUrl: true,
            approvedScopes: true,
            business: { select: { businessId: true, displayName: true } }
          }
        }
      },
      orderBy: { consentedAt: "desc" }
    });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { links: links.map((link) => ({
      id: link.id,
      partnerCustomerId: link.partnerCustomerId,
      externalAccountId: link.externalAccountId,
      consentedScopes: link.consentedScopes,
      consentedAt: link.consentedAt,
      partner: {
        applicationId: link.application.id,
        name: link.application.integrationName,
        websiteUrl: link.application.websiteUrl,
        connectorBaseUrl: link.application.connectorBaseUrl,
        businessId: link.application.business.businessId,
        businessName: link.application.business.displayName,
        approvedScopes: link.application.approvedScopes
      }
    })) });
  } catch (error) { next(error); }
});

router.post("/users/:userId/partner-connector-token", async (req, res, next) => {
  try {
    const parsed = partnerConnectorTokenSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: { code: "INVALID_PARTNER_OPERATION", message: "A valid partner operation context is required." } });
    const data = parsed.data;
    const requiredScope = connectorScopeByOperation[data.operation];
    if (connectorWriteOperations.has(data.operation) && !data.confirmed) {
      return res.status(409).json({ success: false, error: { code: "PARTNER_CONFIRMATION_REQUIRED", message: "A confirmed user action is required for this partner operation." } });
    }
    if (data.operation !== "servers.list" && !data.resourceId) {
      return res.status(400).json({ success: false, error: { code: "PARTNER_RESOURCE_REQUIRED", message: "A verified server resource ID is required for this operation." } });
    }
    const [application, link] = await Promise.all([
      prisma.partnerIntegrationApplication.findUnique({
        where: { id: data.applicationId },
        include: { business: { select: { businessId: true, status: true } } }
      }),
      prisma.partnerAccountLink.findFirst({
        where: { id: data.linkId, applicationId: data.applicationId, userId: req.params.userId, revokedAt: null }
      })
    ]);
    if (!application || application.status !== "APPROVED" || application.business.status !== "ACTIVE" || !application.connectorBaseUrl?.startsWith("https://")) {
      return res.status(403).json({ success: false, error: { code: "PARTNER_INTEGRATION_INACTIVE", message: "This partner integration is not active or has no approved connector URL." } });
    }
    if (!link) return res.status(403).json({ success: false, error: { code: "PARTNER_ACCOUNT_LINK_INACTIVE", message: "The linked customer account is not active for this MAX user." } });
    if (!application.approvedScopes.includes(requiredScope)) {
      return res.status(403).json({ success: false, error: { code: "PARTNER_SCOPE_NOT_APPROVED", message: "This partner operation requires a scope that has not been approved." } });
    }
    if (!link.consentedScopes.includes(requiredScope)) {
      return res.status(403).json({ success: false, error: { code: "PARTNER_SCOPE_NOT_CONSENTED", message: "The MAX user has not consented to this hosting permission." } });
    }
    if (!env.OIDC_PRIVATE_KEY || !env.OIDC_ISSUER) {
      return res.status(503).json({ success: false, error: { code: "PARTNER_SIGNING_NOT_CONFIGURED", message: "MAX partner connector signing is not configured." } });
    }
    const token = jwt.sign({
      sub: req.params.userId,
      partner_application_id: application.id,
      business_id: application.business.businessId,
      business_record_id: application.businessId,
      linked_account_id: link.id,
      partner_customer_id: link.partnerCustomerId,
      external_account_id: link.externalAccountId,
      resource_id: data.resourceId,
      scope: requiredScope,
      operation: data.operation,
      conversation_id: data.conversationId,
      plan_id: data.planId,
      usage_budget: data.usageBudget,
      jti: crypto.randomUUID()
    }, env.OIDC_PRIVATE_KEY.replace(/\\n/g, "\n"), {
      algorithm: "RS256",
      issuer: env.OIDC_ISSUER,
      audience: application.business.businessId,
      keyid: env.OIDC_KEY_ID,
      expiresIn: 60
    });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { connectorBaseUrl: application.connectorBaseUrl, token, expiresIn: 60, audience: application.business.businessId, operation: data.operation, scope: requiredScope });
  } catch (error) { next(error); }
});

router.get("/users/:userId/spotlight-entity-access", spotlightReviewAccessController.servicePermission);

router.get("/users/:userId/lookup/username/:username", async (req, res, next) => {
  try {
    const username = String(req.params.username || "").trim();
    if (!/^[a-zA-Z0-9_.]{3,32}$/.test(username)) {
      return res.status(400).json({ success: false, error: { code: "INVALID_USERNAME", message: "A valid MAX Auth username is required." } });
    }
    const user = await prisma.user.findFirst({
      where: { username: { equals: username, mode: "insensitive" }, status: "ACTIVE" },
      select: { id: true, username: true, displayName: true, avatarUrl: true }
    });
    if (!user) return res.status(404).json({ success: false, error: { code: "USER_NOT_FOUND", message: "Active MAX Auth account not found." } });
    return ok(res, { user: { id: user.id, username: user.username, displayName: user.displayName?.trim() || user.username, avatarUrl: user.avatarUrl } });
  } catch (error) { next(error); }
});

router.get("/users/:userId/search/username", async (req, res, next) => {
  try {
    const query = String(req.query.q || "").trim();
    if (!/^[a-zA-Z0-9_.]{2,32}$/.test(query)) {
      return res.status(400).json({ success: false, error: { code: "INVALID_USERNAME_QUERY", message: "Enter at least two valid username characters." } });
    }
    const users = await prisma.user.findMany({
      where: {
        status: "ACTIVE",
        id: { not: req.params.userId },
        username: { startsWith: query, mode: "insensitive" }
      },
      select: { id: true, username: true, displayName: true, avatarUrl: true },
      orderBy: { username: "asc" },
      take: 8
    });
    return ok(res, { users: users.map(user => ({ id: user.id, username: user.username, displayName: user.displayName?.trim() || user.username, avatarUrl: user.avatarUrl })) });
  } catch (error) { next(error); }
});

// Minimal household-safe identity fields for trusted MAX ecosystem services.
router.get("/users/:userId/profile", async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.userId },
      select: { id: true, username: true, displayName: true, avatarUrl: true, country: true, status: true }
    });
    if (!user || user.status !== "ACTIVE") {
      return res.status(404).json({ success: false, error: { code: "USER_NOT_FOUND", message: "Active MAX Auth profile not found." } });
    }
    return ok(res, {
      profile: {
        userId: user.id,
        username: user.username,
        displayName: user.displayName?.trim() || user.username,
        avatarUrl: user.avatarUrl,
        country: user.country
      }
    });
  } catch (error) { next(error); }
});

const schoolRequestNotificationSchema = z.object({
  suggestionId: z.string().uuid(),
  schoolName: z.string().trim().min(2).max(200),
  address: z.string().trim().max(300).optional(),
  phone: z.string().trim().max(40).optional(),
  schoolEmail: z.string().trim().email().max(255).optional(),
  website: z.string().trim().url().max(500).optional(),
  explanation: z.string().trim().max(2000).optional(),
  requesterName: z.string().trim().max(200).optional(),
  requesterEmail: z.string().trim().email().max(255).optional(),
  requesterSubject: z.string().trim().min(1).max(255),
  submittedAt: z.string().datetime()
}).strict();

// School request notifications are sent only by trusted MAX ecosystem services.
// Recipients are controlled by MAX Auth environment configuration, never by the caller.
router.post("/school-requests/notify", authenticateMaxServiceToken, async (req, res, next) => {
  const parsed = schoolRequestNotificationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: { code: "INVALID_SCHOOL_REQUEST_NOTIFICATION", message: "A valid school request notification payload is required." } });
  }
  if (env.MAIL_PROVIDER !== "resend" || !env.RESEND_API_KEY) {
    return res.status(503).json({ success: false, error: { code: "EMAIL_DELIVERY_NOT_CONFIGURED", message: "MAX Auth email delivery is not configured. Configure MAIL_PROVIDER=resend and RESEND_API_KEY." } });
  }
  if (env.SCHOOL_REQUEST_NOTIFY_EMAILS.length === 0) {
    return res.status(503).json({ success: false, error: { code: "SCHOOL_REQUEST_RECIPIENTS_NOT_CONFIGURED", message: "No school request notification recipients are configured." } });
  }

  const data = parsed.data;
  const rows: Array<[string, string]> = [
    ["School", data.schoolName],
    ["Address", data.address || "Not provided"],
    ["Phone", data.phone || "Not provided"],
    ["School email", data.schoolEmail || "Not provided"],
    ["Website", data.website || "Not provided"],
    ["Additional information", data.explanation || "None"],
    ["Requester name", data.requesterName || "Not provided"],
    ["Requester email", data.requesterEmail || "Not provided"],
    ["MAX subject ID", data.requesterSubject],
    ["Suggestion ID", data.suggestionId],
    ["Submitted", data.submittedAt]
  ];
  const textBody = ["A student submitted a request to add a school to MAX AI for Schools.", "", ...rows.map(([label, value]) => label + ": " + value)].join("\n");
  const htmlBody = `<h2>New MAX AI for Schools request</h2><p>This is a request for review. The school has not been registered automatically.</p><table>` +
    rows.map(([label, value]) => `<tr><th align="left" style="padding:6px 12px 6px 0">${escapeEmailHtml(label)}</th><td style="padding:6px 0">${escapeEmailHtml(value)}</td></tr>`).join("") +
    `</table>`;

  try {
    await mailService.send({
      to: env.SCHOOL_REQUEST_NOTIFY_EMAILS,
      subject: "New MAX AI for Schools request: " + data.schoolName,
      text: textBody,
      html: htmlBody
    });
    return ok(res, { sent: true, recipientCount: env.SCHOOL_REQUEST_NOTIFY_EMAILS.length });
  } catch (error) {
    return next(error);
  }
});

router.post("/users/:userId/email/send", async (req, res, next) => {
  const parsed = internalEmailSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ success: false, error: { code: "INVALID_EMAIL_PAYLOAD", message: "A recipient, subject, and message are required." } });
  if (env.MAIL_PROVIDER !== "resend" || !env.RESEND_API_KEY) {
    return res.status(503).json({ success: false, error: { code: "EMAIL_DELIVERY_NOT_CONFIGURED", message: "MAX Auth email delivery is not configured for production. Configure MAIL_PROVIDER=resend, RESEND_API_KEY, and MAIL_FROM in the MAX Auth service." } });
  }
  try {
    await mailService.send(parsed.data);
    return ok(res, { sent: true });
  } catch (error) {
    return next(error);
  }
});

router.get("/users/:userId/family-status", async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({ where: { id: req.params.userId }, select: { id: true, status: true } });
    if (!user) return res.status(404).json({ success: false, error: { code: "USER_NOT_FOUND", message: "MAX Auth account not found." } });
    const consent = await prisma.familyConsentRequest.findUnique({ where: { childUserId: user.id }, select: { ageGroup: true, status: true } });
    return ok(res, { accountStatus: user.status, ageGroup: consent?.ageGroup ?? null, parentalConsentStatus: consent?.status ?? null, canUseAdultRole: user.status === "ACTIVE" && consent === null });
  } catch (error) { next(error); }
});

router.get("/users/:userId/personalization", personalizationController.snapshot);
router.patch("/users/:userId/personalization", personalizationController.updateProfile);
router.patch("/users/:userId/personalization/services/:provider", personalizationController.updateServiceSignals);

router.get("/users/:userId/slack/me", internalSlackController.me);
router.get("/users/:userId/slack/channels", internalSlackController.channels);
router.get("/users/:userId/slack/users", internalSlackController.users);
router.get("/users/:userId/slack/channels/:channelId/history", internalSlackController.history);
router.get("/users/:userId/slack/channels/:channelId/threads/:threadTs", internalSlackController.replies);
router.post("/users/:userId/slack/search", internalSlackController.search);
router.post("/users/:userId/slack/messages", internalSlackController.send);

router.get("/users/:userId/notion/me", internalNotionController.me);
router.post("/users/:userId/notion/search", internalNotionController.search);
router.get("/users/:userId/notion/pages/:pageId", internalNotionController.page);
router.get("/users/:userId/notion/blocks/:blockId/children", internalNotionController.blockChildren);
router.post("/users/:userId/notion/blocks/:blockId/children", internalNotionController.appendBlockChildren);
router.patch("/users/:userId/notion/blocks/:blockId", internalNotionController.updateBlock);
router.post("/users/:userId/notion/pages", internalNotionController.createPage);
router.patch("/users/:userId/notion/pages/:pageId", internalNotionController.updatePage);
router.post("/users/:userId/notion/data-sources/:dataSourceId/query", internalNotionController.queryDataSource);


router.get("/users/:userId/google/calendar", internalGoogleController.calendars);
router.get("/users/:userId/google/calendar/events", internalGoogleController.calendarEvents);
router.post("/users/:userId/google/calendar/events", internalGoogleController.createCalendarEvent);
router.patch("/users/:userId/google/calendar/events/:eventId", internalGoogleController.updateCalendarEvent);
router.delete("/users/:userId/google/calendar/events/:eventId", internalGoogleController.deleteCalendarEvent);

router.put("/users/:userId/google/drive/upload", raw({ type: "application/octet-stream", limit: "25mb" }), internalGoogleController.uploadDriveBinary);
router.get("/users/:userId/google/drive/files/:fileId/content", internalGoogleController.downloadDriveBinary);
router.get("/users/:userId/google/drive/files", internalGoogleController.driveFiles);
router.get("/users/:userId/google/drive/files/:fileId", internalGoogleController.driveFile);
router.post("/users/:userId/google/drive/files", internalGoogleController.createDriveFile);
router.patch("/users/:userId/google/drive/files/:fileId", internalGoogleController.updateDriveFile);
router.delete("/users/:userId/google/drive/files/:fileId", internalGoogleController.deleteDriveFile);

router.post("/users/:userId/google/docs", internalGoogleController.createDoc);
router.get("/users/:userId/google/docs/:documentId", internalGoogleController.doc);
router.post("/users/:userId/google/docs/:documentId/batchUpdate", internalGoogleController.updateDoc);

router.get("/users/:userId/google/sheets/:spreadsheetId", internalGoogleController.sheet);
router.put("/users/:userId/google/sheets/:spreadsheetId/values", internalGoogleController.updateSheet);

router.get("/users/:userId/google/slides/:presentationId", internalGoogleController.slides);
router.post("/users/:userId/google/slides/:presentationId/batchUpdate", internalGoogleController.updateSlides);

router.get("/users/:userId/google/gmail/drafts", internalGoogleController.gmailDrafts);
router.get("/users/:userId/google/gmail/drafts/:draftId", internalGoogleController.gmailDraft);
router.post("/users/:userId/google/gmail/drafts", internalGoogleController.gmailCreateDraft);
router.put("/users/:userId/google/gmail/drafts/:draftId", internalGoogleController.gmailUpdateDraft);
router.post("/users/:userId/google/gmail/drafts/:draftId/send", internalGoogleController.gmailSendDraft);
router.delete("/users/:userId/google/gmail/drafts/:draftId", internalGoogleController.gmailDeleteDraft);

router.get("/users/:userId/google/gmail/messages", internalGoogleController.gmailMessages);
router.get("/users/:userId/google/gmail/messages/:messageId", internalGoogleController.gmailMessage);
router.post("/users/:userId/google/gmail/messages/send", internalGoogleController.gmailSend);
router.post("/users/:userId/google/gmail/messages/:messageId/modify", internalGoogleController.gmailModify);

router.get("/users/:userId/google/tasks/lists", internalGoogleController.taskLists);
router.get("/users/:userId/google/tasks", internalGoogleController.tasks);
router.post("/users/:userId/google/tasks", internalGoogleController.createTask);
router.patch("/users/:userId/google/tasks/:taskId", internalGoogleController.updateTask);
router.delete("/users/:userId/google/tasks/:taskId", internalGoogleController.deleteTask);

router.get("/users/:userId/google/contacts", internalGoogleController.contacts);
router.get("/users/:userId/google/contacts/search", internalGoogleController.searchContacts);
router.get("/users/:userId/google/contacts/contact", internalGoogleController.getContact);
router.post("/users/:userId/google/contacts", internalGoogleController.createContact);
router.patch("/users/:userId/google/contacts/contact", internalGoogleController.updateContact);
router.delete("/users/:userId/google/contacts/contact", internalGoogleController.deleteContact);

router.get("/users/:userId/google/youtube/channels", internalGoogleController.youtubeChannels);
router.get("/users/:userId/google/youtube/subscriptions", internalGoogleController.youtubeSubscriptions);
router.get("/users/:userId/google/youtube/search", internalGoogleController.youtubeSearch);
router.get("/users/:userId/google/youtube/videos", internalGoogleController.youtubeVideos);


router.get("/users/:userId/tiktok/me", async (req, res, next) => {
  try {
    const profile = await tiktokService.me(req.params.userId);
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { profile });
  } catch (error) { next(error); }
});
router.get("/users/:userId/tiktok/videos", async (req, res, next) => {
  try {
    const videos = await tiktokService.videos(req.params.userId);
    res.setHeader("Cache-Control", "no-store");
    return ok(res, videos);
  } catch (error) { next(error); }
});

router.get("/users/:userId/spotify/search", internalSpotifyController.search);
router.get("/users/:userId/spotify/me", internalSpotifyController.me);
router.get("/users/:userId/spotify/saved", internalSpotifyController.saved);
router.get("/users/:userId/spotify/playlists", internalSpotifyController.playlists);
router.get("/users/:userId/spotify/top/artists", internalSpotifyController.topArtists);
router.get("/users/:userId/spotify/top/tracks", internalSpotifyController.topTracks);
router.get("/users/:userId/spotify/recently-played", internalSpotifyController.recentlyPlayed);
router.get("/users/:userId/spotify/player", internalSpotifyController.currentlyPlaying);
router.put("/users/:userId/spotify/player/play", internalSpotifyController.play);
router.put("/users/:userId/spotify/player/pause", internalSpotifyController.pause);
router.post("/users/:userId/spotify/player/next", internalSpotifyController.next);
router.post("/users/:userId/spotify/player/previous", internalSpotifyController.previous);

router.get("/users/:userId/family-shares", async (req, res, next) => {
  try {
    const ownerUserId = req.params.userId;
    const entitlement = await resolveSubscriptionEntitlement(ownerUserId);
    const eligible = entitlement.tier !== "FREE";
    const shares = await prisma.maxHomeFamilyShare.findMany({
      where: { ownerUserId, status: "ACTIVE" },
      include: { member: { select: { id: true, username: true, displayName: true } } },
      orderBy: { grantedAt: "asc" }
    });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { eligible, ownerPlan: eligible ? entitlement.tier : null, limit: 4, used: shares.length, available: Math.max(0, 4 - shares.length), shares });
  } catch (error) { next(error); }
});

router.post("/users/:userId/family-shares", async (req, res, next) => {
  try {
    const parsed = z.object({ memberUserId: z.string().uuid() }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: { code: "INVALID_FAMILY_MEMBER", message: "Choose a valid MAX account." } });
    const ownerUserId = req.params.userId;
    const memberUserId = parsed.data.memberUserId;
    if (ownerUserId === memberUserId) return res.status(400).json({ success: false, error: { code: "CANNOT_SHARE_WITH_SELF", message: "You cannot share your plan with yourself." } });
    const entitlement = await resolveSubscriptionEntitlement(ownerUserId);
    if (entitlement.tier === "FREE") {
      return res.status(403).json({ success: false, error: { code: "FAMILY_SHARING_NOT_ELIGIBLE", message: "An active paid MAX subscription or complimentary plan grant is required." } });
    }
    const member = await prisma.user.findUnique({ where: { id: memberUserId }, select: { id: true, status: true } });
    if (!member || member.status !== "ACTIVE") return res.status(404).json({ success: false, error: { code: "FAMILY_MEMBER_NOT_FOUND", message: "That active MAX account could not be found." } });
    const existing = await prisma.maxHomeFamilyShare.findUnique({ where: { memberUserId } });
    if (existing?.status === "ACTIVE" && existing.ownerUserId !== ownerUserId) return res.status(409).json({ success: false, error: { code: "FAMILY_MEMBER_ALREADY_SHARED", message: "This account already receives sharing from another family head." } });
    const count = await prisma.maxHomeFamilyShare.count({ where: { ownerUserId, status: "ACTIVE" } });
    if ((!existing || existing.status !== "ACTIVE") && count >= 4) return res.status(409).json({ success: false, error: { code: "FAMILY_SHARE_LIMIT_REACHED", message: "The extended-family sharing limit has been reached." } });
    const share = existing
      ? await prisma.maxHomeFamilyShare.update({ where: { id: existing.id }, data: { ownerUserId, status: "ACTIVE", grantedAt: new Date(), revokedAt: null } })
      : await prisma.maxHomeFamilyShare.create({ data: { ownerUserId, memberUserId } });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { shared: true, share }, 201);
  } catch (error) { next(error); }
});

router.delete("/users/:userId/family-shares/:memberUserId", async (req, res, next) => {
  try {
    const result = await prisma.maxHomeFamilyShare.updateMany({
      where: { ownerUserId: req.params.userId, memberUserId: req.params.memberUserId, status: "ACTIVE" },
      data: { status: "REVOKED", revokedAt: new Date() }
    });
    if (!result.count) return res.status(404).json({ success: false, error: { code: "FAMILY_SHARE_NOT_FOUND", message: "That family share is not active." } });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { revoked: true, memberUserId: req.params.memberUserId });
  } catch (error) { next(error); }
});

router.get("/users/:userId/subscription-entitlements", async (req, res, next) => {
  try {
    const userId = req.params.userId;
    const entitlement = await resolveSubscriptionEntitlement(userId);
    const { subscription } = entitlement;
    const familyShare = await prisma.maxHomeFamilyShare.findUnique({
      where: { memberUserId: userId },
      include: { owner: { select: { username: true } } }
    });
    let sharedHomeEntitlement = false;
    let sharedBy: string | null = null;
    if (familyShare?.status === "ACTIVE") {
      const ownerEntitlement = await resolveSubscriptionEntitlement(familyShare.ownerUserId);
      sharedHomeEntitlement = ownerEntitlement.tier !== "FREE";
      if (sharedHomeEntitlement) sharedBy = familyShare.owner.username;
      else await prisma.maxHomeFamilyShare.updateMany({ where: { id: familyShare.id, status: "ACTIVE" }, data: { status: "SUSPENDED" } });
    }
    res.setHeader("Cache-Control", "no-store");
    return ok(res, {
      userId,
      tier: entitlement.tier,
      source: entitlement.source,
      limits: entitlement.plan.limits,
      features: entitlement.plan.features,
      subscriptionStatus: subscription?.status ?? (["ADMIN_GRANT", "OWNER"].includes(entitlement.source) ? "COMPLIMENTARY" : "FREE"),
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
      maxHomePremium: sharedHomeEntitlement || ["PLUS", "PRO", "ULTRA", "ONE"].includes(entitlement.tier),
      maxHomeShared: sharedHomeEntitlement,
      maxHomeSharedBy: sharedBy
    });
  } catch (error) { next(error); }
});


const maxConnectProvisionSchema = z.object({
  applicationId: z.string().uuid(),
  conversationId: z.string().trim().min(1).max(180),
  confirmed: z.literal(true),
  displayName: z.string().trim().min(1).max(120).optional()
}).strict();

router.get("/users/:userId/partner-services", async (req, res, next) => {
  try {
    const query = String(req.query.q || "").trim().slice(0, 100);
    const applications = await prisma.partnerIntegrationApplication.findMany({
      where: {
        status: "APPROVED",
        approvedScopes: { has: "partner.accounts.provision" },
        business: { status: "ACTIVE", verificationStatus: "VERIFIED" },
        ...(query ? { OR: [
          { integrationName: { contains: query, mode: "insensitive" } },
          { description: { contains: query, mode: "insensitive" } },
          { business: { displayName: { contains: query, mode: "insensitive" } } }
        ] } : {})
      },
      select: {
        id: true, integrationName: true, websiteUrl: true, description: true,
        connectorBaseUrl: true, approvedScopes: true,
        business: { select: { businessId: true, displayName: true } }
      },
      orderBy: { integrationName: "asc" },
      take: 30
    });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { services: applications.map((app) => ({
      applicationId: app.id, name: app.integrationName, websiteUrl: app.websiteUrl,
      description: app.description, connectorBaseUrl: app.connectorBaseUrl,
      approvedScopes: app.approvedScopes,
      business: { id: app.business.businessId, name: app.business.displayName }
    })) });
  } catch (error) { next(error); }
});

router.post("/users/:userId/partner-provision-token", async (req, res, next) => {
  try {
    const parsed = maxConnectProvisionSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: { code: "INVALID_PROVISION_REQUEST", message: "A confirmed MAX Connect provisioning request is required." } });
    const data = parsed.data;
    const [application, user] = await Promise.all([
      prisma.partnerIntegrationApplication.findUnique({
        where: { id: data.applicationId },
        include: { business: { select: { businessId: true, status: true, verificationStatus: true } } }
      }),
      prisma.user.findUnique({ where: { id: req.params.userId }, select: { id: true, status: true } })
    ]);
    if (!user || user.status !== "ACTIVE") return res.status(404).json({ success: false, error: { code: "MAX_USER_NOT_FOUND", message: "The MAX account is unavailable." } });
    if (!application || application.status !== "APPROVED" || application.business.status !== "ACTIVE" ||
        application.business.verificationStatus !== "VERIFIED" || !application.connectorBaseUrl?.startsWith("https://") ||
        !application.approvedScopes.includes("partner.accounts.provision")) {
      return res.status(403).json({ success: false, error: { code: "MAX_CONNECT_PARTNER_INACTIVE", message: "This partner is not approved for MAX Connect account provisioning." } });
    }
    if (!env.OIDC_PRIVATE_KEY || !env.OIDC_ISSUER) return res.status(503).json({ success: false, error: { code: "MAX_CONNECT_SIGNING_NOT_CONFIGURED", message: "MAX Connect signing is not configured." } });
    const token = jwt.sign({
      sub: user.id,
      purpose: "max_connect_account_provision",
      partner_application_id: application.id,
      business_id: application.business.businessId,
      scope: "partner.accounts.provision",
      conversation_id: data.conversationId,
      display_name: data.displayName,
      jti: crypto.randomUUID()
    }, env.OIDC_PRIVATE_KEY.replace(/\\n/g, "\n"), {
      algorithm: "RS256", issuer: env.OIDC_ISSUER,
      audience: application.business.businessId, keyid: env.OIDC_KEY_ID, expiresIn: 60
    });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { connectorBaseUrl: application.connectorBaseUrl, token, expiresIn: 60, audience: application.business.businessId });
  } catch (error) { next(error); }
});

router.post("/users/:userId/partner-account-links", async (req, res, next) => {
  try {
    const schema = z.object({
      applicationId: z.string().uuid(),
      partnerCustomerId: z.string().trim().min(1).max(180),
      externalAccountId: z.string().trim().min(1).max(180).optional(),
      confirmed: z.literal(true)
    }).strict();
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: { code: "INVALID_PARTNER_ACCOUNT_LINK", message: "A confirmed partner account link is required." } });
    const data = parsed.data;
    const [application, user] = await Promise.all([
      prisma.partnerIntegrationApplication.findUnique({
        where: { id: data.applicationId },
        include: { business: { select: { status: true, verificationStatus: true } } }
      }),
      prisma.user.findUnique({ where: { id: req.params.userId }, select: { id: true, status: true } })
    ]);
    if (!user || user.status !== "ACTIVE") return res.status(404).json({ success: false, error: { code: "MAX_USER_NOT_FOUND", message: "The MAX account is unavailable." } });
    if (!application || application.status !== "APPROVED" || application.business.status !== "ACTIVE" ||
        application.business.verificationStatus !== "VERIFIED" || !application.approvedScopes.includes("partner.accounts.provision")) {
      return res.status(403).json({ success: false, error: { code: "MAX_CONNECT_PARTNER_INACTIVE", message: "This partner is not approved for MAX Connect account provisioning." } });
    }
    const existing = await prisma.partnerAccountLink.findUnique({
      where: { applicationId_partnerCustomerId: { applicationId: application.id, partnerCustomerId: data.partnerCustomerId } }
    });
    if (existing && !existing.revokedAt && existing.userId !== user.id) {
      return res.status(409).json({ success: false, error: { code: "PARTNER_ACCOUNT_ALREADY_LINKED", message: "This partner account is already linked to another MAX account." } });
    }
    const link = await prisma.partnerAccountLink.upsert({
      where: { applicationId_partnerCustomerId: { applicationId: application.id, partnerCustomerId: data.partnerCustomerId } },
      create: {
        applicationId: application.id, userId: user.id, partnerCustomerId: data.partnerCustomerId,
        externalAccountId: data.externalAccountId || null,
        consentedScopes: ["partner.accounts.provision"], consentedAt: new Date()
      },
      update: {
        userId: user.id, externalAccountId: data.externalAccountId || null,
        consentedScopes: ["partner.accounts.provision"], consentedAt: new Date(), revokedAt: null
      }
    });
    await prisma.auditLog.create({ data: { userId: user.id, action: "ADMIN_ACTION", metadata: {
      action: "MAX_CONNECT_ACCOUNT_PROVISIONED", applicationId: application.id,
      partnerCustomerId: link.partnerCustomerId, linkId: link.id
    } } });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { link: { id: link.id, partnerCustomerId: link.partnerCustomerId, externalAccountId: link.externalAccountId, linked: true } }, 201);
  } catch (error) { next(error); }
});

export default router;