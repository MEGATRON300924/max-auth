import { integrationEntitlementService, getIntegrationRuleForRequest } from "../src/services/integrationEntitlement.service";
import { resolveSubscriptionEntitlement } from "../src/services/subscriptionEntitlement.service";
import { maxCodeUsageService } from "../src/services/maxCodeUsage.service";

jest.mock("../src/services/subscriptionEntitlement.service", () => ({
  resolveSubscriptionEntitlement: jest.fn()
}));
jest.mock("../src/services/maxCodeUsage.service", () => ({
  maxCodeUsageService: { summary: jest.fn() }
}));

const resolvePlan = resolveSubscriptionEntitlement as jest.Mock;
const maxCodeSummary = maxCodeUsageService.summary as jest.Mock;

function setEntitlements(tier: string, codeEnabled = false, source: string | null = null) {
  resolvePlan.mockResolvedValue({
    tier,
    source: tier === "FREE" ? "FREE" : "SUBSCRIPTION",
    isPaidSubscription: tier !== "FREE"
  });
  maxCodeSummary.mockResolvedValue({
    enabled: codeEnabled,
    source: codeEnabled ? source || "MAX_ONE_INCLUDED" : null,
    allowance: codeEnabled ? 1000 : 0,
    used: 0,
    remaining: codeEnabled ? 1000 : 0,
    periodStart: new Date("2026-12-01T00:00:00.000Z"),
    periodEnd: new Date("2027-01-01T00:00:00.000Z")
  });
}

describe("central integration entitlement resolution", () => {
  beforeEach(() => jest.clearAllMocks());

  it("limits FREE BASIC integrations to read permissions while keeping MAX Home free", async () => {
    setEntitlements("FREE");
    const result = await integrationEntitlementService.resolve("user-free");
    const drive = result.integrations.find((item) => item.id === "google_drive")!;
    const sheets = result.integrations.find((item) => item.id === "google_sheets")!;
    const home = result.integrations.find((item) => item.id === "max_home")!;

    expect(drive.accessLevel).toBe("BASIC");
    expect(drive.permissions).toEqual(["READ"]);
    expect(sheets.accessLevel).toBe("NONE");
    expect(home.accessLevel).toBe("FULL");
    expect(home.permissions).toEqual(["READ", "WRITE", "EXECUTE"]);
  });

  it("grants Gmail read-only access on FREE while reserving draft and send for eligible plans", async () => {
    setEntitlements("FREE");
    const result = await integrationEntitlementService.resolve("user-free");
    const gmail = result.integrations.find((item) => item.id === "gmail")!;

    expect(gmail.accessLevel).toBe("BASIC");
    expect(gmail.permissions).toEqual(["READ"]);
    await expect(integrationEntitlementService.authorize("user-free", "gmail", "READ")).resolves.toMatchObject({ allowed: true });
    await expect(integrationEntitlementService.authorize("user-free", "gmail", "WRITE"))
      .rejects.toMatchObject({ code: "INTEGRATION_PLAN_RESTRICTED" });
    await expect(integrationEntitlementService.authorize("user-free", "gmail", "EXECUTE"))
      .rejects.toMatchObject({ code: "INTEGRATION_PLAN_RESTRICTED" });
  });

  it("uses the existing MAX One included entitlement for MAX Code", async () => {
    setEntitlements("ONE", true, "MAX_ONE_INCLUDED");
    const result = await integrationEntitlementService.resolve("user-one");
    const github = result.integrations.find((item) => item.id === "github")!;

    expect(result.maxCode.enabled).toBe(true);
    expect(github.accessLevel).toBe("FULL");
    expect(github.permissions).toEqual(["READ", "WRITE", "EXECUTE"]);
    expect(github.entitlementSource).toBe("MAX_ONE_INCLUDED");
  });

  it("does not grant school-managed integrations from personal plan access", async () => {
    setEntitlements("STUDENT");
    const result = await integrationEntitlementService.resolve("student-user");
    const schools = result.integrations.find((item) => item.id === "max_ai_schools")!;

    expect(schools.requiresOrganisationEntitlement).toBe(true);
    expect(schools.accessLevel).toBe("NONE");
    expect(schools.permissions).toEqual([]);
    await expect(integrationEntitlementService.authorize("student-user", "max_ai_schools", "READ"))
      .rejects.toMatchObject({ code: "ORGANISATION_ENTITLEMENT_REQUIRED" });
  });

  it("does not query or write MAX Code usage periods for ordinary integrations", async () => {
    setEntitlements("FREE");
    await integrationEntitlementService.authorize("user-free", "google_calendar", "READ");
    expect(maxCodeSummary).not.toHaveBeenCalled();
  });

  it("checks MAX Code usage entitlement only for MAX Code connectors", async () => {
    setEntitlements("ONE", true, "MAX_ONE_INCLUDED");
    await integrationEntitlementService.authorize("user-one", "github", "EXECUTE");
    expect(maxCodeSummary).toHaveBeenCalledTimes(1);
  });

  it("keeps the remaining planned integrations unavailable and non-actionable", async () => {
    setEntitlements("ONE", true, "MAX_ONE_INCLUDED");
    const result = await integrationEntitlementService.resolve("user-one");
    const requested = ["whatsapp", "slack", "paystack", "zoom", "figma", "canva", "hubspot"];

    for (const id of requested) {
      const integration = result.integrations.find((item) => item.id === id);
      expect(integration).toBeDefined();
      expect(integration!.status).toBe("IN_DEVELOPMENT");
      expect(integration!.actionable).toBe(false);
      expect(integration!.permissions).toEqual([]);
    }

    const gmail = result.integrations.find((item) => item.id === "gmail");
    expect(gmail).toBeDefined();
    expect(gmail!.status).toBe("AVAILABLE");
  });

  it("makes Linear available with read and write permissions for eligible plans", async () => {
    setEntitlements("ONE", true, "MAX_ONE_INCLUDED");
    const result = await integrationEntitlementService.resolve("user-one");
    const linear = result.integrations.find((item) => item.id === "linear")!;

    expect(linear.status).toBe("AVAILABLE");
    expect(linear.actionable).toBe(true);
    expect(linear.permissions).toEqual(["READ", "WRITE"]);
  });

  it("makes Notion available with read and write permissions for eligible plans", async () => {
    setEntitlements("ONE", true, "MAX_ONE_INCLUDED");
    const result = await integrationEntitlementService.resolve("user-one");
    const notion = result.integrations.find((item) => item.id === "notion")!;

    expect(notion.status).toBe("AVAILABLE");
    expect(notion.actionable).toBe(true);
    expect(notion.permissions).toEqual(["READ", "WRITE"]);
  });

  it("does not make a planned connector actionable even when a plan is eligible", async () => {
    setEntitlements("ONE", true, "MAX_ONE_INCLUDED");
    const result = await integrationEntitlementService.resolve("user-one");
    const gitlab = result.integrations.find((item) => item.id === "gitlab")!;

    expect(gitlab.entitled).toBe(true);
    expect(gitlab.actionable).toBe(false);
    expect(gitlab.permissions).toEqual([]);
    await expect(integrationEntitlementService.authorize("user-one", "gitlab", "READ"))
      .rejects.toMatchObject({ code: "INTEGRATION_NOT_AVAILABLE" });
  });
});

