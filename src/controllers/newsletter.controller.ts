import { createHmac, timingSafeEqual } from "crypto";
import { Request, Response, NextFunction } from "express";
import { prisma } from "../database/prisma";
import { env } from "../config/env";
import { ok } from "../utils/response";

const SOURCE = "MAX AI Ecosystem Waitlist";
const unsubscribeToken = (subscriberId: string) =>
  createHmac("sha256", env.CSRF_SECRET).update(`max-newsletter-unsubscribe:${subscriberId}`).digest("hex");

function originGuard(req: Request, res: Response, next: NextFunction) {
  const origin = req.get("origin");
  if (origin && origin !== "https://max-ai.name.ng") {
    return res.status(403).json({ success: false, error: { code: "ORIGIN_NOT_ALLOWED", message: "This website is not allowed to register newsletter subscribers." } });
  }
  res.setHeader("Vary", "Origin");
  return next();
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
        ? await prisma.newsletterSubscriber.update({
            where: { id: existing.id },
            data: { status: "ACTIVE", source: SOURCE, userType: "Newsletter", subscribedAt: new Date(), unsubscribedAt: null },
            select: { id: true, status: true, subscribedAt: true },
          })
        : await prisma.newsletterSubscriber.create({
            data: { email, userType: "Newsletter", source: SOURCE, status: "ACTIVE" },
            select: { id: true, status: true, subscribedAt: true },
          });
      return ok(res, { subscribed: true, duplicate: false, userType: "Newsletter", source: SOURCE, status: subscriber.status.toLowerCase(), subscribedAt: subscriber.subscribedAt, message: "You’re on the MAX AI Ecosystem waitlist." }, 201);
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
      const subscribers = await prisma.newsletterSubscriber.findMany({
        where: { status: "ACTIVE" },
        select: { id: true },
        take: 10000,
      });
      const match = subscribers.find((subscriber) => {
        const expected = Buffer.from(unsubscribeToken(subscriber.id), "hex");
        const supplied = Buffer.from(token, "hex");
        return expected.length === supplied.length && timingSafeEqual(expected, supplied);
      });
      if (!match) {
        return res.status(200).type("html").send("<!doctype html><title>Unsubscribe</title><h1>This link has expired or the address is already unsubscribed.</h1>");
      }
      await prisma.newsletterSubscriber.updateMany({
        where: { id: match.id, status: "ACTIVE" },
        data: { status: "UNSUBSCRIBED", unsubscribedAt: new Date() },
      });
      return res.status(200).type("html").send("<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Unsubscribed</title><body style=\"font-family:system-ui,sans-serif;max-width:560px;margin:12vh auto;padding:24px;color:#171717\"><h1>You’re unsubscribed.</h1><p>This email address will no longer receive MAX AI Ecosystem newsletter announcements.</p></body></html>");
    } catch (error) { next(error); }
  },
};
