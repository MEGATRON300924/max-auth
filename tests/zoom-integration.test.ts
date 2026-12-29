import { getIntegrationRuleForRequest } from "../src/services/integrationEntitlement.service";
import { getIntegrationDefinition } from "../src/config/integrationCatalog";

describe("Zoom integration permissions", () => {
  it("is an available integration with read, write and execute capabilities", () => {
    const definition = getIntegrationDefinition("zoom");
    expect(definition?.status).toBe("AVAILABLE");
    expect(definition?.features.map((feature) => feature.permission)).toEqual(expect.arrayContaining(["READ", "WRITE", "EXECUTE"]));
    expect(definition?.planAccess.BUSINESS).toBe("FULL");
    expect(definition?.planAccess.ENTERPRISE).toBe("FULL");
  });
  it("classifies meeting and transcript reads as READ", () => {
    expect(getIntegrationRuleForRequest("/zoom/meetings", "GET")).toEqual({ integrationId: "zoom", permission: "READ" });
    expect(getIntegrationRuleForRequest("/zoom/meetings/123456789", "GET")).toEqual({ integrationId: "zoom", permission: "READ" });
    expect(getIntegrationRuleForRequest("/zoom/meetings/123456789/transcript", "GET")).toEqual({ integrationId: "zoom", permission: "READ" });
    expect(getIntegrationRuleForRequest("/zoom/meetings/123456789/participants", "GET")).toEqual({ integrationId: "zoom", permission: "READ" });
    expect(getIntegrationRuleForRequest("/zoom/recordings", "GET")).toEqual({ integrationId: "zoom", permission: "READ" });
    expect(getIntegrationRuleForRequest("/zoom/meeting-sdk/session", "POST")).toEqual({ integrationId: "zoom", permission: "READ" });
  });
  it("classifies meeting creation and updates as WRITE and cancellation as EXECUTE", () => {
    expect(getIntegrationRuleForRequest("/zoom/meetings", "POST")).toEqual({ integrationId: "zoom", permission: "WRITE" });
    expect(getIntegrationRuleForRequest("/zoom/meetings/123456789", "PATCH")).toEqual({ integrationId: "zoom", permission: "WRITE" });
    expect(getIntegrationRuleForRequest("/zoom/meetings/123456789", "DELETE")).toEqual({ integrationId: "zoom", permission: "EXECUTE" });
  });
  it("does not classify unknown Zoom routes", () => {
    expect(getIntegrationRuleForRequest("/zoom/unknown", "GET")).toBeNull();
  });
});
