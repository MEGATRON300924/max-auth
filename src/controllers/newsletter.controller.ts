import { createHash } from "crypto";
import { Request, Response, NextFunction } from "express";
import { prisma } from "../database/prisma";
import { ok } from "../utils/response";
import { mailService } from "../services/mail.service";
import { logger } from "../utils/logger";

const SOURCE = "MAX AI Ecosystem Waitlist";

function originGuard(req: Request, res: Response, next: NextFunction) {
  const origin = req.get("origin");
  if (origin && !["https://max-ai.name.ng", "https://www.max-ai.name.ng"].includes(origin)) {
    return res.status(403).json({ success: false, error: { code: "ORIGIN_NOT_ALLOWED", message: "This website is not allowed to register newsletter subscribers." } });
  }
  res.setHeader("Vary", "Origin");
  return next();
}

function confirmationEmail(email: string) {
  const subject = "You’re on the MAX AI Ecosystem waitlist";
  const text = [
    "Thanks for joining the MAX AI Ecosystem waitlist.",
    "",
    "Your email address has been added successfully. We’ll send you an email when the MAX AI Ecosystem is released, along with important launch updates.",
    "",
    "You don’t need to create a MAX Auth account to join the waitlist. You can create one when the ecosystem is available if you choose.",
    "",
    "Thanks,",
    "The MAX AI Team",
    "The Tron Forge Limited",
    "https://max-ai.name.ng",
  ].join("\n");
  const html = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${subject}</title></head>
<body style="margin:0;background:#f5f7fa;font-family:Arial,Helvetica,sans-serif;color:#171717">
  <div style="max-width:600px;margin:40px auto;padding:0 16px">
    <div style="background:#fff;border:1px solid #e5e7eb;border-radius:12px;padding:32px">
      <p style="margin:0 0 24px;font-size:13px;font-weight:700;letter-spacing:.08em;color:#2563eb">MAX AI ECOSYSTEM</p>
      <h1 style="margin:0 0 16px;font-size:26px;line-height:1.25">You’re on the waitlist.</h1>
      <p style="font-size:16px;line-height:1.65">Thanks for joining the MAX AI Ecosystem waitlist. Your email address has been added successfully.</p>
      <p style="font-size:16px;line-height:1.65">We’ll email you when the MAX AI Ecosystem is released, along with important launch updates.</p>
      <p style="font-size:14px;line-height:1.65;color:#525252">You don’t need a MAX Auth account to join the waitlist. You can create one when the ecosystem is available if you choose.</p>
      <p style="margin:28px 0 0;font-size:14px;line-height:1.6">Thanks,<br><strong>The MAX AI Team</strong><br>The Tron Forge Limited</p>
      <p style="margin:24px 0 0"><a href="https://max-ai.name.ng" style="color:#2563eb;text-decoration:none">max-ai.name.ng</a></p>
    </div>
  </div>
</body>
</html>`;
  return { to: email, subject, text, html };
}

export const newsletterController = {
  originGuard,

  async subscribe(req: Request, res: Response, next: NextFunction) {
    try {
      const email = String(req.body.email || "").trim().toLowerCase();
      if (req.body.website) {
        // Honeypot submissions receive a neutral response and are never stored.
        return ok(res, { subscribed: true, status: "accepted", message: "If the address is eligible, it has been added to the waitlist." }, 202);
      }
      const existing = await prisma.newsletterSubscriber.findUnique({ where: { email } });
      if (existing?.status === "ACTIVE") {
        return ok(res, { subscribed: true, duplicate: true, status: "already_subscribed", message: "This email is already on the MAX AI Ecosystem waitlist." }, 200);
      }
      const subscriber = existing
        ? await (async () => {
            await prisma.adminBroadcastRecipient.updateMany({ where: { newsletterSubscriberId: existing.id }, data: { unsubscribeTokenHash: null } });
            return prisma.newsletterSubscriber.update({
              where: { id: existing.id },
              data: { status: "ACTIVE", source: SOURCE, userType: "Newsletter", subscribedAt: new Date(), unsubscribedAt: null },
              select: { id: true, status: true, subscribedAt: true },
            });
          })()
        : await prisma.newsletterSubscriber.create({
            data: { email, userType: "Newsletter", source: SOURCE, status: "ACTIVE" },
            select: { id: true, status: true, subscribedAt: true },
          });

      // Send only for a new opt-in or an explicit resubscription, never for active duplicates.
      let confirmationEmailSent = true;
      try {
        await mailService.send(confirmationEmail(email));
      } catch (emailError) {
        confirmationEmailSent = false;
        // Registration remains successful if the mail provider is temporarily unavailable.
        logger.error("MAX AI waitlist confirmation email failed", { error: emailError instanceof Error ? emailError.message : "Unknown email delivery error" });
      }

      return ok(res, { subscribed: true, duplicate: false, userType: "Newsletter", source: SOURCE, status: subscriber.status.toLowerCase(), subscribedAt: subscriber.subscribedAt, message: confirmationEmailSent ? "You’re on the MAX AI Ecosystem waitlist. A confirmation email has been sent to your inbox." : "You’re on the MAX AI Ecosystem waitlist, but we couldn’t send the confirmation email right now." }, 201);
    } catch (error) {
      const candidate = error as { code?: string };
      if (candidate?.code === "P2002") {
        return ok(res, { subscribed: true, duplicate: true, status: "already_subscribed", message: "This email is already on the MAX AI Ecosystem waitlist." }, 200);
      }
      next(error);
    }
  },

  async unsubscribe(req: Request, res: Response, next: NextFunction) {
    try {
      const token = String(req.query.token || req.body?.token || "");
      if (!/^[a-f0-9]{64}$/i.test(token)) {
        return res.status(400).type("html").send("<!doctype html><title>Invalid link</title><h1>This unsubscribe link is invalid.</h1>");
      }
      const tokenHash = createHash("sha256").update(token).digest("hex");
      const delivery = await prisma.adminBroadcastRecipient.findUnique({
        where: { unsubscribeTokenHash: tokenHash },
        include: { newsletterSubscriber: { select: { id: true, status: true } } },
      });
      if (!delivery?.newsletterSubscriber || delivery.newsletterSubscriber.status !== "ACTIVE") {
        return res.status(200).type("html").send("<!doctype html><title>Unsubscribe</title><h1>This link has expired or the address is already unsubscribed.</h1>");
      }
      if (req.method === "GET") {
        return res.status(200).type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Unsubscribe</title><body style="font-family:system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:24px;color:#171717"><h1>Unsubscribe from MAX AI updates?</h1><p>Confirm below to stop receiving MAX AI Ecosystem announcements at this email address.</p><form method="post" action="/api/v1/newsletter/unsubscribe"><input type="hidden" name="token" value="${token}"><button style="border:0;border-radius:8px;background:#171717;color:white;padding:12px 18px;font:inherit;cursor:pointer" type="submit">Unsubscribe</button></form></body></html>`);
      }
      await prisma.newsletterSubscriber.updateMany({
        where: { id: delivery.newsletterSubscriber.id, status: "ACTIVE" },
        data: { status: "UNSUBSCRIBED", unsubscribedAt: new Date() },
      });
      return res.status(200).type("html").send("<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Unsubscribed</title><body style=\"font-family:system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:24px;color:#171717\"><h1>You’re unsubscribed.</h1><p>This email address will no longer receive MAX AI Ecosystem newsletter announcements.</p></body></html>");
    } catch (error) { next(error); }
  },
};
