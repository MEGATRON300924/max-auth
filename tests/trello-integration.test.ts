import { getIntegrationRuleForRequest } from "../src/services/integrationEntitlement.service";
import { getIntegrationDefinition } from "../src/config/integrationCatalog";

describe("Trello integration permissions", () => {
  it("is an actionable integration with read, write and execute features", () => {
    const definition = getIntegrationDefinition("trello");
    expect(definition?.status).toBe("AVAILABLE");
    expect(definition?.features.map((feature) => feature.permission)).toEqual(expect.arrayContaining(["READ", "WRITE", "EXECUTE"]));
  });
  it("classifies Trello board and card reads as READ", () => {
    expect(getIntegrationRuleForRequest("/trello/boards", "GET")).toEqual({ integrationId: "trello", permission: "READ" });
    expect(getIntegrationRuleForRequest("/trello/boards/board123/lists", "GET")).toEqual({ integrationId: "trello", permission: "READ" });
    expect(getIntegrationRuleForRequest("/trello/cards/card123", "GET")).toEqual({ integrationId: "trello", permission: "READ" });
  });
  it("classifies cross-board search as READ despite its POST transport", () => {
    expect(getIntegrationRuleForRequest("/trello/search", "POST")).toEqual({ integrationId: "trello", permission: "READ" });
  });
  it("classifies card changes as WRITE and archive as EXECUTE", () => {
    expect(getIntegrationRuleForRequest("/trello/cards", "POST")).toEqual({ integrationId: "trello", permission: "WRITE" });
    expect(getIntegrationRuleForRequest("/trello/cards/card123/comments", "POST")).toEqual({ integrationId: "trello", permission: "WRITE" });
    expect(getIntegrationRuleForRequest("/trello/cards/card123/archive", "POST")).toEqual({ integrationId: "trello", permission: "EXECUTE" });
  });
  it("does not classify unknown Trello routes", () => {
    expect(getIntegrationRuleForRequest("/trello/unknown", "GET")).toBeNull();
  });
});
