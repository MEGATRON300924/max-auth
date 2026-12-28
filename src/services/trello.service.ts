import crypto from "node:crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../database/prisma";
import { linkConnectedAccount } from "./connectedAccountLink.service";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import { assertOAuthBrowserBinding } from "../security/oauthBrowserBinding";
import { integrationEntitlementService } from "./integrationEntitlement.service";

const AUTHORIZE_URL = "https://auth.atlassian.com/authorize";
const TOKEN_URL = "https://auth.atlassian.com/oauth/token";
const TRELLO_API_URL = "https://api.trello.com/1";
const STATE_TTL_MS = 10 * 60 * 1000;
const SCOPES = ["read:member:trello", "read:board:trello", "write:board:trello", "offline_access"];
const refreshFlights = new Map<string, Promise<string>>();

type TrelloOAuthToken = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
type TrelloMember = { id?: string; username?: string; fullName?: string };
class TrelloOAuthError extends Error {
  constructor(public status: number, public providerError: string) { super("Trello OAuth request failed"); this.name = "TrelloOAuthError"; }
}

function ensureConfigured() {
  if (!env.TRELLO_CLIENT_ID || !env.TRELLO_CLIENT_SECRET || !env.TRELLO_REDIRECT_URI || !env.TRELLO_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("Trello is not configured yet. Add the Trello OAuth client ID, client secret, callback URL and token encryption key to MAX Auth.", 503, "SERVICE_UNAVAILABLE");
  }
}
function encryptionKey() {
  if (!env.TRELLO_TOKEN_ENCRYPTION_KEY || Buffer.byteLength(env.TRELLO_TOKEN_ENCRYPTION_KEY, "utf8") < 32) throw new AppError("Trello token encryption must be configured with at least 32 bytes of unique secret material.", 503, "SERVICE_UNAVAILABLE");
  return crypto.createHash("sha256").update(env.TRELLO_TOKEN_ENCRYPTION_KEY).digest();
}
function encrypt(value: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decrypt(value: string) {
  const [iv, tag, encrypted] = value.split(".");
  if (!iv || !tag || !encrypted) throw new AppError("Invalid encrypted Trello credential.", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}
function hashState(value: string) { return crypto.createHash("sha256").update(value).digest("hex"); }
function randomBase64Url(bytes = 32) { return crypto.randomBytes(bytes).toString("base64url"); }
function pkceChallenge(verifier: string) { return crypto.createHash("sha256").update(verifier).digest("base64url"); }

async function tokenRequest(body: Record<string, string>): Promise<TrelloOAuthToken> {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12_000)
  });
  const payload = await response.json().catch(() => ({})) as TrelloOAuthToken & { error?: string };
  if (!response.ok || !payload.access_token) throw new TrelloOAuthError(response.status, String(payload.error || "token_exchange_failed"));
  return payload;
}

async function memberForToken(accessToken: string): Promise<TrelloMember> {
  const url = new URL(TRELLO_API_URL + "/members/me");
  url.searchParams.set("fields", "id,fullName,username");
  const response = await fetch(url, {
    headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" },
    signal: AbortSignal.timeout(12_000)
  });
  const payload = await response.json().catch(() => ({})) as TrelloMember;
  if (!response.ok) throw new AppError("Trello could not verify the authorised account.", response.status === 429 ? 429 : response.status >= 500 ? 502 : 400, "TRELLO_IDENTITY_LOOKUP_FAILED");
  return payload;
}

async function markReauthRequired(accountId: string, reason: string) {
  await prisma.connectedAccount.updateMany({
    where: { id: accountId, provider: ConnectedProvider.TRELLO },
    data: { status: "REAUTH_REQUIRED", statusReason: reason, statusUpdatedAt: new Date() }
  });
}

