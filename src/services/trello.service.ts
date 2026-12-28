import crypto from "node:crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../database/prisma";
import { linkConnectedAccount } from "./connectedAccountLink.service";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import { assertOAuthBrowserBinding } from "../security/oauthBrowserBinding";
import { integrationEntitlementService } from "./integrationEntitlement.service";

const AUTHORIZE_URL = "https://trello.com/1/authorize";
const STATE_TTL_MS = 10 * 60 * 1000;

function ensureConfigured() {
  if (!env.TRELLO_API_KEY || !env.TRELLO_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("Trello is not configured yet. Add TRELLO_API_KEY and TRELLO_TOKEN_ENCRYPTION_KEY to MAX Auth.", 503, "SERVICE_UNAVAILABLE");
  }
}
function encryptionKey() {
  if (!env.TRELLO_TOKEN_ENCRYPTION_KEY) throw new AppError("Trello token encryption is not configured.", 503, "SERVICE_UNAVAILABLE");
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
  if (!iv || !tag || !encrypted) throw new AppError("Invalid encrypted Trello token.", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}
function hashState(value: string) { return crypto.createHash("sha256").update(value).digest("hex"); }
function randomState() { return crypto.randomBytes(32).toString("base64url"); }

async function trelloRequest(path: string, token: string): Promise<{ id?: string; username?: string; fullName?: string }> {
  const url = new URL("https://api.trello.com/1" + path);
  url.searchParams.set("key", env.TRELLO_API_KEY);
  url.searchParams.set("token", token);
  const response = await fetch(url, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
  const payload = await response.json().catch(() => ({})) as { id?: string; username?: string; fullName?: string };
  if (!response.ok) throw new AppError("Trello could not verify the authorised account.", response.status === 429 ? 429 : response.status >= 500 ? 502 : 400, "TRELLO_IDENTITY_LOOKUP_FAILED");
  return payload;
}

export const trelloService = {
  async createAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureConfigured();
    const state = randomState();
    await prisma.oAuthIntegrationState.create({
      data: {
        provider: ConnectedProvider.TRELLO, stateHash: hashState(state), userId, browserBindingHash,
        verifierEnc: encrypt(state), expiresAt: new Date(Date.now() + STATE_TTL_MS),
        requestedScopes: ["read", "write"]
      }
    });
    const returnUrl = new URL("/connected-apps/trello/callback", env.FRONTEND_URL);
    returnUrl.searchParams.set("state", state);
    const params = new URLSearchParams({
      key: env.TRELLO_API_KEY, name: "MAX AI", scope: "read,write",
      expiration: "30days", response_type: "token", callback_method: "fragment",
      return_url: returnUrl.toString()
    });
    return AUTHORIZE_URL + "?" + params.toString();
  },

  async completeAuthorization(input: { state: string; token: string }, cookieHeader?: string) {
    ensureConfigured();
    if (!/^[A-Za-z0-9_-]{20,512}$/.test(input.token)) throw AppError.badRequest("Trello returned an invalid authorization token.", "TRELLO_TOKEN_INVALID");
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(input.state)) throw AppError.badRequest("Trello authorization state is invalid.", "TRELLO_STATE_INVALID");
    const stateRecord = await prisma.oAuthIntegrationState.findUnique({ where: { stateHash: hashState(input.state) } });
    if (!stateRecord || stateRecord.provider !== ConnectedProvider.TRELLO || stateRecord.usedAt || stateRecord.expiresAt.getTime() <= Date.now()) {
      throw AppError.badRequest("Trello authorization has expired. Start the connection again.", "TRELLO_STATE_INVALID");
    }
    assertOAuthBrowserBinding(input.state, stateRecord.browserBindingHash, cookieHeader);
    const claimed = await prisma.oAuthIntegrationState.updateMany({
      where: { id: stateRecord.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() }
    });
    if (claimed.count !== 1) throw AppError.badRequest("Trello authorization has already been used.", "TRELLO_STATE_REPLAYED");
    await integrationEntitlementService.authorize(stateRecord.userId, "trello", "READ");
    const member = await trelloRequest("/members/me?fields=id,fullName,username", input.token);
    if (!member?.id) throw AppError.badRequest("Trello did not return the authorised member identity.", "TRELLO_IDENTITY_LOOKUP_FAILED");
    const providerAccountId = String(member.id);
    const existing = await prisma.connectedAccount.findUnique({
      where: { provider_providerAccountId: { provider: ConnectedProvider.TRELLO, providerAccountId } }
    });
    if (existing && existing.userId !== stateRecord.userId) {
      throw AppError.conflict("This Trello account is already connected to another MAX Account.", "PROVIDER_ACCOUNT_ALREADY_LINKED");
    }
    await linkConnectedAccount({
      userId: stateRecord.userId, provider: ConnectedProvider.TRELLO, providerAccountId,
      createData: {
        userId: stateRecord.userId, provider: ConnectedProvider.TRELLO, providerAccountId,
        accessTokenEnc: encrypt(input.token), refreshTokenEnc: null,
        scope: "read,write", tokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
      },
      updateData: {
        accessTokenEnc: encrypt(input.token), refreshTokenEnc: null,
        scope: "read,write", tokenExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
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
    const account = await prisma.connectedAccount.findFirst({
      where: { userId, provider: ConnectedProvider.TRELLO, status: "CONNECTED" },
      orderBy: { linkedAt: "desc" }
    });
    if (!account?.accessTokenEnc) throw AppError.notFound("Connect Trello before using this feature.", "TRELLO_NOT_CONNECTED");
    if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now()) {
      await prisma.connectedAccount.update({ where: { id: account.id }, data: { status: "REAUTH_REQUIRED", statusReason: "token_expired", statusUpdatedAt: new Date() } });
      throw AppError.unauthorized("Your Trello connection has expired. Reconnect Trello to continue.", "TRELLO_REAUTH_REQUIRED");
    }
    return decrypt(account.accessTokenEnc);
  },

  async revokeAccount(userId: string, accountId: string) {
    ensureConfigured();
    const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId, provider: ConnectedProvider.TRELLO } });
    if (!account?.accessTokenEnc) return;
    const token = decrypt(account.accessTokenEnc);
    const url = new URL("https://api.trello.com/1/tokens/" + encodeURIComponent(token));
    url.searchParams.set("key", env.TRELLO_API_KEY);
    const response = await fetch(url, { method: "DELETE", headers: { Accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok && response.status !== 404 && response.status !== 401) {
      throw new AppError("MAX could not revoke the Trello token. Retry the unlink operation.", response.status >= 500 ? 502 : 400, "TRELLO_REVOKE_FAILED");
    }
  },

  async apiRequest(userId: string, path: string, method = "GET", body?: Record<string, unknown>) {
    const token = await this.accessTokenFor(userId);
    const url = new URL("https://api.trello.com/1" + path);
    url.searchParams.set("key", env.TRELLO_API_KEY);
    url.searchParams.set("token", token);
    if (body) for (const [key, value] of Object.entries(body)) if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    const response = await fetch(url, { method, headers: { Accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401 || response.status === 403) {
      const account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.TRELLO } });
      if (account) await prisma.connectedAccount.update({ where: { id: account.id }, data: { status: "REAUTH_REQUIRED", statusReason: "trello_token_rejected", statusUpdatedAt: new Date() } });
      throw AppError.unauthorized("Trello rejected the saved token. Reconnect Trello to continue.", "TRELLO_REAUTH_REQUIRED");
    }
    if (!response.ok) throw new AppError("Trello could not complete that request.", response.status === 429 ? 429 : response.status >= 500 ? 502 : 400, "TRELLO_REQUEST_FAILED");
    return payload;
  }
};
