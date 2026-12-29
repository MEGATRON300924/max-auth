import { resolveSubscriptionEntitlement } from "./subscriptionEntitlement.service";
import { maxCodeUsageService } from "./maxCodeUsage.service";
import { INTEGRATION_CATALOG, getIntegrationDefinition } from "../config/integrationCatalog";
import type { IntegrationAccessLevel, IntegrationDefinition, IntegrationPlanCode } from "../config/integrationCatalog";
import { AppError } from "../utils/AppError";

export type IntegrationPermission = "READ" | "WRITE" | "EXECUTE";
type EffectiveIntegration = IntegrationDefinition & {
  accessLevel: IntegrationAccessLevel;
  entitled: boolean;
  actionable: boolean;
  permissions: IntegrationPermission[];
  requiresOrganisationEntitlement: boolean;
  entitlementSource: string | null;
};

const permissionsForLevel: Record<IntegrationAccessLevel, IntegrationPermission[]> = {
  NONE: [],
  BASIC: ["READ"],
  FULL: ["READ", "WRITE", "EXECUTE"]
};

type RequestRule = { pattern: RegExp; integrationId: string };
const requestRules: RequestRule[] = [
  { pattern: /^\/google\/drive\/files(?:\/[^/]+)?$/, integrationId: "google_drive" },
  { pattern: /^\/google\/docs\/[^/]+(?:\/batchUpdate)?$/, integrationId: "google_docs" },
  { pattern: /^\/google\/sheets\/[^/]+(?:\/values)?$/, integrationId: "google_sheets" },
  { pattern: /^\/google\/slides\/[^/]+(?:\/batchUpdate)?$/, integrationId: "google_slides" },
  { pattern: /^\/google\/tasks(?:\/lists|\/[^/]+)?$/, integrationId: "google_tasks" },
  { pattern: /^\/google\/contacts$/, integrationId: "google_contacts" },
  { pattern: /^\/google\/calendar(?:\/.*)?$/, integrationId: "google_calendar" },
  { pattern: /^\/google\/gmail(?:\/.*)?$/, integrationId: "gmail" },
  { pattern: /^\/google\/youtube(?:\/.*)?$/, integrationId: "youtube" },
  { pattern: /^\/google\/youtube-music(?:\/.*)?$/, integrationId: "youtube_music" },
  { pattern: /^\/youtube-music(?:\/.*)?$/, integrationId: "youtube_music" },
  { pattern: /^\/spotify(?:\/.*)?$/, integrationId: "spotify" },
  { pattern: /^\/discord(?:\/.*)?$/, integrationId: "discord" },
  { pattern: /^\/slack(?:\/.*)?$/, integrationId: "slack" },
  { pattern: /^\/github(?:\/.*)?$/, integrationId: "github" },
  { pattern: /^\/x(?:\/.*)?$/, integrationId: "x" },
  { pattern: /^\/instagram(?:\/.*)?$/, integrationId: "instagram" },
  { pattern: /^\/tiktok(?:\/.*)?$/, integrationId: "tiktok" },
  { pattern: /^\/linear\/issues(?:\/[^/]+)?(?:\/comments)?$/, integrationId: "linear" },
  { pattern: /^\/linear\/(?:me|teams|projects|cycles)(?:\/.*)?$/, integrationId: "linear" },
  { pattern: /^\/trello\/(?:me|search|boards(?:\/[^/]+\/(?:lists|cards))?|cards(?:\/[^/]+)?)(?:\/comments|\/archive)?$/, integrationId: "trello" },
  { pattern: /^\/zoom\/(?:me|meetings(?:\/[^/]+(?:\/(?:transcript|participants))?)?|recordings|meeting-sdk\\/session)$/, integrationId: "zoom" },
  { pattern: /^\/microsoft(?:\/.*)?$/, integrationId: "microsoft_365" }
];

export function getIntegrationRuleForRequest(path: string, method: string): { integrationId: string; permission: IntegrationPermission } | null {
  const normalizedPath = String(path || "/").split("?")[0].replace(/\\/g, "/");
  const normalizedMethod = String(method || "GET").toUpperCase();
  const rule = requestRules.find((candidate) => candidate.pattern.test(normalizedPath));
  if (!rule) return null;

  if (normalizedPath === "/zoom/meeting-sdk/session") {
    return { integrationId: rule.integrationId, permission: "READ" };
  }
  if (normalizedPath === "/spotify/refresh" || normalizedPath === "/tiktok/refresh") {
    return { integrationId: rule.integrationId, permission: "READ" };
  }
  if (normalizedPath === "/google/gmail/messages/send" || /^\/google\/gmail\/drafts\/[^/]+\/send$/.test(normalizedPath) || normalizedPath === "/microsoft/mail/send") {
    return { integrationId: rule.integrationId, permission: "EXECUTE" };
  }
  if (normalizedMethod === "GET" || normalizedMethod === "HEAD" || normalizedMethod === "OPTIONS") {
    return { integrationId: rule.integrationId, permission: "READ" };
  }
  if (normalizedPath === "/trello/search") {
    return { integrationId: rule.integrationId, permission: "READ" };
  }
  if (normalizedPath.endsWith("/archive")) {
    return { integrationId: rule.integrationId, permission: "EXECUTE" };
  }
  if (normalizedMethod === "DELETE") {
    return { integrationId: rule.integrationId, permission: "EXECUTE" };
  }
  return { integrationId: rule.integrationId, permission: "WRITE" };
}

