import { createHash } from "crypto";
import { Request, Response } from "express";
import { prisma } from "../src/database/prisma";
import { newsletterController } from "../src/controllers/newsletter.controller";
import { mailService } from "../src/services/mail.service";

jest.mock("../src/services/mail.service", () => ({ mailService: { send: jest.fn().mockResolvedValue(undefined) } }));

jest.mock("../src/database/prisma", () => ({
  prisma: {
    newsletterSubscriber: {
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      updateMany: jest.fn(),
    },
    adminBroadcastRecipient: { findUnique: jest.fn() },
  },
}));

const db = prisma as unknown as {
  newsletterSubscriber: { findUnique: jest.Mock; create: jest.Mock; update: jest.Mock; updateMany: jest.Mock };
  adminBroadcastRecipient: { findUnique: jest.Mock };
};

function responseMock() {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    type: jest.fn().mockReturnThis(),
    send: jest.fn().mockReturnThis(),
    setHeader: jest.fn().mockReturnThis(),
  };
  return res as unknown as Response & typeof res;
}

describe("MAX AI newsletter registration", () => {
  beforeEach(() => jest.clearAllMocks());

  it("allows both canonical MAX AI website origins through the newsletter origin guard", () => {
    for (const origin of ["https://max-ai.name.ng", "https://www.max-ai.name.ng"]) {
      const req = { get: jest.fn().mockReturnValue(origin) } as unknown as Request;
      const res = responseMock();
      const next = jest.fn();

      newsletterController.originGuard(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(res.status).not.toHaveBeenCalled();
      expect(res.setHeader).toHaveBeenCalledWith("Vary", "Origin");
    }
  });

  it("rejects unrelated origins from newsletter registration", () => {
    const req = { get: jest.fn().mockReturnValue("https://example.com") } as unknown as Request;
    const res = responseMock();
    const next = jest.fn();

    newsletterController.originGuard(req, res, next);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(next).not.toHaveBeenCalled();
  });

  it("normalizes email and creates a separate Newsletter record", async () => {
    db.newsletterSubscriber.findUnique.mockResolvedValue(null);
    db.newsletterSubscriber.create.mockResolvedValue({ id: "subscriber-1", status: "ACTIVE", subscribedAt: new Date("2026-12-09T18:00:00Z") });
    const req = { body: { email: "  PERSON@Example.COM ", userType: "Newsletter", source: "MAX AI Ecosystem Waitlist" } } as Request;
    const res = responseMock();
    const next = jest.fn();

    await newsletterController.subscribe(req, res, next);

    expect(db.newsletterSubscriber.create).toHaveBeenCalledWith(expect.objectContaining({
      data: { email: "person@example.com", userType: "Newsletter", source: "MAX AI Ecosystem Waitlist", status: "ACTIVE" },
    }));
    expect(mailService.send).toHaveBeenCalledWith(expect.objectContaining({ to: "person@example.com", subject: "You’re on the MAX AI Ecosystem waitlist", text: expect.stringContaining("Thanks for joining the MAX AI Ecosystem waitlist."), html: expect.stringContaining("You’re on the waitlist.") }));
    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ success: true }));
    expect(next).not.toHaveBeenCalled();
  });

  it("returns a duplicate response without creating another record", async () => {
    db.newsletterSubscriber.findUnique.mockResolvedValue({ id: "subscriber-1", status: "ACTIVE" });
    const req = { body: { email: "person@example.com", userType: "Newsletter", source: "MAX AI Ecosystem Waitlist" } } as Request;
    const res = responseMock();

    await newsletterController.subscribe(req, res, jest.fn());

    expect(db.newsletterSubscriber.create).not.toHaveBeenCalled();
    expect(mailService.send).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ duplicate: true }) }));
  });

  it("keeps a successful subscription if confirmation email delivery fails", async () => {
    db.newsletterSubscriber.findUnique.mockResolvedValue(null);
    db.newsletterSubscriber.create.mockResolvedValue({ id: "subscriber-2", status: "ACTIVE", subscribedAt: new Date("2026-12-09T18:00:00Z") });
    (mailService.send as jest.Mock).mockRejectedValueOnce(new Error("Resend unavailable"));
    const req = { body: { email: "person@example.com", userType: "Newsletter", source: "MAX AI Ecosystem Waitlist" } } as Request;
    const res = responseMock();
    const next = jest.fn();

    await newsletterController.subscribe(req, res, next);

    expect(res.status).toHaveBeenCalledWith(201);
    expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ subscribed: true }) }));
    expect(next).not.toHaveBeenCalled();
  });

  it("unsubscribes only the newsletter recipient linked to a valid delivery token", async () => {
    const token = "a".repeat(64);
    const tokenHash = createHash("sha256").update(token).digest("hex");
    db.adminBroadcastRecipient.findUnique.mockResolvedValue({ newsletterSubscriber: { id: "subscriber-1", status: "ACTIVE" } });
    const req = { method: "POST", query: {}, body: { token } } as unknown as Request;
    const res = responseMock();

    await newsletterController.unsubscribe(req, res, jest.fn());

    expect(db.adminBroadcastRecipient.findUnique).toHaveBeenCalledWith({ where: { unsubscribeTokenHash: tokenHash }, include: { newsletterSubscriber: { select: { id: true, status: true } } } });
    expect(db.newsletterSubscriber.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: "subscriber-1", status: "ACTIVE" },
      data: expect.objectContaining({ status: "UNSUBSCRIBED" }),
    }));
    expect(res.status).toHaveBeenCalledWith(200);
  });
});
