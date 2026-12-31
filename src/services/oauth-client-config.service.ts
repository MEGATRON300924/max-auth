import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";

export const OAUTH_APPLICATION_TYPES = ["WEB", "SPA", "ANDROID", "IOS", "DESKTOP"] as const;
export type OAuthApplicationType = (typeof OAUTH_APPLICATION_TYPES)[number];
export type OAuthVerificationStatus = "UNVERIFIED" | "PENDING" | "VERIFIED";

export interface OAuthClientConfigInput {
  applicationType: OAuthApplicationType;
  authorizedOrigins?: string[];
  packageName?: string;
  bundleId?: string;
  certificateFingerprints?: string[];
  logoUrl?: string;
  displayName?: string;
  websiteUrl?: string;
  manifestUrl?: string;
}

async function clientDatabaseId(ownerId: string, clientId: string) {
  const rows = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT id FROM oauth_clients WHERE "clientId" = $1 AND "ownerId" = $2::uuid LIMIT 1`, clientId, ownerId);
  if (!rows[0]) throw AppError.notFound("OAuth client not found");
  return rows[0].id;
}

function normalizeOrigins(values: string[] = []) {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean).map((value) => {
    let url: URL;
    try { url = new URL(value); } catch { throw AppError.badRequest("Authorized site must be a valid origin", "INVALID_AUTHORIZED_SITE"); }
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw AppError.badRequest("Authorized sites must be origins without credentials, paths, queries or fragments", "INVALID_AUTHORIZED_SITE");
    }
    if (url.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
      throw AppError.badRequest("Production authorized sites must use HTTPS", "INVALID_AUTHORIZED_SITE");
    }
    if (!["http:", "https:"].includes(url.protocol)) throw AppError.badRequest("Authorized sites must use HTTP or HTTPS", "INVALID_AUTHORIZED_SITE");
    return url.origin;
  }))];
}
function effectiveAllowedScopes(clientId: string, configured: string[]) {
  const scopes = new Set(configured);
  const developerClients = new Set([
    "max_client_llITDlGy6a2tSJBX",
    "max_client_developers_platform_v1",
    "max_client_Rjxv2tyTV7Luek00",
    ...(process.env.MAX_DEVELOPERS_CLIENT_IDS || "").split(",").map((value) => value.trim()).filter(Boolean),
  ]);
  if (developerClients.has(clientId)) scopes.add("developer:manage");
  if (clientId === "max_client_OHnbfpb_bEfwe1z9") {
    for (const scope of ["account:read", "profile:write", "memory:read", "memory:write", "connected-apps:read", "connected-apps:write", "age:read"]) scopes.add(scope);
  }
  return [...scopes];
}

function normalizeFingerprints(values: string[] = []) { return [...new Set(values.map((value) => value.trim().replace(/\s+/g, "").toUpperCase()).filter(Boolean))]; }
function normalizeHttpsUrl(value?: string, field = "URL") { if (!value?.trim()) return null; let url: URL; try { url = new URL(value.trim()); } catch { throw AppError.badRequest(`${field} must be a valid URL`, "INVALID_URL"); } if (url.protocol !== "https:" || url.username || url.password || url.hash) throw AppError.badRequest(`${field} must use HTTPS and must not contain credentials or fragments`, "INVALID_URL"); return url.toString(); }

export const oauthClientConfigService = {
  async get(ownerId: string, clientId: string) {
    const dbId = await clientDatabaseId(ownerId, clientId);
    const rows = await prisma.$queryRawUnsafe<any[]>(`SELECT application_type AS "applicationType", authorized_origins AS "authorizedOrigins", package_name AS "packageName", bundle_id AS "bundleId", certificate_fingerprints AS "certificateFingerprints", logo_url AS "logoUrl", display_name AS "displayName", website_url AS "websiteUrl", manifest_url AS "manifestUrl", verification_status AS "verificationStatus", verified_at AS "verifiedAt" FROM oauth_client_configs WHERE client_id = $1::uuid LIMIT 1`, dbId);
    return rows[0] ?? { applicationType: "WEB", authorizedOrigins: [], packageName: null, bundleId: null, certificateFingerprints: [], logoUrl: null, displayName: null, websiteUrl: null, manifestUrl: null, verificationStatus: "UNVERIFIED", verifiedAt: null };
  },
  async getPublic(clientId: string) {
    const rows = await prisma.$queryRawUnsafe<any[]>(`SELECT display_name AS "displayName", logo_url AS "logoUrl", website_url AS "websiteUrl" FROM oauth_client_configs WHERE client_id = (SELECT id FROM oauth_clients WHERE "clientId" = $1 AND "isActive" = true LIMIT 1) LIMIT 1`, clientId);
    return rows[0] ?? { displayName: null, logoUrl: null, websiteUrl: null };
  },
  async upsert(ownerId: string, clientId: string, input: OAuthClientConfigInput) {
    const dbId = await clientDatabaseId(ownerId, clientId);
    const authorizedOrigins = normalizeOrigins(input.authorizedOrigins);
    const certificateFingerprints = normalizeFingerprints(input.certificateFingerprints);
    const logoUrl = normalizeHttpsUrl(input.logoUrl, "Logo URL");
    const websiteUrl = normalizeHttpsUrl(input.websiteUrl, "Website URL");
    const manifestUrl = normalizeHttpsUrl(input.manifestUrl, "Manifest URL");
    const displayName = input.displayName?.trim() || null;
    if (displayName && displayName.length > 100) throw AppError.badRequest("Display name must be 100 characters or fewer", "INVALID_DISPLAY_NAME");
    if ((input.applicationType === "WEB" || input.applicationType === "SPA") && !authorizedOrigins.length) throw AppError.badRequest("Add at least one authorized site", "AUTHORIZED_SITE_REQUIRED");
    if (input.applicationType === "ANDROID" && !input.packageName?.trim()) throw AppError.badRequest("Android package name is required", "PACKAGE_NAME_REQUIRED");
    if (input.applicationType === "IOS" && !input.bundleId?.trim()) throw AppError.badRequest("iOS bundle ID is required", "BUNDLE_ID_REQUIRED");
    const rows = await prisma.$queryRawUnsafe<any[]>(`INSERT INTO oauth_client_configs (client_id, application_type, authorized_origins, package_name, bundle_id, certificate_fingerprints, logo_url, display_name, website_url, manifest_url, verification_status, verified_at, updated_at) VALUES ($1::uuid, $2, $3::text[], $4::text, $5::text, $6::text[], $7::text, $8::text, $9::text, $10::text, CASE WHEN $10::text IS NULL THEN 'UNVERIFIED' ELSE 'PENDING' END, NULL, CURRENT_TIMESTAMP) ON CONFLICT (client_id) DO UPDATE SET application_type = EXCLUDED.application_type, authorized_origins = EXCLUDED.authorized_origins, package_name = EXCLUDED.package_name, bundle_id = EXCLUDED.bundle_id, certificate_fingerprints = EXCLUDED.certificate_fingerprints, logo_url = EXCLUDED.logo_url, display_name = EXCLUDED.display_name, website_url = EXCLUDED.website_url, manifest_url = EXCLUDED.manifest_url, verification_status = CASE WHEN EXCLUDED.manifest_url IS NULL THEN 'UNVERIFIED' ELSE 'PENDING' END, verified_at = NULL, updated_at = CURRENT_TIMESTAMP RETURNING application_type AS "applicationType", authorized_origins AS "authorizedOrigins", package_name AS "packageName", bundle_id AS "bundleId", certificate_fingerprints AS "certificateFingerprints", logo_url AS "logoUrl", display_name AS "displayName", website_url AS "websiteUrl", manifest_url AS "manifestUrl", verification_status AS "verificationStatus", verified_at AS "verifiedAt"`, dbId, input.applicationType, authorizedOrigins, input.packageName?.trim() || null, input.bundleId?.trim() || null, certificateFingerprints, logoUrl, displayName, websiteUrl, manifestUrl);
    return rows[0];
  },
  async publicClientTest(clientId: string, redirectUri?: string, requestedScopes: string[] = []) {
    const client = await prisma.oAuthClient.findUnique({ where: { clientId }, select: { clientId: true, name: true, redirectUris: true, scopes: true, isActive: true, isConfidential: true } });
    if (!client) return { valid: false, clientId, checks: [{ key: "client", label: "Client ID", ok: false, detail: "Client ID was not found." }] };
    const config = await this.getPublic(clientId);
    const hasBranding = config.displayName !== null || config.logoUrl !== null || config.websiteUrl !== null;
    const checks: Array<{ key: string; label: string; ok: boolean; detail: string }> = [];
    checks.push({ key: "client", label: "Client ID", ok: client.isActive, detail: client.isActive ? "Client is registered and active." : "Client is revoked." });
    checks.push({ key: "client_type", label: "Client authentication", ok: true, detail: client.isConfidential ? "Confidential client: token requests must authenticate with its secret. Never use this mode in browser or mobile code." : "Public client: use Authorization Code with PKCE; do not send a client secret." });
    if (redirectUri) checks.push({ key: "redirect", label: "Redirect URI", ok: client.redirectUris.includes(redirectUri), detail: client.redirectUris.includes(redirectUri) ? "Redirect URI matches exactly." : "Redirect URI is not registered." });
    const allowedScopes = effectiveAllowedScopes(clientId, client.scopes);
    const unsupported = requestedScopes.filter((scope) => !allowedScopes.includes(scope));
    checks.push({ key: "scopes", label: "Permissions", ok: unsupported.length === 0, detail: unsupported.length ? `Not allowed: ${unsupported.join(", ")}` : "Requested permissions are allowed." });
    checks.push({ key: "branding", label: "Branding", ok: true, detail: hasBranding ? "Optional client branding is configured." : "Optional branding has not been configured." });
    return { valid: client.isActive && checks.filter((check) => check.key !== "branding").every((check) => check.ok), client: { clientId: client.clientId, name: config.displayName || client.name, websiteUrl: config.websiteUrl || null, logoUrl: config.logoUrl || null, tokenEndpointAuthMethod: client.isConfidential ? "client_secret" : "none" }, checks, allowedScopes, redirectUris: client.redirectUris };
  },
};