export const integrationEntitlementService = {
  async resolve(userId: string) {
    const [base, maxCode] = await Promise.all([
      resolveSubscriptionEntitlement(userId),
      maxCodeUsageService.summary(userId)
    ]);
    const planCode = String(base.tier).toUpperCase() as IntegrationPlanCode;
    const integrations: EffectiveIntegration[] = INTEGRATION_CATALOG.map((definition) => {
      const requiresOrganisationEntitlement = definition.organisationManaged === true;
      let accessLevel: IntegrationAccessLevel = requiresOrganisationEntitlement
        ? "NONE"
        : definition.entitlementKey === "MAX_CODE"
          ? (maxCode.enabled ? "FULL" : "NONE")
          : (definition.planAccess[planCode] || "NONE");
      if (!(["FREE", "STUDENT", "PLUS", "PRO", "ULTRA", "ONE", "BUSINESS", "ENTERPRISE"] as string[]).includes(planCode)) {
        accessLevel = "NONE";
      }
      const permissions = definition.status === "AVAILABLE" && !requiresOrganisationEntitlement
        ? permissionsForLevel[accessLevel].filter((permission) =>
            definition.features.some((feature) => feature.permission === permission))
        : [];
      const entitlementSource = requiresOrganisationEntitlement
        ? null
        : definition.entitlementKey === "MAX_CODE"
          ? (maxCode.enabled ? maxCode.source : null)
          : accessLevel === "NONE"
            ? null
            : base.source;
      return {
        ...definition,
        accessLevel,
        entitled: accessLevel !== "NONE",
        actionable: accessLevel !== "NONE" && definition.status === "AVAILABLE" && !requiresOrganisationEntitlement,
        permissions,
        requiresOrganisationEntitlement,
        entitlementSource
      };
    });
    return {
      plan: planCode,
      planSource: base.source,
      maxCode: {
        enabled: maxCode.enabled,
        source: maxCode.source,
        allowance: maxCode.allowance,
        used: maxCode.used,
        remaining: maxCode.remaining,
        periodStart: maxCode.periodStart,
        periodEnd: maxCode.periodEnd
      },
      integrations
    };
  },

  async catalog(userId: string) {
    return this.resolve(userId);
  },

  async getIntegration(userId: string, integrationId: string) {
    const definition = getIntegrationDefinition(integrationId);
    if (!definition) return null;
    const resolved = await this.resolve(userId);
    return resolved.integrations.find((item) => item.id === integrationId) ?? null;
  },

  async authorize(userId: string, integrationId: string, permission: IntegrationPermission) {
    const definition = getIntegrationDefinition(integrationId);
    if (!definition) throw AppError.notFound("Unknown integration.", "INTEGRATION_NOT_FOUND");
    if (definition.organisationManaged) {
      throw AppError.forbidden("This integration requires an active school or organisation entitlement.", "ORGANISATION_ENTITLEMENT_REQUIRED");
    }
    if (definition.status !== "AVAILABLE") {
      throw AppError.forbidden("This integration is not operational yet.", "INTEGRATION_NOT_AVAILABLE");
    }

    // Resolve only the entitlement source this connector needs. Ordinary
    // Google/Microsoft/social requests must not create or update MAX Code
    // usage-period rows as a side effect of every provider API call.
    const base = await resolveSubscriptionEntitlement(userId);
    const planCode = String(base.tier).toUpperCase() as IntegrationPlanCode;
    let accessLevel: IntegrationAccessLevel = "NONE";
    let entitlementSource: string | null = null;
    if (definition.entitlementKey === "MAX_CODE") {
      const code = await maxCodeUsageService.summary(userId);
      accessLevel = code.enabled ? "FULL" : "NONE";
      entitlementSource = code.enabled ? code.source : null;
    } else if ((["FREE", "STUDENT", "PLUS", "PRO", "ULTRA", "ONE", "BUSINESS", "ENTERPRISE"] as string[]).includes(planCode)) {
      accessLevel = definition.planAccess[planCode] || "NONE";
      entitlementSource = accessLevel === "NONE" ? null : base.source;
    }

    const permissions = permissionsForLevel[accessLevel].filter((item) =>
      definition.features.some((feature) => feature.permission === item));
    if (!permissions.includes(permission)) {
      throw AppError.forbidden("Your current MAX plan does not include this integration action.", "INTEGRATION_PLAN_RESTRICTED");
    }
    return { allowed: true, integrationId, permission, entitlementSource };
  },

  async authorizeRequest(userId: string, path: string, method: string) {
    const rule = getIntegrationRuleForRequest(path, method);
    if (!rule) return null;
    return this.authorize(userId, rule.integrationId, rule.permission);
  }
};
