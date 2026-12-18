import { resolveSubscriptionEntitlement } from "./subscriptionEntitlement.service";
import { maxCodeUsageService } from "./maxCodeUsage.service";
import { AppError } from "../utils/AppError";

export type IntegrationPermission = "READ" | "WRITE" | "EXECUTE";
type IntegrationRule = { id: string; name: string; status: "AVAILABLE" | "IN_DEVELOPMENT" | "COMING_SOON" | "DISABLED" | "DEPRECATED"; plans: Record<string, IntegrationPermission[]>; maxCode?: boolean };

const FREE: IntegrationPermission[] = ["READ"];
const FULL: IntegrationPermission[] = ["READ", "WRITE", "EXECUTE"];
const catalogue: IntegrationRule[] = [
  { id: "google_drive", name: "Google Drive", status: "AVAILABLE", plans: { FREE, STUDENT: FULL, ONE: FULL }, maxCode: true },
  { id: "google_docs", name: "Google Docs", status: "AVAILABLE", plans: { FREE, STUDENT: FULL, ONE: FULL } },
  { id: "google_sheets", name: "Google Sheets", status: "AVAILABLE", plans: { STUDENT: FULL, ONE: FULL } },
  { id: "gmail", name: "Gmail", status: "AVAILABLE", plans: { STUDENT: FULL, ONE: FULL } },
  { id: "google_calendar", name: "Google Calendar", status: "AVAILABLE", plans: { FREE, STUDENT: FULL, ONE: FULL } },
  { id: "spotify", name: "Spotify", status: "AVAILABLE", plans: { FREE: ["READ", "EXECUTE"], ONE: FULL } },
  { id: "youtube", name: "YouTube", status: "AVAILABLE", plans: { FREE, ONE: FULL } },
  { id: "youtube_music", name: "YouTube Music", status: "AVAILABLE", plans: { ONE: FULL } },
  { id: "discord", name: "Discord", status: "AVAILABLE", plans: { ONE: FULL } },
  { id: "github", name: "GitHub", status: "AVAILABLE", plans: { ONE: FULL }, maxCode: true },
  { id: "microsoft_onedrive", name: "Microsoft OneDrive", status: "AVAILABLE", plans: { STUDENT: FREE } },
  { id: "microsoft_teams", name: "Microsoft Teams", status: "AVAILABLE", plans: { STUDENT: FREE } },
  { id: "microsoft_mail", name: "Microsoft Mail", status: "AVAILABLE", plans: {} },
  { id: "microsoft_calendar", name: "Microsoft Calendar", status: "AVAILABLE", plans: {} },
  { id: "microsoft_todo", name: "Microsoft To Do", status: "AVAILABLE", plans: {} },
  { id: "x", name: "X", status: "AVAILABLE", plans: {} },
  { id: "instagram", name: "Instagram", status: "AVAILABLE", plans: {} },
  { id: "tiktok", name: "TikTok", status: "AVAILABLE", plans: {} },
  { id: "google_classroom", name: "Google Classroom", status: "COMING_SOON", plans: { STUDENT: FULL } },
  { id: "gitlab", name: "GitLab", status: "COMING_SOON", plans: {}, maxCode: true },
  { id: "vercel", name: "Vercel", status: "COMING_SOON", plans: {}, maxCode: true },
  { id: "supabase", name: "Supabase", status: "COMING_SOON", plans: {}, maxCode: true },
  { id: "render", name: "Render", status: "COMING_SOON", plans: {}, maxCode: true },
  { id: "cloudflare", name: "Cloudflare", status: "COMING_SOON", plans: {}, maxCode: true },
  { id: "development_environments", name: "Development environments", status: "AVAILABLE", plans: {}, maxCode: true },
  { id: "build_services", name: "Build services", status: "AVAILABLE", plans: {}, maxCode: true },
  { id: "deployment_services", name: "Deployment services", status: "IN_DEVELOPMENT", plans: {}, maxCode: true },
  { id: "max_home", name: "MAX Home", status: "AVAILABLE", plans: { FREE: FULL, STUDENT: FULL, ONE: FULL } },
  { id: "max_study", name: "MAX Study tools", status: "AVAILABLE", plans: { STUDENT: FULL } },
  { id: "google_workspace_education", name: "Google Workspace for Education", status: "IN_DEVELOPMENT", plans: {} },
  { id: "microsoft_365_education", name: "Microsoft 365 Education", status: "IN_DEVELOPMENT", plans: {} },
  { id: "moodle", name: "Moodle", status: "COMING_SOON", plans: {} },
  { id: "school_management_systems", name: "School management systems", status: "COMING_SOON", plans: {} },
  { id: "max_ai_schools", name: "MAX AI Schools organisation access", status: "IN_DEVELOPMENT", plans: {} }
];

