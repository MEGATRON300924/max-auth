import { Router } from "express";
import { authenticateSubscription } from "../middleware/authenticateSubscription";
import { integrationsController } from "../controllers/integrations.controller";
import { slackController } from "../controllers/slack.controller";
import { notionController } from "../controllers/notion.controller";
import { linearController } from "../controllers/linear.controller";
import { trelloController } from "../controllers/trello.controller";
import { zoomController } from "../controllers/zoom.controller";
import { oauthRateLimiter } from "../middleware/rateLimiter";
import { integrationEntitlementService } from "../services/integrationEntitlement.service";
import { AppError } from "../utils/AppError";
import type { IntegrationPermission } from "../services/integrationEntitlement.service";

const router = Router();

function requireNotionPermission(permission: IntegrationPermission) {
  return async (req: import("express").Request, _res: import("express").Response, next: import("express").NextFunction) => {
    try {
      await integrationEntitlementService.authorize(req.user!.sub, "notion", permission);
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

function requireTrelloPermission(permission: IntegrationPermission) {
  return async (req: import("express").Request, _res: import("express").Response, next: import("express").NextFunction) => {
    try { await integrationEntitlementService.authorize(req.user!.sub, "trello", permission); return next(); }
    catch (error) { return next(error); }
  };
}

function requireZoomPermission(permission: IntegrationPermission) {
  return async (req: import("express").Request, _res: import("express").Response, next: import("express").NextFunction) => {
    try { await integrationEntitlementService.authorize(req.user!.sub, "zoom", permission); return next(); }
    catch (error) { return next(error); }
  };
}

function requireLinearPermission(permission: IntegrationPermission) {
  return async (req: import("express").Request, _res: import("express").Response, next: import("express").NextFunction) => {
    try { await integrationEntitlementService.authorize(req.user!.sub, "linear", permission); return next(); }
    catch (error) { return next(error); }
  };
}

// Slack OAuth callback. The callback validates the one-time
// state and browser-binding cookie created by the authenticated connect route.
router.get("/slack/callback", slackController.callback);
router.get("/notion/callback", notionController.callback);
router.get("/linear/callback", linearController.callback);
router.get("/trello/callback", trelloController.callback);
router.get("/zoom/callback", zoomController.callback);

router.use(authenticateSubscription);
router.get("/slack/connect", oauthRateLimiter, slackController.connect);
router.get("/notion/connect", oauthRateLimiter, requireNotionPermission("READ"), notionController.connect);
router.get("/linear/connect", oauthRateLimiter, requireLinearPermission("READ"), linearController.connect);
router.get("/trello/connect", oauthRateLimiter, requireTrelloPermission("READ"), trelloController.connect);
router.get("/zoom/connect", oauthRateLimiter, requireZoomPermission("READ"), zoomController.connect);
router.post("/zoom/meeting-sdk/session", oauthRateLimiter, requireZoomPermission("READ"), zoomController.meetingSdkSession);
router.get("/zoom/me", requireZoomPermission("READ"), zoomController.me);
router.get("/zoom/meetings", requireZoomPermission("READ"), zoomController.meetings);
router.get("/zoom/meetings/:meetingId", requireZoomPermission("READ"), zoomController.meeting);
router.get("/zoom/meetings/:meetingId/participants", requireZoomPermission("READ"), zoomController.participants);
router.post("/zoom/meetings", requireZoomPermission("WRITE"), zoomController.createMeeting);
router.patch("/zoom/meetings/:meetingId", requireZoomPermission("WRITE"), zoomController.updateMeeting);
router.delete("/zoom/meetings/:meetingId", requireZoomPermission("EXECUTE"), zoomController.deleteMeeting);
router.get("/zoom/recordings", requireZoomPermission("READ"), zoomController.recordings);
router.get("/zoom/meetings/:meetingId/transcript", requireZoomPermission("READ"), zoomController.transcript);
router.get("/linear/me", requireLinearPermission("READ"), linearController.me);
router.get("/linear/teams", requireLinearPermission("READ"), linearController.teams);
router.get("/linear/projects", requireLinearPermission("READ"), linearController.projects);
router.get("/linear/cycles", requireLinearPermission("READ"), linearController.cycles);
router.get("/linear/issues", requireLinearPermission("READ"), linearController.issues);
router.post("/linear/issues", requireLinearPermission("WRITE"), linearController.createIssue);
router.patch("/linear/issues/:issueId", requireLinearPermission("WRITE"), linearController.updateIssue);
router.post("/linear/issues/:issueId/comments", requireLinearPermission("WRITE"), linearController.createComment);
router.get("/notion/me", requireNotionPermission("READ"), notionController.me);
router.post("/notion/search", requireNotionPermission("READ"), notionController.search);
router.get("/notion/pages/:pageId", requireNotionPermission("READ"), notionController.retrievePage);
router.get("/notion/blocks/:blockId/children", requireNotionPermission("READ"), notionController.blockChildren);
router.post("/notion/pages", requireNotionPermission("WRITE"), notionController.createPage);
router.patch("/notion/pages/:pageId", requireNotionPermission("WRITE"), notionController.updatePage);
router.post("/notion/data-sources/:dataSourceId/query", requireNotionPermission("READ"), notionController.queryDataSource);
router.get("/catalog", integrationsController.catalog);
router.get("/entitlements", integrationsController.entitlements);
router.get("/:integrationId/entitlement", integrationsController.entitlement);

export default router;
