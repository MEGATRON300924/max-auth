import { describe, expect, it } from "vitest";
import { getIntegrationRuleForRequest } from "../src/services/integrationEntitlement.service";

describe("Linear integration request permissions", () => {
  it("classifies Linear reads as READ", () => {
    expect(getIntegrationRuleForRequest("/linear/issues", "GET")).toEqual({ integrationId: "linear", permission: "READ" });
    expect(getIntegrationRuleForRequest("/linear/teams", "GET")).toEqual({ integrationId: "linear", permission: "READ" });
  });
  it("classifies Linear mutations as WRITE", () => {
    expect(getIntegrationRuleForRequest("/linear/issues", "POST")).toEqual({ integrationId: "linear", permission: "WRITE" });
    expect(getIntegrationRuleForRequest("/linear/issues/abc", "PATCH")).toEqual({ integrationId: "linear", permission: "WRITE" });
    expect(getIntegrationRuleForRequest("/linear/issues/abc/comments", "POST")).toEqual({ integrationId: "linear", permission: "WRITE" });
  });
  it("does not classify unrelated paths as Linear", () => {
    expect(getIntegrationRuleForRequest("/linear/unknown", "GET")).toBeNull();
  });
});