describe("connected account route entitlement mapping", () => {
  it.each([
    ["/google/tasks/lists", "GET", "google_tasks", "READ"],
    ["/google/tasks", "POST", "google_tasks", "WRITE"],
    ["/google/tasks/task-1", "DELETE", "google_tasks", "EXECUTE"],
    ["/google/slides/presentation-1/batchUpdate", "POST", "google_slides", "WRITE"],
    ["/google/contacts", "GET", "google_contacts", "READ"],
    ["/google/gmail/messages/send", "POST", "gmail", "EXECUTE"],
    ["/google/gmail/drafts", "POST", "gmail", "WRITE"],
    ["/google/gmail/drafts/draft-1", "PUT", "gmail", "WRITE"],
    ["/google/gmail/drafts/draft-1/send", "POST", "gmail", "EXECUTE"],
    ["/google/gmail/drafts/draft-1", "DELETE", "gmail", "EXECUTE"],
    ["/microsoft/mail/send", "POST", "microsoft_365", "EXECUTE"],
    ["/spotify/refresh", "POST", "spotify", "READ"],
    ["/github/repos", "GET", "github", "READ"]
  ])("maps %s %s to the correct integration permission", (path, method, integrationId, permission) => {
    expect(getIntegrationRuleForRequest(path, method)).toEqual({ integrationId, permission });
  });


  it.each([
    ["/google/calendar", "GET"],
    ["/google/calendar/connect", "GET"],
    ["/google/calendar/events", "GET"],
    ["/google/calendar/events/event-1", "DELETE"],
    ["/google/drive/files", "GET"],
    ["/google/drive/files/file-1", "PATCH"],
    ["/google/docs/document-1", "GET"],
    ["/google/docs/document-1/batchUpdate", "POST"],
    ["/google/sheets/sheet-1", "GET"],
    ["/google/sheets/sheet-1/values", "PUT"],
    ["/google/slides/presentation-1", "GET"],
    ["/google/slides/presentation-1/batchUpdate", "POST"],
    ["/google/gmail/messages", "GET"],
    ["/google/gmail/drafts", "GET"],
    ["/google/gmail/drafts/draft-1", "GET"],
    ["/google/gmail/drafts/draft-1/send", "POST"],
    ["/google/gmail/drafts/draft-1", "DELETE"],
    ["/google/gmail/messages/message-1/modify", "POST"],
    ["/google/youtube/search", "GET"],
    ["/google/youtube-music/connect", "GET"],
    ["/youtube-music/search", "GET"],
    ["/spotify/connect", "GET"],
    ["/spotify/refresh", "POST"],
    ["/discord/connect", "GET"],
    ["/github/repos", "GET"],
    ["/x/posts", "GET"],
    ["/instagram/me", "GET"],
    ["/tiktok/videos", "GET"],
    ["/tiktok/refresh", "POST"],
    ["/microsoft/connect", "GET"],
    ["/microsoft/calendar/events", "GET"],
    ["/microsoft/drive/files", "GET"],
    ["/microsoft/todo/tasks", "GET"],
    ["/microsoft/mail/send", "POST"]
  ])("covers protected provider route %s %s", (path, method) => {
    expect(getIntegrationRuleForRequest(path, method)).not.toBeNull();
  });

  it.each([
    ["/", "GET"],
    ["/identity", "GET"],
    ["/account-123", "DELETE"]
  ])("leaves account discovery and unlink route %s %s available", (path, method) => {
    expect(getIntegrationRuleForRequest(path, method)).toBeNull();
  });
});
