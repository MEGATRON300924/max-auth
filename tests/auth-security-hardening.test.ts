jest.mock("../src/database/prisma", () => ({ prisma: {} }));
jest.mock("../src/repositories/user.repository", () => ({
  userRepository: { findByIdentifier: jest.fn() },
}));
jest.mock("../src/security/password", () => ({
  hashPassword: jest.fn(),
  verifyPassword: jest.fn(),
  isPasswordStrongEnough: jest.fn(),
}));
jest.mock("../src/services/mfa.service", () => ({
  mfaService: { verifyLoginFactor: jest.fn() },
}));
jest.mock("../src/services/device.service", () => ({
  deviceService: { identifyOrCreateDevice: jest.fn() },
}));
jest.mock("../src/services/token.service", () => ({
  tokenService: { issueTokenPair: jest.fn() },
}));
jest.mock("../src/services/audit.service", () => ({
  auditService: { recordLogin: jest.fn(), record: jest.fn() },
}));
jest.mock("../src/services/mail.service", () => ({ mailService: {} }));
jest.mock("../src/services/family.service", () => ({ familyService: {} }));

import { authService } from "../src/services/auth.service";
import { userRepository } from "../src/repositories/user.repository";
import { verifyPassword } from "../src/security/password";
import { auditService } from "../src/services/audit.service";
import { googleSchema } from "../src/routes/auth.routes";

const findByIdentifier = userRepository.findByIdentifier as jest.Mock;
const verifyPasswordMock = verifyPassword as jest.Mock;
const recordLogin = auditService.recordLogin as jest.Mock;

describe("authentication security hardening", () => {
  beforeEach(() => jest.clearAllMocks());

  it("accepts an MFA code in Google sign-in requests", () => {
    const parsed = googleSchema.parse({
      body: { credential: "g".repeat(32), mfaCode: "123456" },
    });
    expect(parsed.body.mfaCode).toBe("123456");
  });

  it("does not reveal a pending account's status when the password is wrong", async () => {
    findByIdentifier.mockResolvedValue({
      id: "user-pending",
      status: "PENDING_PARENTAL_APPROVAL",
      passwordHash: "argon-hash",
    });
    verifyPasswordMock.mockResolvedValue(false);

    await expect(
      authService.login("known-user", "wrong-password", {}),
    ).rejects.toThrow("Invalid email/username or password");

    expect(verifyPasswordMock).toHaveBeenCalledWith("argon-hash", "wrong-password");
    expect(recordLogin).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "invalid_password" }),
    );
    expect(recordLogin).not.toHaveBeenCalledWith(
      expect.objectContaining({ reason: "account_pending_parental_approval" }),
    );
  });

  it("returns the parental approval state only after a correct password", async () => {
    findByIdentifier.mockResolvedValue({
      id: "user-pending",
      status: "PENDING_PARENTAL_APPROVAL",
      passwordHash: "argon-hash",
    });
    verifyPasswordMock.mockResolvedValue(true);

    await expect(
      authService.login("known-user", "correct-password", {}),
    ).rejects.toThrow("waiting for parent or guardian approval");

    expect(verifyPasswordMock).toHaveBeenCalledWith("argon-hash", "correct-password");
    expect(recordLogin).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "account_pending_parental_approval" }),
    );
    expect(verifyPasswordMock.mock.invocationCallOrder[0]).toBeLessThan(
      recordLogin.mock.invocationCallOrder[0],
    );
  });
});
