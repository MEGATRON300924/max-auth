import { prisma } from "../database/prisma";
import { hashPassword, verifyPassword } from "../security/password";
import { generateOpaqueToken, hashToken } from "../security/tokens";
import { AppError } from "../utils/AppError";
import { normalizeRedirectUris } from "../security/oauthRedirectUri";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import jwt from "jsonwebtoken";
import { createHmac, timingSafeEqual, randomUUID } from "crypto";
import { calculateIdleExpiry, wasRotatedRecently } from "../security/sessionPolicy";
import { singleFlight } from "../utils/singleFlight";

export const MAX_OAUTH_SCOPES = ["openid", "profile", "email", "offline_access", "profile:read", "profile:write", "email:read", "account:read", "age:read", "identity:read", "memory:read", "memory:write", "connected-apps:read", "connected-apps:write", "home:devices:read", "home:devices:control", "developer:manage", "business:read", "business:manage", "business:members:read", "business:members:manage", "business:apps:manage", "hosting.servers.read", "hosting.console.read", "hosting.files.read", "hosting.plugins.install", "hosting.config.write", "hosting.server.control", "hosting.knowledge.write", "partner.services.read", "partner.accounts.provision", "partner.actions.execute"];
const DEFAULT_SCOPES = ["openid", "profile", "email"];
const expiry = (minutes: number) => new Date(Date.now() + minutes * 60 * 1000);
const days = (value: number) => new Date(Date.now() + value * 24 * 60 * 60 * 1000);
const DEVELOPER_MANAGEMENT_SCOPE = "developer:manage";
const MAX_CHAT_CLIENT_ID = "max_client_OHnbfpb_bEfwe1z9";
function isDeveloperPortalClient(clientId: string) { return new Set(["max_client_llITDlGy6a2tSJBX", "max_client_developers_platform_v1", "max_client_Rjxv2tyTV7Luek00", ...env.MAX_DEVELOPERS_CLIENT_IDS.split(",").map((value) => value.trim()).filter(Boolean)]).has(clientId); }
const DEVELOPER_PORTAL_ALLOWED_SCOPES = new Set(["openid", "profile", "email", "offline_access", DEVELOPER_MANAGEMENT_SCOPE]);
const PARTNER_INTEGRATION_SCOPES = new Set(["hosting.servers.read", "hosting.console.read", "hosting.files.read", "hosting.plugins.install", "hosting.config.write", "hosting.server.control", "hosting.knowledge.write", "partner.services.read", "partner.accounts.provision", "partner.actions.execute"]);
async function assertPartnerHostingScopesAllowed(client: { id: string }, scopes: string[]) {
  const requested = scopes.filter((scope) => PARTNER_INTEGRATION_SCOPES.has(scope));
  if (!requested.length) return;
  const application = await prisma.partnerIntegrationApplication.findUnique({
    where: { oauthClientId: client.id },
    select: { status: true, approvedScopes: true }
  });
  if (!application || application.status !== "APPROVED" || requested.some((scope) => !application.approvedScopes.includes(scope))) {
    throw AppError.badRequest("Partner integration permissions are available only to an approved MAX partner and only for scopes granted by MAX", "INVALID_SCOPE", { notAllowedScopes: requested });
  }
}
function assertDeveloperScopeAllowed(clientId: string, scopes: string[]) { const officialClient = isDeveloperPortalClient(clientId); if (scopes.includes(DEVELOPER_MANAGEMENT_SCOPE) && !officialClient) throw AppError.badRequest("Developer management permission is reserved for the official MAX for Developers application", "INVALID_SCOPE", { notAllowedScopes: [DEVELOPER_MANAGEMENT_SCOPE] }); if (officialClient) { const unnecessaryScopes = scopes.filter((scope) => !DEVELOPER_PORTAL_ALLOWED_SCOPES.has(scope)); if (unnecessaryScopes.length) throw AppError.badRequest("MAX for Developers can request only the permissions it needs", "INVALID_SCOPE", { notAllowedScopes: unnecessaryScopes }); } }

type OAuthIntrospectionResult =
  | { active: false }
  | {
      active: true;
      client_id: string;
      user: { id: string; email: string; username: string; displayName: string | null; avatarUrl: string | null; subscriptionTier: string; verificationStatus: string; status: string; dateOfBirth: Date | null; timezone: string | null; parentalApprovalGraceUntil: Date | null };
      scopes: string[];
      exp: number;
      business_id?: string;
      business_record_id?: string;
      business_name?: string;
      business_role?: string;
    };
