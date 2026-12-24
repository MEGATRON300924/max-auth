import { prisma } from "../src/database/prisma";
import { userService } from "../src/services/user.service";

jest.mock("../src/database/prisma", () => ({
  prisma: {
    aIProfile: {
      findUnique: jest.fn(),
      upsert: jest.fn()
    }
  }
}));

const findUnique = prisma.aIProfile.findUnique as jest.Mock;
const upsert = prisma.aIProfile.upsert as jest.Mock;

describe("AI profile preference consent isolation", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    findUnique.mockResolvedValue({
      preferences: {
        responseStyle: "concise",
        personalization: {
          tone: "friendly",
          interestProfile: { enabled: true, consentedAt: "2026-12-13T10:00:00.000Z", version: 1 }
        }
      }
    });
    upsert.mockImplementation(async (args) => ({ userId: "user-1", ...args.update }));
  });

  it("preserves the dedicated consent record when ordinary preferences are edited", async () => {
    await userService.updateAIProfile("user-1", {
      preferences: { personalization: { tone: "direct" } }
    });

    const saved = upsert.mock.calls[0][0].update.preferences;
    expect(saved.responseStyle).toBe("concise");
    expect(saved.personalization.tone).toBe("direct");
    expect(saved.personalization.interestProfile).toMatchObject({
      enabled: true,
      consentedAt: "2026-12-13T10:00:00.000Z",
      version: 1
    });
  });

  it("does not allow the general AI profile endpoint to forge consent", async () => {
    findUnique.mockResolvedValue({ preferences: { personalization: { tone: "friendly" } } });

    await userService.updateAIProfile("user-1", {
      preferences: { personalization: { interestProfile: { enabled: true, version: 1 } } }
    });

    const saved = upsert.mock.calls[0][0].update.preferences;
    expect(saved.personalization.tone).toBe("friendly");
    expect(saved.personalization.interestProfile).toBeUndefined();
  });

  it("preserves consent when an empty preferences object is saved", async () => {
    await userService.updateAIProfile("user-1", { preferences: {} });

    const saved = upsert.mock.calls[0][0].update.preferences;
    expect(saved.personalization.interestProfile.enabled).toBe(true);
  });
});