const pathRules: Array<{ match: RegExp; integration: string; permission: IntegrationPermission }> = [
  { match: /^\/google\/drive\/(files)(\/|$)/, integration: "google_drive", permission: "READ" },
  { match: /^\/google\/drive\/(files)$/, integration: "google_drive", permission: "WRITE" },
  { match: /^\/google\/docs\//, integration: "google_docs", permission: "READ" },
  { match: /^\/google\/docs\/[^/]+\/batchUpdate$/, integration: "google_docs", permission: "WRITE" },
  { match: /^\/google\/sheets\//, integration: "google_sheets", permission: "READ" },
  { match: /^\/google\/sheets\/[^/]+\/values$/, integration: "google_sheets", permission: "WRITE" },
  { match: /^\/google\/gmail\/messages\/send$/, integration: "gmail", permission: "EXECUTE" },
  { match: /^\/google\/gmail\/messages\/[^/]+\/modify$/, integration: "gmail", permission: "WRITE" },
  { match: /^\/google\/gmail\//, integration: "gmail", permission: "READ" },
  { match: /^\/google\/calendar\/events$/, integration: "google_calendar", permission: "READ" },
  { match: /^\/google\/calendar\/events\/[^/]+$/, integration: "google_calendar", permission: "READ" },
  { match: /^\/google\/calendar/, integration: "google_calendar", permission: "READ" },
  { match: /^\/spotify\/(play|pause|next|previous|refresh)$/, integration: "spotify", permission: "EXECUTE" },
  { match: /^\/spotify\//, integration: "spotify", permission: "READ" },
  { match: /^\/youtube-music\//, integration: "youtube_music", permission: "READ" },
  { match: /^\/google\/youtube-music\//, integration: "youtube_music", permission: "READ" },
  { match: /^\/google\/youtube\//, integration: "youtube", permission: "READ" },
  { match: /^\/discord\//, integration: "discord", permission: "READ" },
  { match: /^\/github\//, integration: "github", permission: "READ" },
  { match: /^\/x\//, integration: "x", permission: "READ" },
  { match: /^\/instagram\//, integration: "instagram", permission: "READ" },
  { match: /^\/tiktok\//, integration: "tiktok", permission: "READ" },
  { match: /^\/microsoft\/drive/, integration: "microsoft_onedrive", permission: "READ" },
  { match: /^\/microsoft\/mail/, integration: "microsoft_mail", permission: "READ" },
  { match: /^\/microsoft\/calendar/, integration: "microsoft_calendar", permission: "READ" },
  { match: /^\/microsoft\/todo/, integration: "microsoft_todo", permission: "READ" },
  { match: /^\/microsoft\//, integration: "microsoft_teams", permission: "READ" }
];

function ruleForPath(path: string, method: string) {
  const matched = pathRules.find((rule) => rule.match.test(path));
  if (!matched) return null;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(method.toUpperCase())) {
    if (matched.integration === "google_calendar" && /\/events/.test(path)) return { ...matched, permission: "WRITE" as const };
    if (matched.integration === "google_drive" && /\/files/.test(path)) return { ...matched, permission: "WRITE" as const };
    if (matched.integration === "google_docs" && /batchUpdate/.test(path)) return { ...matched, permission: "WRITE" as const };
    if (matched.integration === "google_sheets") return { ...matched, permission: "WRITE" as const };
    if (matched.integration === "gmail" && /send/.test(path)) return { ...matched, permission: "EXECUTE" as const };
    if (matched.integration === "gmail") return { ...matched, permission: "WRITE" as const };
    if (matched.integration === "spotify") return { ...matched, permission: "EXECUTE" as const };
    if (matched.integration === "microsoft_teams") return { ...matched, permission: "WRITE" as const };
  }
  return matched;
}

export const integrationEntitlementService = {
  async resolve(userId: string) {
    const base = await resolveSubscriptionEntitlement(userId);
    const code = await maxCodeUsageService.summary(userId);
    const planCode = String(base.tier);
    const integrations = catalogue.map((item) => {
      const planPermissions = item.plans[planCode] ?? [];
      const codeGranted = Boolean(item.maxCode && code.enabled);
      const available = item.status === "AVAILABLE";
      const permissions = item.id === "max_home" ? FULL : available ? (codeGranted ? FULL : planPermissions) : [];
      return {
        id: item.id, name: item.name, status: item.status,
        eligible: permissions.length > 0,
        permissions,
        entitlementSource: item.id === "max_home" ? "ALWAYS_FREE" : codeGranted ? code.source : permissions.length ? (planCode === "FREE" ? "BASE_FREE" : "BASE_PLAN") : null
      };
    });
    return { plan: planCode, planSource: base.source, integrations };
  },

  async authorize(userId: string, integrationId: string, permission: IntegrationPermission) {
    const resolved = await this.resolve(userId);
    const integration = resolved.integrations.find((item) => item.id === integrationId);
    if (!integration) throw AppError.notFound("Unknown integration.", "INTEGRATION_NOT_FOUND");
    if (integration.status !== "AVAILABLE") throw AppError.forbidden("This integration is not operational yet.", "INTEGRATION_NOT_AVAILABLE");
    if (!integration.permissions.includes(permission)) throw AppError.forbidden("Your current MAX plan does not include this integration action.", "INTEGRATION_PLAN_RESTRICTED");
    return { allowed: true, integrationId, permission, entitlementSource: integration.entitlementSource };
  },

  async authorizeRequest(userId: string, path: string, method: string) {
    const rule = ruleForPath(path, method);
    if (!rule) return null;
    return this.authorize(userId, rule.integration, rule.permission);
  }
};