async function refreshAccessToken(userId: string, accountId: string): Promise<string> {
  const existingFlight = refreshFlights.get(accountId);
  if (existingFlight) return existingFlight;
  const flight = (async () => {
    const account = await prisma.connectedAccount.findFirst({
      where: { id: accountId, userId, provider: ConnectedProvider.TRELLO, status: "CONNECTED" }
    });
    if (!account?.refreshTokenEnc) {
      await markReauthRequired(accountId, "refresh_token_missing");
      throw AppError.unauthorized("Your Trello connection needs to be reconnected.", "TRELLO_REAUTH_REQUIRED");
    }
    const oldRefreshTokenEnc = account.refreshTokenEnc;
    let tokens: TrelloOAuthToken;
    try {
      tokens = await tokenRequest({
        grant_type: "refresh_token",
        client_id: env.TRELLO_CLIENT_ID,
        client_secret: env.TRELLO_CLIENT_SECRET,
        refresh_token: decrypt(oldRefreshTokenEnc)
      });
    } catch (error) {
      const latest = await prisma.connectedAccount.findUnique({ where: { id: accountId } });
      if (latest?.refreshTokenEnc && latest.refreshTokenEnc !== oldRefreshTokenEnc && latest.accessTokenEnc && latest.tokenExpiresAt && latest.tokenExpiresAt.getTime() > Date.now() + 30_000) return decrypt(latest.accessTokenEnc);
      if (error instanceof TrelloOAuthError && error.providerError === "invalid_grant") {
        await markReauthRequired(accountId, "refresh_token_rejected");
        throw AppError.unauthorized("Your Trello authorization has expired. Reconnect Trello to continue.", "TRELLO_REAUTH_REQUIRED");
      }
      throw new AppError("Trello token refresh is temporarily unavailable.", error instanceof TrelloOAuthError && error.status >= 500 ? 502 : 503, "TRELLO_REFRESH_FAILED");
    }
    if (!tokens.refresh_token) {
      await markReauthRequired(accountId, "refresh_token_missing_from_response");
      throw AppError.unauthorized("Trello did not issue a replacement refresh token. Reconnect Trello.", "TRELLO_REAUTH_REQUIRED");
    }
    const expiresAt = new Date(Date.now() + Math.max(60, tokens.expires_in || 3600) * 1000);
    const updated = await prisma.connectedAccount.updateMany({
      where: { id: accountId, userId, provider: ConnectedProvider.TRELLO, refreshTokenEnc: oldRefreshTokenEnc },
      data: {
        accessTokenEnc: encrypt(tokens.access_token), refreshTokenEnc: encrypt(tokens.refresh_token),
        tokenExpiresAt: expiresAt, scope: tokens.scope || account.scope,
        status: "CONNECTED", statusReason: null, statusUpdatedAt: null
      }
    });
    if (updated.count === 1) return tokens.access_token;
    const latest = await prisma.connectedAccount.findUnique({ where: { id: accountId } });
    if (latest?.accessTokenEnc && latest.tokenExpiresAt && latest.tokenExpiresAt.getTime() > Date.now() + 30_000) return decrypt(latest.accessTokenEnc);
    throw new AppError("Trello token refresh raced with another request. Retry shortly.", 503, "TRELLO_REFRESH_RACE");
  })().finally(() => refreshFlights.delete(accountId));
  refreshFlights.set(accountId, flight);
  return flight;
}