type AuthorizationRequest = { clientId: string; clientName: string; clientLogo?: string; clientWebsite?: string; redirectUri: string; scopes: string[]; businessId?: string; businessPublicId?: string; businessName?: string; codeChallenge?: string; codeChallengeMethod?: "S256"; state: string; nonce?: string; exp: number };
function scopesFor(requested: string[], allowed: string[], defaultScopes: string[] = DEFAULT_SCOPES) { const scopes = [...new Set(requested.length ? requested : defaultScopes)]; const allowedSet = new Set(allowed.length ? allowed : DEFAULT_SCOPES); const invalidScopes = scopes.filter((scope) => !MAX_OAUTH_SCOPES.includes(scope)); if (invalidScopes.length) throw AppError.badRequest("One or more requested scopes are invalid", "INVALID_SCOPE", { invalidScopes }); const notAllowedScopes = scopes.filter((scope) => !allowedSet.has(scope)); if (notAllowedScopes.length) throw AppError.badRequest("One or more requested scopes are not allowed for this application", "INVALID_SCOPE", { notAllowedScopes }); return scopes; }
function signAuthorizationRequest(request: Omit<AuthorizationRequest, "exp">, ttlSeconds = Math.max(env.OAUTH_AUTH_CODE_TTL_MINUTES * 60, env.EMAIL_VERIFICATION_TOKEN_TTL_HOURS * 60 * 60)) { const payload: AuthorizationRequest = { ...request, exp: Math.floor(Date.now() / 1000) + ttlSeconds }; const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url"); const signature = createHmac("sha256", env.JWT_ACCESS_SECRET).update(encoded).digest("base64url"); return `${encoded}.${signature}`; }
function verifyAuthorizationRequest(raw: string): AuthorizationRequest { const parts = String(raw || "").split("."); const [encoded, signature] = parts; if (parts.length !== 2 || !encoded || !signature || raw.length > 8192) throw AppError.badRequest("Invalid authorization request", "INVALID_REQUEST"); const expected = createHmac("sha256", env.JWT_ACCESS_SECRET).update(encoded).digest("base64url"); const provided = Buffer.from(signature); const expectedBuffer = Buffer.from(expected); if (provided.length !== expectedBuffer.length || !timingSafeEqual(provided, expectedBuffer)) throw AppError.badRequest("Invalid authorization request", "INVALID_REQUEST"); let payload: AuthorizationRequest; try { payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")); } catch { throw AppError.badRequest("Invalid authorization request", "INVALID_REQUEST"); } if (!payload?.clientId || !payload?.clientName || !payload?.redirectUri || !Array.isArray(payload.scopes) || (payload.scopes.some((scope) => scope.startsWith("business:")) && (!payload.businessId || !payload.businessPublicId || !payload.businessName)) || (payload.codeChallenge !== undefined && (!/^[A-Za-z0-9_-]{43,128}$/.test(payload.codeChallenge) || payload.codeChallengeMethod !== "S256")) || (payload.codeChallenge === undefined && payload.codeChallengeMethod !== undefined) || !payload?.state || payload.state.length > 2048 || typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000) || (payload.nonce !== undefined && (typeof payload.nonce !== "string" || payload.nonce.length < 8 || payload.nonce.length > 255))) throw AppError.badRequest("Authorization request expired or invalid", "INVALID_REQUEST"); return payload; }
function signIdToken(user: { id: string; email: string; username: string; displayName: string | null; avatarUrl: string | null; verificationStatus: string }, clientId: string, nonce?: string) { if (!env.OIDC_PRIVATE_KEY) throw new AppError("MAX Auth OIDC signing is not configured", 503, "OIDC_NOT_CONFIGURED"); return jwt.sign({ sub: user.id, email: user.email, email_verified: user.verificationStatus === "VERIFIED", preferred_username: user.username, name: user.displayName, picture: user.avatarUrl || `${(env.FRONTEND_URL.endsWith("/") ? env.FRONTEND_URL.slice(0, -1) : env.FRONTEND_URL)}/user.png`, ...(nonce ? { nonce } : {}) }, env.OIDC_PRIVATE_KEY.replace(/\\n/g, "\n"), { algorithm: "RS256", expiresIn: env.OIDC_ID_TOKEN_TTL_SECONDS, issuer: env.OIDC_ISSUER, audience: clientId, keyid: env.OIDC_KEY_ID } as jwt.SignOptions); }
async function loadClient(clientId: string) { const client = await prisma.oAuthClient.findUnique({ where: { clientId } }); if (!client || !client.isActive) throw AppError.unauthorized("Invalid OAuth client", "INVALID_CLIENT"); return client; }



export const oauthService = {
  async createClient(ownerId: string, data: { name: string; redirectUris: string[]; scopes: string[]; isConfidential?: boolean }) { if (!data.name?.trim()) throw AppError.badRequest("Application name is required", "INVALID_CLIENT_METADATA"); if (data.scopes.includes("profile:write")) throw AppError.badRequest("The profile:write permission is reserved for the official MAX Chat application", "INVALID_SCOPE", { notAllowedScopes: ["profile:write"] }); if (data.scopes.includes(DEVELOPER_MANAGEMENT_SCOPE)) throw AppError.badRequest("Developer management permission cannot be assigned to newly created applications", "INVALID_SCOPE", { notAllowedScopes: [DEVELOPER_MANAGEMENT_SCOPE] }); const scopes = scopesFor(data.scopes, MAX_OAUTH_SCOPES); const redirectUris = normalizeRedirectUris(data.redirectUris); const clientId = `max_client_${generateOpaqueToken(12)}`; const clientSecret = generateOpaqueToken(32); const client = await prisma.oAuthClient.create({ data: { clientId, clientSecretHash: await hashPassword(clientSecret), name: data.name.trim(), ownerId, redirectUris, scopes, isConfidential: data.isConfidential ?? false } }); await auditService.record("OAUTH_CLIENT_CREATED", { userId: ownerId, metadata: { clientId, name: client.name, isConfidential: client.isConfidential } }); return { client, clientSecret: client.isConfidential ? clientSecret : undefined }; },
  listClientsForOwner(ownerId: string) { return prisma.oAuthClient.findMany({ where: { ownerId }, select: { id: true, clientId: true, name: true, redirectUris: true, scopes: true, isConfidential: true, isActive: true, createdAt: true, updatedAt: true }, orderBy: { createdAt: "desc" } }); },
  async updateClient(ownerId: string, id: string, data: { name?: string; redirectUris?: string[]; scopes?: string[]; isConfidential?: boolean }) { const client = await prisma.oAuthClient.findUnique({ where: { id } }); if (!client || client.ownerId !== ownerId) throw AppError.notFound("OAuth client not found"); const redirectUris = data.redirectUris ? normalizeRedirectUris(data.redirectUris) : client.redirectUris; if (data.scopes?.includes("profile:write") && client.clientId !== MAX_CHAT_CLIENT_ID) throw AppError.badRequest("The profile:write permission is reserved for the official MAX Chat application", "INVALID_SCOPE", { notAllowedScopes: ["profile:write"] }); if (data.scopes) assertDeveloperScopeAllowed(client.clientId, data.scopes); const scopes = data.scopes ? scopesFor(data.scopes, MAX_OAUTH_SCOPES) : [...client.scopes]; if (isDeveloperPortalClient(client.clientId) && !scopes.includes(DEVELOPER_MANAGEMENT_SCOPE)) scopes.push(DEVELOPER_MANAGEMENT_SCOPE); const redirectUrisChanged = JSON.stringify(redirectUris) !== JSON.stringify(client.redirectUris); const scopesChanged = JSON.stringify([...scopes].sort()) !== JSON.stringify([...client.scopes].sort()); const authModeChanged = data.isConfidential !== undefined && data.isConfidential !== client.isConfidential; const updated = await prisma.$transaction(async (tx) => { const result = await tx.oAuthClient.update({ where: { id }, data: { name: data.name?.trim() || client.name, redirectUris, scopes, ...(data.isConfidential !== undefined ? { isConfidential: data.isConfidential } : {}) } }); if (redirectUrisChanged || scopesChanged || authModeChanged) { await tx.oAuthAuthorizationCode.deleteMany({ where: { clientId: id } }); await tx.oAuthAccessToken.updateMany({ where: { clientId: id, revokedAt: null }, data: { revokedAt: new Date() } }); await tx.oAuthRefreshToken.updateMany({ where: { clientId: id, revokedAt: null }, data: { revokedAt: new Date() } }); await tx.oAuthConsent.updateMany({ where: { clientId: id, revokedAt: null }, data: { revokedAt: new Date() } }); } return result; }); return updated; },
  async updateClientAsAdmin(id: string, data: { name?: string; redirectUris?: string[]; scopes?: string[]; isConfidential?: boolean }) {
    const client = await prisma.oAuthClient.findUnique({ where: { id } });
    if (!client) throw AppError.notFound("OAuth client not found");
    const redirectUris = data.redirectUris ? normalizeRedirectUris(data.redirectUris) : client.redirectUris;
    if (data.scopes?.includes("profile:write") && client.clientId !== MAX_CHAT_CLIENT_ID) {
      throw AppError.badRequest("The profile:write permission is reserved for the official MAX Chat application", "INVALID_SCOPE", { notAllowedScopes: ["profile:write"] });
    }
    if (data.scopes) assertDeveloperScopeAllowed(client.clientId, data.scopes);
    const scopes = data.scopes ? scopesFor(data.scopes, MAX_OAUTH_SCOPES) : [...client.scopes];
    if (isDeveloperPortalClient(client.clientId) && !scopes.includes(DEVELOPER_MANAGEMENT_SCOPE)) scopes.push(DEVELOPER_MANAGEMENT_SCOPE);
    const redirectUrisChanged = JSON.stringify(redirectUris) !== JSON.stringify(client.redirectUris);
    const scopesChanged = JSON.stringify([...scopes].sort()) !== JSON.stringify([...client.scopes].sort());
    const authModeChanged = data.isConfidential !== undefined && data.isConfidential !== client.isConfidential;
    return prisma.$transaction(async (tx) => {
      const updated = await tx.oAuthClient.update({
        where: { id },
        data: {
          name: data.name?.trim() || client.name,
          redirectUris,
          scopes,
          ...(data.isConfidential !== undefined ? { isConfidential: data.isConfidential } : {}),
        },
        select: { id: true, clientId: true, name: true, ownerId: true, redirectUris: true, scopes: true, isConfidential: true, isActive: true, updatedAt: true },
      });
      if (redirectUrisChanged || scopesChanged || authModeChanged) {
        const revokedAt = new Date();
        await tx.oAuthAuthorizationCode.deleteMany({ where: { clientId: id } });
        await tx.oAuthAccessToken.updateMany({ where: { clientId: id, revokedAt: null }, data: { revokedAt } });
        await tx.oAuthRefreshToken.updateMany({ where: { clientId: id, revokedAt: null }, data: { revokedAt } });
        await tx.oAuthConsent.updateMany({ where: { clientId: id, revokedAt: null }, data: { revokedAt } });
      }
      return updated;
    });
  },
  async rotateClientSecret(ownerId: string, id: string) { const client = await prisma.oAuthClient.findUnique({ where: { id } }); if (!client || client.ownerId !== ownerId) throw AppError.notFound("OAuth client not found"); if (!client.isConfidential) throw AppError.badRequest("Public OAuth clients do not use client secrets", "PUBLIC_CLIENT"); const clientSecret = generateOpaqueToken(32); await prisma.oAuthClient.update({ where: { id }, data: { clientSecretHash: await hashPassword(clientSecret) } }); await auditService.record("OAUTH_CLIENT_SECRET_ROTATED", { userId: ownerId, metadata: { clientId: client.clientId } }); return { clientId: client.clientId, clientSecret }; },
  async revokeClient(ownerId: string, id: string) { const client = await prisma.oAuthClient.findUnique({ where: { id } }); if (!client || client.ownerId !== ownerId) throw AppError.notFound("OAuth client not found"); await prisma.$transaction([prisma.oAuthClient.update({ where: { id }, data: { isActive: false } }), prisma.oAuthAccessToken.updateMany({ where: { clientId: id, revokedAt: null }, data: { revokedAt: new Date() } }), prisma.oAuthRefreshToken.updateMany({ where: { clientId: id, revokedAt: null }, data: { revokedAt: new Date() } }), prisma.oAuthAuthorizationCode.deleteMany({ where: { clientId: id } })]); return prisma.oAuthClient.findUnique({ where: { id }, select: { id: true, clientId: true, name: true, isActive: true } }); },
  listConsentsForUser(userId: string) { return prisma.oAuthConsent.findMany({ where: { userId, revokedAt: null }, include: { client: { select: { name: true, clientId: true } } }, orderBy: { grantedAt: "desc" } }); },
  async revokeConsent(userId: string, consentId: string) {
    const consent = await prisma.oAuthConsent.findUnique({ where: { id: consentId } });
    if (!consent || consent.userId !== userId) throw AppError.notFound("Consent record not found");
    const now = new Date();
    const partnerApplication = await prisma.partnerIntegrationApplication.findUnique({
      where: { oauthClientId: consent.clientId },
      select: { id: true }
    });
    await prisma.$transaction([
      prisma.oAuthConsent.update({ where: { id: consentId }, data: { revokedAt: now } }),
      prisma.oAuthAccessToken.updateMany({ where: { clientId: consent.clientId, userId, revokedAt: null }, data: { revokedAt: now } }),
      prisma.oAuthRefreshToken.updateMany({ where: { clientId: consent.clientId, userId, revokedAt: null }, data: { revokedAt: now } }),
      prisma.oAuthAuthorizationCode.deleteMany({ where: { clientId: consent.clientId, userId } }),
      ...(partnerApplication ? [prisma.partnerAccountLink.updateMany({ where: { applicationId: partnerApplication.id, userId, revokedAt: null }, data: { revokedAt: now } })] : [])
    ]);
    await auditService.record("OAUTH_CONSENT_REVOKED", { userId, metadata: { clientId: consent.clientId, partnerAccountLinksRevoked: Boolean(partnerApplication) } });
  },
  async getAuthorizationRequest(input: { clientId: string; redirectUri: string; responseType: string; scope?: string; state?: string; codeChallenge?: string; codeChallengeMethod?: string; businessId?: string; branding?: { name?: string; logo?: string; website?: string }; nonce?: string }) { if (input.responseType !== "code") throw AppError.badRequest("Only response_type=code is supported", "UNSUPPORTED_RESPONSE_TYPE"); if (!input.state || input.state.length > 2048) throw AppError.badRequest("state must be between 1 and 2048 characters", "STATE_REQUIRED"); if (input.scope && input.scope.length > 2048) throw AppError.badRequest("Requested scopes are too long", "INVALID_SCOPE"); if (input.nonce !== undefined && (input.nonce.length < 8 || input.nonce.length > 255)) throw AppError.badRequest("Invalid OIDC nonce", "INVALID_REQUEST"); const client = await loadClient(input.clientId); if (!client.redirectUris.includes(input.redirectUri)) throw AppError.badRequest("Invalid redirect URI", "INVALID_REDIRECT_URI"); normalizeRedirectUris([input.redirectUri]); if (input.codeChallenge !== undefined) { if (input.codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(input.codeChallenge)) throw AppError.badRequest("Invalid PKCE challenge", "INVALID_REQUEST"); } else if (!client.isConfidential) throw AppError.badRequest("S256 PKCE is required for public OAuth clients", "PKCE_REQUIRED"); const googleHomeDefaultScopes = input.clientId === env.GOOGLE_CLIENT_ID ? ["openid", "profile", "email", "offline_access", "home:devices:read", "home:devices:control"] : DEFAULT_SCOPES; const scopes = scopesFor((input.scope ?? "").split(/\s+/).filter(Boolean), [...client.scopes, ...(isDeveloperPortalClient(client.clientId) ? [DEVELOPER_MANAGEMENT_SCOPE] : []), ...(client.clientId === MAX_CHAT_CLIENT_ID ? ["account:read", "age:read", "profile:write", "memory:read", "memory:write", "connected-apps:read", "connected-apps:write"] : [])], googleHomeDefaultScopes); if (scopes.includes("age:read") && client.clientId !== MAX_CHAT_CLIENT_ID) throw AppError.badRequest("The age:read permission is reserved for the official MAX Chat application", "INVALID_SCOPE", { notAllowedScopes: ["age:read"] }); assertDeveloperScopeAllowed(client.clientId, scopes); await assertPartnerHostingScopesAllowed(client, scopes); const clientName = input.branding?.name?.trim() || client.name; const requiresBusinessContext = scopes.some((scope) => scope.startsWith("business:")); let businessContext: { id: string; businessId: string; displayName: string } | null = null; if (requiresBusinessContext && !input.businessId) throw AppError.badRequest("A business_id is required for business permissions", "BUSINESS_CONTEXT_REQUIRED"); if (input.businessId) { if (!requiresBusinessContext) throw AppError.badRequest("business_id can only be used with business permissions", "BUSINESS_SCOPE_REQUIRED"); const business = await prisma.business.findUnique({ where: { businessId: input.businessId }, select: { id: true, businessId: true, displayName: true, status: true, verificationStatus: true, emailVerifiedAt: true } }); if (!business || business.status !== "ACTIVE" || business.verificationStatus !== "VERIFIED") throw AppError.badRequest("The requested business is unavailable or has not been approved", "BUSINESS_NOT_AVAILABLE"); if (scopes.includes("business:apps:manage") && !business.emailVerifiedAt) throw AppError.badRequest("Verify the business email before connecting MAX products", "BUSINESS_EMAIL_UNVERIFIED"); businessContext = { id: business.id, businessId: business.businessId, displayName: business.displayName }; } const requestToken = signAuthorizationRequest({ clientId: client.clientId, clientName, clientLogo: input.branding?.logo, clientWebsite: input.branding?.website, redirectUri: input.redirectUri, scopes, ...(businessContext ? { businessId: businessContext.id, businessPublicId: businessContext.businessId, businessName: businessContext.displayName } : {}), ...(input.codeChallenge ? { codeChallenge: input.codeChallenge, codeChallengeMethod: "S256" as const } : {}), state: input.state, ...(input.nonce ? { nonce: input.nonce } : {}) }); return { client, scopes, requestToken, businessContext: businessContext ? { businessId: businessContext.businessId, displayName: businessContext.displayName } : null }; },
  async inspectAuthorizationRequest(rawToken: string) { const request = verifyAuthorizationRequest(rawToken); const client = await loadClient(request.clientId); if (!client.redirectUris.includes(request.redirectUri)) throw AppError.badRequest("Invalid redirect URI", "INVALID_REDIRECT_URI"); normalizeRedirectUris([request.redirectUri]); const scopes = scopesFor(request.scopes, [...client.scopes, ...(isDeveloperPortalClient(client.clientId) ? [DEVELOPER_MANAGEMENT_SCOPE] : []), ...(client.clientId === MAX_CHAT_CLIENT_ID ? ["account:read", "profile:write", "memory:read", "memory:write", "connected-apps:read", "connected-apps:write", "age:read"] : [])]); assertDeveloperScopeAllowed(client.clientId, scopes); await assertPartnerHostingScopesAllowed(client, scopes); if (JSON.stringify(scopes) !== JSON.stringify(request.scopes)) {
      const notAllowedScopes = request.scopes.filter((scope) =>
        !client.scopes.includes(scope) &&
        !(isDeveloperPortalClient(client.clientId) && scope === DEVELOPER_MANAGEMENT_SCOPE) &&
        !(client.clientId === MAX_CHAT_CLIENT_ID && ["account:read", "profile:write", "memory:read", "memory:write", "connected-apps:read", "connected-apps:write", "age:read"].includes(scope))
      );
      throw AppError.badRequest("Authorization request permissions have changed", "INVALID_SCOPE", { notAllowedScopes });
    } let businessContext: { businessId: string; displayName: string } | null = null; if (request.businessId) { const business = await prisma.business.findUnique({ where: { id: request.businessId }, select: { businessId: true, displayName: true, status: true, verificationStatus: true } }); if (!business || business.status !== "ACTIVE" || business.verificationStatus !== "VERIFIED" || business.businessId !== request.businessPublicId) throw AppError.badRequest("The requested business is unavailable", "BUSINESS_NOT_AVAILABLE"); businessContext = { businessId: business.businessId, displayName: business.displayName }; } return { clientId: client.clientId, clientName: request.clientName, clientLogo: request.clientLogo, clientWebsite: request.clientWebsite, redirectUri: request.redirectUri, scopes, ...(businessContext ? { businessId: businessContext.businessId, businessName: businessContext.displayName } : {}), codeChallenge: request.codeChallenge, codeChallengeMethod: request.codeChallengeMethod, state: request.state, expiresAt: request.exp }; },
  async extendAuthorizationRequest(rawToken: string) { const request = verifyAuthorizationRequest(rawToken); await this.inspectAuthorizationRequest(rawToken); const { exp: _expiredAt, ...payload } = request; void _expiredAt; return signAuthorizationRequest(payload, env.EMAIL_VERIFICATION_TOKEN_TTL_HOURS * 60 * 60); },
  async issueAuthorizationCode(input: { clientId: string; userId: string; redirectUri: string; scopes: string[]; codeChallenge?: string; codeChallengeMethod?: string; state?: string; requestToken?: string }) { const client = await loadClient(input.clientId); if (!client.redirectUris.includes(input.redirectUri)) throw AppError.badRequest("Invalid redirect URI", "INVALID_REDIRECT_URI"); normalizeRedirectUris([input.redirectUri]); if (input.codeChallenge !== undefined) { if (input.codeChallengeMethod !== "S256" || !/^[A-Za-z0-9_-]{43,128}$/.test(input.codeChallenge)) throw AppError.badRequest("Invalid PKCE challenge", "INVALID_REQUEST"); } else if (!client.isConfidential) throw AppError.badRequest("S256 PKCE is required for public OAuth clients", "PKCE_REQUIRED"); if (!input.requestToken) throw AppError.badRequest("Authorization request is required", "INVALID_REQUEST"); const request = verifyAuthorizationRequest(input.requestToken); if (request.clientId !== client.clientId || request.redirectUri !== input.redirectUri || request.codeChallenge !== input.codeChallenge || request.codeChallengeMethod !== input.codeChallengeMethod || request.state !== input.state) throw AppError.badRequest("Authorization request does not match", "INVALID_REQUEST"); const scopes = scopesFor(request.scopes, [...client.scopes, ...(isDeveloperPortalClient(client.clientId) ? [DEVELOPER_MANAGEMENT_SCOPE] : []), ...(client.clientId === MAX_CHAT_CLIENT_ID ? ["account:read", "profile:write", "memory:read", "memory:write", "connected-apps:read", "connected-apps:write", "age:read"] : [])]); assertDeveloperScopeAllowed(client.clientId, scopes); if (JSON.stringify(scopes) !== JSON.stringify([...new Set(input.scopes)])) throw AppError.badRequest("Approved permissions do not match the authorization request", "INVALID_SCOPE"); let businessId: string | null = null; if (scopes.some((scope) => scope.startsWith("business:"))) { if (!request.businessId) throw AppError.badRequest("A business context is required for these permissions", "BUSINESS_CONTEXT_REQUIRED"); const business = await prisma.business.findUnique({ where: { id: request.businessId }, select: { id: true, status: true, verificationStatus: true, businessId: true } }); const membership = await prisma.businessMembership.findUnique({ where: { businessId_userId: { businessId: request.businessId, userId: input.userId } }, select: { status: true, role: true } }); if (!business || business.status !== "ACTIVE" || business.verificationStatus !== "VERIFIED" || business.businessId !== request.businessPublicId || !membership || membership.status !== "ACTIVE") throw AppError.forbidden("You must be an active member of the selected business to authorize it", "BUSINESS_MEMBERSHIP_REQUIRED"); const ownerAdmin = membership.role === "OWNER" || membership.role === "ADMINISTRATOR"; if (scopes.includes("business:manage") && !ownerAdmin) throw AppError.forbidden("Only a business owner or administrator can authorize business management access", "BUSINESS_PERMISSION_DENIED"); if (scopes.includes("business:members:manage") && !ownerAdmin) throw AppError.forbidden("Only a business owner or administrator can authorize member management access", "BUSINESS_PERMISSION_DENIED"); if (scopes.includes("business:apps:manage") && !ownerAdmin && membership.role !== "DEVELOPER") throw AppError.forbidden("Only a business owner, administrator, or developer can authorize connected-app management", "BUSINESS_PERMISSION_DENIED"); businessId = business.id; } const rawCode = generateOpaqueToken(48); const existingConsent = await prisma.oAuthConsent.findUnique({ where: { clientId_userId: { clientId: client.id, userId: input.userId } } }); const previousScopes = existingConsent?.revokedAt ? [] : (existingConsent?.scopes ?? []); const scopeReduction = previousScopes.some((scope) => !new Set(scopes).has(scope)); await prisma.$transaction(async (tx) => { if (scopeReduction) { const revokedAt = new Date(); await tx.oAuthAccessToken.updateMany({ where: { clientId: client.id, userId: input.userId, revokedAt: null }, data: { revokedAt } }); await tx.oAuthRefreshToken.updateMany({ where: { clientId: client.id, userId: input.userId, revokedAt: null }, data: { revokedAt } }); await tx.oAuthAuthorizationCode.deleteMany({ where: { clientId: client.id, userId: input.userId } }); } await tx.oAuthAuthorizationCode.create({ data: { codeHash: hashToken(rawCode), clientId: client.id, userId: input.userId, redirectUri: input.redirectUri, businessId, scopes, codeChallenge: input.codeChallenge ?? null, codeChallengeMethod: input.codeChallengeMethod ?? null, nonce: request.nonce, expiresAt: expiry(env.OAUTH_AUTH_CODE_TTL_MINUTES) } }); await tx.oAuthConsent.upsert({ where: { clientId_userId: { clientId: client.id, userId: input.userId } }, create: { clientId: client.id, userId: input.userId, scopes }, update: { scopes, grantedAt: new Date(), revokedAt: null } }); }); await auditService.record("OAUTH_CONSENT_GRANTED", { userId: input.userId, metadata: { clientId: client.clientId, scopes, previousScopes, scopeReduction } }); return rawCode; },
  async exchangeCode(input: { code: string; clientId: string; redirectUri: string; codeVerifier?: string; clientSecret?: string }) { const client = await loadClient(input.clientId); if (!client.redirectUris.includes(input.redirectUri)) throw AppError.badRequest("Invalid redirect URI", "INVALID_REDIRECT_URI"); normalizeRedirectUris([input.redirectUri]); if (client.isConfidential && (!input.clientSecret || !(await verifyPassword(client.clientSecretHash, input.clientSecret)))) throw AppError.unauthorized("Invalid client credentials", "INVALID_CLIENT"); const record = await prisma.oAuthAuthorizationCode.findUnique({ where: { codeHash: hashToken(input.code) } }); if (!record || record.clientId !== client.id || record.expiresAt < new Date() || record.redirectUri !== input.redirectUri) throw AppError.badRequest("Invalid or expired authorization code", "INVALID_GRANT");
    if (record.usedAt) {
      const revokedAt = new Date();
      await prisma.$transaction([
        prisma.oAuthAccessToken.updateMany({ where: { clientId: client.id, userId: record.userId, revokedAt: null }, data: { revokedAt } }),
        prisma.oAuthRefreshToken.updateMany({ where: { clientId: client.id, userId: record.userId, revokedAt: null }, data: { revokedAt } }),
      ]);
      throw AppError.badRequest("Authorization code has already been used", "INVALID_GRANT");
    } if (record.codeChallenge) { if (!input.codeVerifier) throw AppError.badRequest("PKCE verifier required", "PKCE_REQUIRED"); const crypto = await import("crypto"); const digest = crypto.createHash("sha256").update(input.codeVerifier).digest("base64url"); if (digest !== record.codeChallenge) throw AppError.badRequest("Invalid PKCE verifier", "INVALID_GRANT"); } else if (!client.isConfidential) throw AppError.badRequest("PKCE is required for public OAuth clients", "INVALID_GRANT"); const user = await prisma.user.findUnique({ where: { id: record.userId }, select: { id: true, email: true, username: true, displayName: true, avatarUrl: true, subscriptionTier: true, verificationStatus: true, status: true } }); if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("Account is not active", "ACCOUNT_INACTIVE"); const idToken = record.scopes.includes("openid") ? signIdToken(user, client.clientId, record.nonce || undefined) : undefined; const now = new Date(); const accessToken = generateOpaqueToken(48); const shouldIssueRefreshToken = record.scopes.includes("offline_access"); const refreshToken = shouldIssueRefreshToken ? generateOpaqueToken(48) : undefined; const refreshFamilyId = shouldIssueRefreshToken ? randomUUID() : undefined; const absoluteExpiresAt = shouldIssueRefreshToken ? days(env.SESSION_ABSOLUTE_TIMEOUT_DAYS) : undefined; const idleExpiresAt = absoluteExpiresAt ? calculateIdleExpiry(now, absoluteExpiresAt, env.SESSION_IDLE_TIMEOUT_DAYS) : undefined; const result = await prisma.$transaction(async (tx) => { const claimed = await tx.oAuthAuthorizationCode.updateMany({ where: { id: record.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } }); if (claimed.count !== 1) throw AppError.badRequest("Authorization code has already been used", "INVALID_GRANT"); if (record.businessId) await tx.businessAppConnection.upsert({ where: { businessId_clientId: { businessId: record.businessId, clientId: client.id } }, create: { businessId: record.businessId, clientId: client.id, authorizedById: record.userId, scopes: record.scopes, status: "ACTIVE" }, update: { authorizedById: record.userId, scopes: record.scopes, status: "ACTIVE", connectedAt: new Date(), revokedAt: null } }); await tx.oAuthAccessToken.create({ data: { tokenHash: hashToken(accessToken), clientId: client.id, userId: record.userId, businessId: record.businessId, scopes: record.scopes, refreshFamilyId, expiresAt: expiry(env.OAUTH_ACCESS_TOKEN_TTL_MINUTES) } }); if (refreshToken && refreshFamilyId && absoluteExpiresAt && idleExpiresAt) await tx.oAuthRefreshToken.create({ data: { tokenHash: hashToken(refreshToken), clientId: client.id, userId: record.userId, businessId: record.businessId, scopes: record.scopes, familyId: refreshFamilyId, expiresAt: absoluteExpiresAt, absoluteExpiresAt, idleExpiresAt, lastUsedAt: now } }); return { accessToken, refreshToken }; }); return { token_type: "Bearer", access_token: result.accessToken, expires_in: env.OAUTH_ACCESS_TOKEN_TTL_MINUTES * 60, scope: record.scopes.join(" "), ...(result.refreshToken ? { refresh_token: result.refreshToken } : {}), ...(idToken ? { id_token: idToken } : {}) }; },
  async refreshAccessToken(refreshToken: string, clientId: string, clientSecret?: string) {
    // Coalesce simultaneous requests presenting the same rotating token in this MAX Auth instance.
    // The database compare-and-swap below remains the cross-instance safety boundary.
    return singleFlight(`oauth-refresh:${clientId}:${hashToken(refreshToken || "")}`, async () => {
    const client = await loadClient(clientId);
    if (client.isConfidential && (!clientSecret || !(await verifyPassword(client.clientSecretHash, clientSecret)))) {
      throw AppError.unauthorized("Invalid client credentials", "INVALID_CLIENT");
    }

    const tokenHash = hashToken(refreshToken || "");
    const record = await prisma.oAuthRefreshToken.findUnique({ where: { tokenHash } });
    if (!record || record.clientId !== client.id) {
      throw AppError.badRequest("Invalid refresh token", "INVALID_GRANT");
    }

    const now = new Date();
    if (record.revokedAt) {
      const rotatedRecently = wasRotatedRecently(record.revokedAt, now);
      if (rotatedRecently) {
        throw AppError.conflict("This refresh token was just rotated by another request. Retry with the updated token.", "REFRESH_TOKEN_ROTATED");
      }
      await prisma.$transaction([
        prisma.oAuthAccessToken.updateMany({ where: { refreshFamilyId: record.familyId, revokedAt: null }, data: { revokedAt: now } }),
        prisma.oAuthRefreshToken.updateMany({ where: { familyId: record.familyId, revokedAt: null }, data: { revokedAt: now } }),
      ]);
      throw AppError.badRequest("Refresh token reuse detected", "REFRESH_TOKEN_REUSE");
    }

    if (record.expiresAt <= now || record.absoluteExpiresAt <= now || record.idleExpiresAt <= now) {
      throw AppError.badRequest("Refresh token expired", "INVALID_GRANT");
    }

    if (record.businessId) {
      const [business, membership, connection] = await Promise.all([
        prisma.business.findUnique({ where: { id: record.businessId }, select: { status: true, verificationStatus: true, emailVerifiedAt: true } }),
        prisma.businessMembership.findUnique({ where: { businessId_userId: { businessId: record.businessId, userId: record.userId } }, select: { role: true, status: true } }),
        prisma.businessAppConnection.findUnique({ where: { businessId_clientId: { businessId: record.businessId, clientId: client.id } }, select: { status: true } }),
      ]);
      if (!business || business.status !== "ACTIVE" || business.verificationStatus !== "VERIFIED" || (record.scopes.includes("business:apps:manage") && !business.emailVerifiedAt) || !membership || membership.status !== "ACTIVE" || !connection || connection.status !== "ACTIVE") {
        throw AppError.badRequest("Business access was revoked or needs email verification; authorize the business again to continue", "INVALID_GRANT");
      }
      const ownerAdmin = membership.role === "OWNER" || membership.role === "ADMINISTRATOR";
      if ((record.scopes.includes("business:manage") || record.scopes.includes("business:members:manage")) && !ownerAdmin) {
        throw AppError.badRequest("Your business role no longer permits this access", "INVALID_GRANT");
      }
      if (record.scopes.includes("business:apps:manage") && !ownerAdmin && membership.role !== "DEVELOPER") {
        throw AppError.badRequest("Your business role no longer permits this access", "INVALID_GRANT");
      }
    }

    const user = await prisma.user.findUnique({ where: { id: record.userId }, select: { status: true } });
    if (!user || user.status !== "ACTIVE") throw AppError.unauthorized("Account is not active", "ACCOUNT_INACTIVE");

    const newAccessToken = generateOpaqueToken(48);
    const newRefreshToken = generateOpaqueToken(48);
    const nextIdleExpiry = calculateIdleExpiry(now, record.absoluteExpiresAt, env.SESSION_IDLE_TIMEOUT_DAYS);

    const claim = await prisma.$transaction(async (tx) => {
      const claimed = await tx.oAuthRefreshToken.updateMany({
        where: { id: record.id, revokedAt: null, expiresAt: { gt: now }, idleExpiresAt: { gt: now }, absoluteExpiresAt: { gt: now } },
        data: { revokedAt: now },
      });
      if (claimed.count !== 1) return false;

      await tx.oAuthAccessToken.create({
        data: {
          tokenHash: hashToken(newAccessToken), clientId: client.id, userId: record.userId,
          businessId: record.businessId, scopes: record.scopes, refreshFamilyId: record.familyId,
          expiresAt: expiry(env.OAUTH_ACCESS_TOKEN_TTL_MINUTES),
        },
      });
      await tx.oAuthRefreshToken.create({
        data: {
          tokenHash: hashToken(newRefreshToken), clientId: client.id, userId: record.userId,
          businessId: record.businessId, scopes: record.scopes, familyId: record.familyId,
          expiresAt: record.absoluteExpiresAt, absoluteExpiresAt: record.absoluteExpiresAt,
          idleExpiresAt: nextIdleExpiry, lastUsedAt: now,
        },
      });
      return true;
    });

    if (!claim) {
      const latest = await prisma.oAuthRefreshToken.findUnique({ where: { id: record.id }, select: { revokedAt: true } });
      // `now` was captured before the conditional update. A competing request
      // can commit its rotation after that timestamp, so compare against a fresh
      // observation time or a legitimate concurrent rotation looks like replay.
      const rotationObservedAt = new Date();
      if (latest?.revokedAt && wasRotatedRecently(latest.revokedAt, rotationObservedAt)) {
        throw AppError.conflict("This refresh token was just rotated by another request. Retry with the updated token.", "REFRESH_TOKEN_ROTATED");
      }
      if (latest?.revokedAt) {
        await prisma.$transaction([
          prisma.oAuthAccessToken.updateMany({ where: { refreshFamilyId: record.familyId, revokedAt: null }, data: { revokedAt: now } }),
          prisma.oAuthRefreshToken.updateMany({ where: { familyId: record.familyId, revokedAt: null }, data: { revokedAt: now } }),
        ]);
      }
      throw AppError.badRequest("Refresh token has already been used", "INVALID_GRANT");
    }

    return {
      token_type: "Bearer",
      access_token: newAccessToken,
      expires_in: env.OAUTH_ACCESS_TOKEN_TTL_MINUTES * 60,
      refresh_token: newRefreshToken,
      scope: record.scopes.join(" "),
    };
    });
  },
  async revokeToken(token: string, clientId: string, clientSecret?: string) { const client = await loadClient(clientId); if (client.isConfidential && (!clientSecret || !(await verifyPassword(client.clientSecretHash, clientSecret)))) throw AppError.unauthorized("Invalid client credentials", "INVALID_CLIENT"); const hash = hashToken(token || ""); const now = new Date(); const refreshRecord = await prisma.oAuthRefreshToken.findUnique({ where: { tokenHash: hash }, select: { clientId: true, familyId: true } }); if (refreshRecord?.clientId === client.id) { await prisma.$transaction([prisma.oAuthAccessToken.updateMany({ where: { refreshFamilyId: refreshRecord.familyId, revokedAt: null }, data: { revokedAt: now } }), prisma.oAuthRefreshToken.updateMany({ where: { familyId: refreshRecord.familyId, revokedAt: null }, data: { revokedAt: now } })]); return; } await prisma.oAuthAccessToken.updateMany({ where: { tokenHash: hash, clientId: client.id, revokedAt: null }, data: { revokedAt: now } }); },
  async introspect(token: string): Promise<OAuthIntrospectionResult> { const hash = hashToken(token || ""); const record = await prisma.oAuthAccessToken.findUnique({ where: { tokenHash: hash }, include: { user: { select: { id: true, email: true, username: true, displayName: true, avatarUrl: true, subscriptionTier: true, verificationStatus: true, status: true, isAdmin: true, dateOfBirth: true, timezone: true, parentalApprovalGraceUntil: true } }, client: { select: { clientId: true, isActive: true } }, businessContext: { select: { id: true, businessId: true, displayName: true, status: true, verificationStatus: true, emailVerifiedAt: true } } } }); if (!record || record.revokedAt || record.expiresAt <= new Date() || record.user.status !== "ACTIVE" || !record.client.isActive) return { active: false };
    const nowForGrace = new Date();
    if (record.user.parentalApprovalGraceUntil && record.user.parentalApprovalGraceUntil <= nowForGrace) {
      await prisma.$transaction([
        prisma.user.updateMany({ where: { id: record.user.id, status: "ACTIVE", parentalApprovalGraceUntil: { lte: nowForGrace } }, data: { status: "DEACTIVATED", parentalApprovalGraceUntil: null } }),
        prisma.session.updateMany({ where: { userId: record.user.id, isRevoked: false }, data: { isRevoked: true, revokedAt: nowForGrace } }),
        prisma.oAuthAccessToken.updateMany({ where: { userId: record.user.id, revokedAt: null }, data: { revokedAt: nowForGrace } }),
        prisma.oAuthRefreshToken.updateMany({ where: { userId: record.user.id, revokedAt: null }, data: { revokedAt: nowForGrace } }),
      ]);
      return { active: false };
    } let businessRole: string | undefined; if (record.businessId) { const membership = await prisma.businessMembership.findUnique({ where: { businessId_userId: { businessId: record.businessId, userId: record.userId } }, select: { role: true, status: true } }); const connection = await prisma.businessAppConnection.findUnique({ where: { businessId_clientId: { businessId: record.businessId, clientId: record.clientId } }, select: { status: true } }); if (!record.businessContext || record.businessContext.status !== "ACTIVE" || record.businessContext.verificationStatus !== "VERIFIED" || (record.scopes.includes("business:apps:manage") && !record.businessContext.emailVerifiedAt) || !membership || membership.status !== "ACTIVE" || !connection || connection.status !== "ACTIVE") return { active: false }; const ownerAdmin = membership.role === "OWNER" || membership.role === "ADMINISTRATOR"; if ((record.scopes.includes("business:manage") || record.scopes.includes("business:members:manage")) && !ownerAdmin) return { active: false }; if (record.scopes.includes("business:apps:manage") && !ownerAdmin && membership.role !== "DEVELOPER") return { active: false }; businessRole = membership.role; } if (record.refreshFamilyId) {
      const now = new Date();
      const refreshTokens = await prisma.oAuthRefreshToken.findMany({ where: { familyId: record.refreshFamilyId, revokedAt: null, expiresAt: { gt: now }, idleExpiresAt: { gt: now }, absoluteExpiresAt: { gt: now } }, select: { id: true, absoluteExpiresAt: true } });
      if (!refreshTokens.length) return { active: false };
      const idleExpiresAt = calculateIdleExpiry(now, refreshTokens[0].absoluteExpiresAt, env.SESSION_IDLE_TIMEOUT_DAYS);
      await prisma.oAuthRefreshToken.updateMany({ where: { familyId: record.refreshFamilyId, revokedAt: null, expiresAt: { gt: now }, idleExpiresAt: { gt: now }, absoluteExpiresAt: { gt: now } }, data: { lastUsedAt: now, idleExpiresAt } });
    }
    return { active: true, client_id: record.client.clientId, user: record.user, scopes: record.scopes, ...(record.businessContext ? { business_id: record.businessContext.businessId, business_record_id: record.businessContext.id, business_name: record.businessContext.displayName, business_role: businessRole } : {}), exp: Math.floor(record.expiresAt.getTime() / 1000) }; },
};