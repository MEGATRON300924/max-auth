import crypto from "node:crypto";

jest.mock("../src/database/prisma", () => ({
  prisma: {
    twoFactorAuth: {
      findMany: jest.fn(),
      updateMany: jest.fn(),
    },
  },
}));

import { prisma } from "../src/database/prisma";
import { mfaService } from "../src/services/mfa.service";

const twoFactorAuth = prisma.twoFactorAuth as unknown as {
  findMany: jest.Mock;
  updateMany: jest.Mock;
};

function encryptLegacy(secret: string) {
  const key = crypto.createHash("sha256").update(process.env.JWT_REFRESH_SECRET!).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return `${iv.toString("base64url")}.${cipher.getAuthTag().toString("base64url")}.${ciphertext.toString("base64url")}`;
}

function decryptV2(value: string) {
  const [version, ivRaw, tagRaw, ciphertextRaw] = value.split(".");
  expect(version).toBe("v2");
  const key = crypto.createHash("sha256").update(process.env.MFA_ENCRYPTION_KEY!).digest();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivRaw, "base64url"));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextRaw, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}

describe("MFA encryption key migration", () => {
  beforeEach(() => jest.clearAllMocks());

  it("re-encrypts legacy MFA secrets with the dedicated key and skips migrated rows", async () => {
    const legacy = encryptLegacy("JBSWY3DPEHPK3PXP");
    const alreadyMigrated = "v2.already.migrated.placeholder";
    twoFactorAuth.findMany
      .mockResolvedValueOnce([
        { userId: "user-legacy", secretEncrypted: legacy },
        { userId: "user-v2", secretEncrypted: alreadyMigrated },
      ])
      .mockResolvedValueOnce([
        { userId: "user-v2", secretEncrypted: alreadyMigrated },
      ]);
    twoFactorAuth.updateMany.mockImplementation(async ({ where, data }) => ({
      count: where.userId === "user-legacy" && data.secretEncrypted ? 1 : 0,
    }));

    const result = await mfaService.migrateEncryptionKey();

    expect(result).toEqual({ scanned: 2, migrated: 1, remainingLegacy: 0 });
    expect(twoFactorAuth.updateMany).toHaveBeenCalledTimes(1);
    const update = twoFactorAuth.updateMany.mock.calls[0][0];
    expect(update.where).toEqual({ userId: "user-legacy", secretEncrypted: legacy });
    expect(decryptV2(update.data.secretEncrypted)).toBe("JBSWY3DPEHPK3PXP");
  });
});