export const trelloService = {
  async createAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureConfigured();
    const state = randomBase64Url();
    const verifier = randomBase64Url(32);
    const authorizationUrl = new URL(AUTHORIZE_URL);
    authorizationUrl.search = new URLSearchParams({
      client_id: env.TRELLO_CLIENT_ID,
      scope: SCOPES.join(" "),
      redirect_uri: env.TRELLO_REDIRECT_URI,
      response_type: "code",
      prompt: "consent",
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: "S256",
      state
    }).toString();
    await prisma.oAuthIntegrationState.create({
      data: {
        provider: ConnectedProvider.TRELLO, stateHash: hashState(state), userId, browserBindingHash,
        verifierEnc: encrypt(verifier), expiresAt: new Date(Date.now() + STATE_TTL_MS), requestedScopes: SCOPES
      }
    });
    return { authorizationUrl: authorizationUrl.toString(), state };
  },

  async handleCallback(input: { code?: string; state?: string; error?: string }, cookieHeader?: string) {
    ensureConfigured();
    const state = input.state;
    if (!state || !/^[A-Za-z0-9_-]{32,128}$/.test(state)) throw AppError.badRequest("Trello authorization state is invalid.", "TRELLO_STATE_INVALID");
    const stateRecord = await prisma.oAuthIntegrationState.findUnique({ where: { stateHash: hashState(state) } });
    if (!stateRecord || stateRecord.provider !== ConnectedProvider.TRELLO || stateRecord.usedAt || stateRecord.expiresAt.getTime() <= Date.now()) {
      throw AppError.badRequest("Trello authorization has expired. Start the connection again.", "TRELLO_STATE_INVALID");
    }
    assertOAuthBrowserBinding(state, stateRecord.browserBindingHash, cookieHeader);
    if (input.error) {
      await prisma.oAuthIntegrationState.updateMany({ where: { id: stateRecord.id, usedAt: null }, data: { usedAt: new Date() } });
      throw AppError.badRequest("Trello authorization was declined or could not be completed.", "TRELLO_AUTHORIZATION_DECLINED");
    }
    if (!input.code || input.code.length > 2048) throw AppError.badRequest("Trello did not return an authorization code.", "TRELLO_CODE_MISSING");
    const claimed = await prisma.oAuthIntegrationState.updateMany({
      where: { id: stateRecord.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() }
    });
    if (claimed.count !== 1) throw AppError.badRequest("Trello authorization has already been used.", "TRELLO_STATE_REPLAYED");
    await integrationEntitlementService.authorize(stateRecord.userId, "trello", "READ");
    let tokens: TrelloOAuthToken;
    try {
      tokens = await tokenRequest({
        grant_type: "authorization_code", client_id: env.TRELLO_CLIENT_ID, client_secret: env.TRELLO_CLIENT_SECRET,
        redirect_uri: env.TRELLO_REDIRECT_URI, code: input.code, code_verifier: decrypt(stateRecord.verifierEnc)
      });
    } catch {
      throw AppError.badRequest("Trello rejected the authorization code. Start the connection again.", "TRELLO_CODE_EXCHANGE_FAILED");
    }
    if (!tokens.refresh_token) throw AppError.badRequest("Trello did not return a refresh token. Check that offline_access is enabled.", "TRELLO_REFRESH_TOKEN_MISSING");
    const member = await memberForToken(tokens.access_token);
    if (!member.id) throw AppError.badRequest("Trello did not return the authorised member identity.", "TRELLO_IDENTITY_LOOKUP_FAILED");
    const providerAccountId = String(member.id);
    const existing = await prisma.connectedAccount.findUnique({ where: { provider_providerAccountId: { provider: ConnectedProvider.TRELLO, providerAccountId } } });
    if (existing && existing.userId !== stateRecord.userId) throw AppError.conflict("This Trello account is already connected to another MAX Account.", "PROVIDER_ACCOUNT_ALREADY_LINKED");
    const expiresAt = new Date(Date.now() + Math.max(60, tokens.expires_in || 3600) * 1000);
    await linkConnectedAccount({
      userId: stateRecord.userId, provider: ConnectedProvider.TRELLO, providerAccountId,
      createData: {
        userId: stateRecord.userId, provider: ConnectedProvider.TRELLO, providerAccountId,
        accessTokenEnc: encrypt(tokens.access_token), refreshTokenEnc: encrypt(tokens.refresh_token),
        scope: tokens.scope || SCOPES.join(" "), tokenExpiresAt: expiresAt
      },
      updateData: {
        accessTokenEnc: encrypt(tokens.access_token), refreshTokenEnc: encrypt(tokens.refresh_token),
        scope: tokens.scope || SCOPES.join(" "), tokenExpiresAt: expiresAt,
        status: "CONNECTED", statusReason: null, statusUpdatedAt: null
      }
    });
    await auditService.record("CONNECTED_ACCOUNT_LINKED", {
      userId: stateRecord.userId,
      metadata: { provider: "TRELLO", trelloMemberId: providerAccountId, username: String(member.username || ""), name: String(member.fullName || "") }
    });
    return { status: "connected" as const, member: { id: providerAccountId, username: String(member.username || ""), name: String(member.fullName || "") } };
  },

  async accessTokenFor(userId: string) {
    ensureConfigured();
    const account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.TRELLO }, orderBy: { linkedAt: "desc" } });
    if (!account?.accessTokenEnc) throw AppError.notFound("Connect Trello before using this feature.", "TRELLO_NOT_CONNECTED");
    if (account.status !== "CONNECTED") throw AppError.unauthorized("Your Trello connection needs attention. Reconnect Trello to continue.", "TRELLO_REAUTH_REQUIRED");
    if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now() + 60_000) return refreshAccessToken(userId, account.id);
    return decrypt(account.accessTokenEnc);
  },

  async apiRequest(userId: string, path: string, method = "GET", body?: Record<string, unknown>) {
    const accessToken = await this.accessTokenFor(userId);
    const url = new URL(TRELLO_API_URL + path);
    if (body) for (const [key, value] of Object.entries(body)) if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    const response = await fetch(url, {
      method, headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" }, signal: AbortSignal.timeout(15_000)
    });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) {
      const account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.TRELLO } });
      if (account) await markReauthRequired(account.id, "trello_access_token_rejected");
      throw AppError.unauthorized("Trello rejected the saved access token. Reconnect Trello to continue.", "TRELLO_REAUTH_REQUIRED");
    }
    if (!response.ok) throw new AppError("Trello could not complete that request.", response.status === 429 ? 429 : response.status >= 500 ? 502 : response.status, "TRELLO_REQUEST_FAILED");
    return payload;
  }
};
