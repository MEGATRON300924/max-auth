import { prisma } from "../database/prisma";
import { resolveSubscriptionEntitlement } from "./subscriptionEntitlement.service";
import { INTEGRATION_CATALOG, IntegrationDefinition, IntegrationAccessLevel } from "../config/integrationCatalog";

const ACTIVE_MAX_CODE_STATUSES = ["ACTIVE", "CANCEL_AT_PERIOD_END", "PAST_DUE"] as const;

async function resolveMaxCodeAccess(userId: string, tier: string, now: Date) {
  if (tier === "ONE") return { entitled: true, source: "MAX_ONE_INCLUDED" as const, subscription: null };
  const subscription = await prisma.maxCodeSubscription.findFirst({
    where: {
      userId,
      environment: "LIVE",
      status: { in: [...ACTIVE_MAX_CODE_STATUSES] },
      currentPeriodEnd: { gt: now }
    },
    orderBy: [{ currentPeriodEnd: "desc" }, { createdAt: "desc" }],
    select: { id: true, purchaseSource: true, status: true, currentPeriodEnd: true }
  });
  return {
    entitled: !!subscription,
    source: subscription ? subscription.purchaseSource : null,
    subscription
  };
}

function planAccessFor(integration: IntegrationDefinition, tier: string): IntegrationAccessLevel {
  if (integration.entitlementKey === "MAX_CODE") return "NONE";
  return integration.planAccess[tier as keyof typeof integration.planAccess] ?? "NONE";
}

export const integrationEntitlementService = {
  async resolve(userId: string, now = new Date()) {
    const subscription = await resolveSubscriptionEntitlement(userId, now);
    const maxCode = await resolveMaxCodeAccess(userId, subscription.tier, now);
    const integrations = INTEGRATION_CATALOG.map((integration) => {
      const maxCodeEntitled = integration.entitlementKey === "MAX_CODE" && maxCode.entitled;
      const accessLevel = maxCodeEntitled
        ? "FULL"
        : planAccessFor(integration, subscription.tier);
      const organisationRequired = !!integration.organisationManaged;
      return {
        id: integration.id,
        name: integration.name,
        category: integration.category,
        provider: integration.provider,
        status: integration.status,
        description: integration.description,
        accessLevel,
        entitled: accessLevel !== "NONE" && integration.status === "AVAILABLE" && !organisationRequired,
        requiresOrganisationEntitlement: organisationRequired,
        entitlementSource: maxCodeEntitled ? maxCode.source : accessLevel === "NONE" ? null : subscription.source,
        features: integration.features.map((feature) => ({
          ...feature,
          allowed: integration.status === "AVAILABLE" &&
            !organisationRequired &&
            accessLevel !== "NONE" &&
            (accessLevel === "FULL" || feature.permission === "READ")
        }))
      };
    });
    return {
      plan: { tier: subscription.tier, name: subscription.plan.name, source: subscription.source },
      maxCode: {
        entitled: maxCode.entitled,
        source: maxCode.source,
        purchaseSource: maxCode.subscription?.purchaseSource ?? null,
        currentPeriodEnd: maxCode.subscription?.currentPeriodEnd ?? null
      },
      integrations
    };
  },

  async catalog(userId: string) {
    return this.resolve(userId);
  },

  async getIntegration(userId: string, integrationId: string) {
    const resolved = await this.resolve(userId);
    return resolved.integrations.find((integration) => integration.id === integrationId) ?? null;
  }
};
