import { AuditAction } from "@prisma/client";
import { prisma } from "../src/database/prisma";
import { interestProfileConsentService } from "../src/services/interestProfileConsent.service";

jest.mock("../src/database/prisma", () => ({
  prisma: { $transaction: jest.fn() }
}));

const tx = {
  user: { findUnique: jest.fn() },
  aIProfile: { findUnique: jest.fn(), upsert: jest.fn() },
  auditLog: { create: jest.fn() }
};

const transaction = prisma.$transaction as unknown as jest.Mock;

describe("interest profile consent", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    transaction.mockImplementation((callback: (value: typeof tx) => unknown) => callback(tx));
    tx.user.findUnique.mockResolvedValue({ id: "user-1", status: "ACTIVE" });
    tx.aIProfile.findUnique.mockResolvedValue({
      preferences: { theme: "dark", personalization: { otherSetting: true } },
      connectedServices: { TIKTOK: { creatorVideoTitles: ["old signal"] } }
    });
    tx.aIProfile.upsert.mockImplementation(async (args) => ({ userId: "user-1", ...args.update }));
    tx.auditLog.create.mockResolvedValue({ id: "audit-1" });
  });

  it("grants explicit interest-profile consent while preserving unrelated preferences", async () => {
    const result = await interestProfileConsentService.update("user-1", true, { ipAddress: "127.0.0.1" });
    const args = tx.aIProfile.upsert.mock.calls[0][0];
    const preferences = args.update.preferences;

    expect(result.enabled).toBe(true);
    expect(preferences.theme).toBe("dark");
    expect(preferences.personalization.otherSetting).toBe(true);
    expect(preferences.personalization.interestProfile).toMatchObject({
      enabled: true,
      version: 1
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        action: AuditAction.PROFILE_UPDATED,
        metadata: { feature: "interest_profile", consent: "granted", version: 1 }
      })
    }));
  });

  it("records consent revocation without deleting unrelated preferences", async () => {
    const result = await interestProfileConsentService.update("user-1", false);
    const preferences = tx.aIProfile.upsert.mock.calls[0][0].update.preferences;

    expect(result.enabled).toBe(false);
    expect(preferences.theme).toBe("dark");
    expect(tx.aIProfile.upsert.mock.calls[0][0].update.connectedServices).toEqual({});
    expect(preferences.personalization.interestProfile).toMatchObject({
      enabled: false,
      revokedAt: expect.any(String),
      version: 1
    });
    expect(tx.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        metadata: { feature: "interest_profile", consent: "revoked", version: 1 }
      })
    }));
  });

  it("does not create consent for an inactive account", async () => {
    tx.user.findUnique.mockResolvedValue({ id: "user-1", status: "SUSPENDED" });

    await expect(interestProfileConsentService.update("user-1", true)).rejects.toMatchObject({
      statusCode: 404
    });
    expect(tx.aIProfile.upsert).not.toHaveBeenCalled();
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});
