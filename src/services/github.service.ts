import crypto from "crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../database/prisma";
import { linkConnectedAccount } from "./connectedAccountLink.service";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import { assertOAuthBrowserBinding } from "../security/oauthBrowserBinding";
import { isInvalidOAuthRefreshGrant } from "../utils/oauthRefreshError";
import { singleFlight } from "../utils/singleFlight";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_API_URL = "https://api.github.com";
const STATE_TTL_MS = 10 * 60 * 1000;

function ensureConfigured() {
  if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET || !env.GITHUB_REDIRECT_URI || !env.GITHUB_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("GitHub integration is not configured yet", 503, "SERVICE_UNAVAILABLE");
  }
}
function key(): Buffer {
  if (!env.GITHUB_TOKEN_ENCRYPTION_KEY) throw new AppError("GitHub integration encryption is not configured", 503, "SERVICE_UNAVAILABLE");
  return crypto.createHash("sha256").update(env.GITHUB_TOKEN_ENCRYPTION_KEY).digest();
}
function encrypt(value: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decrypt(value: string) {
  const [iv, tag, encrypted] = value.split(".");
  if (!iv || !tag || !encrypted) throw new AppError("Invalid encrypted GitHub credential", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}
function stateHash(value: string) { return crypto.createHash("sha256").update(value).digest("hex"); }
function randomState() { return crypto.randomBytes(32).toString("base64url"); }

async function githubRequest(url: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(10_000),
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.headers || {}),
    },
  });
  const body: any = await response.json().catch(() => ({}));
  const providerError = typeof body?.error === "string" ? body.error : body?.error?.message;
  // GitHub's OAuth token endpoint can return OAuth errors in a JSON body even
  // when the HTTP response itself is successful. Treat those as provider
  // failures so refresh-token revocation is detected and persisted correctly.
  if (!response.ok || (url === GITHUB_TOKEN_URL && providerError)) {
    throw AppError.badRequest(body?.error_description || providerError || body?.message || "GitHub request failed", "GITHUB_REQUEST_FAILED", { status: response.status, error: providerError, providerError });
  }
  return body;
}

export const githubService = {
  async createAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureConfigured();
    const state = randomState();
    await prisma.oAuthIntegrationState.create({
      data: {
        provider: ConnectedProvider.GITHUB,
        stateHash: stateHash(state),
        userId, browserBindingHash,
        verifierEnc: encrypt(state),
        expiresAt: new Date(Date.now() + STATE_TTL_MS),
      },
    });
    const params = new URLSearchParams({
      client_id: env.GITHUB_CLIENT_ID,
      redirect_uri: env.GITHUB_REDIRECT_URI,
      state,
    });
    return GITHUB_AUTHORIZE_URL + "?" + params.toString();
  },

  async handleCallback(query: { code?: string; state?: string; error?: string }, ctx: { ipAddress?: string; userAgent?: string }, cookieHeader?: string) {
    ensureConfigured();
    if (query.error) {
      if (query.state) await prisma.oAuthIntegrationState.deleteMany({ where: { provider: ConnectedProvider.GITHUB, stateHash: stateHash(query.state) } });
      throw AppError.badRequest("GitHub authorization was cancelled", "GITHUB_ACCESS_DENIED");
    }
    if (!query.code || !query.state) throw AppError.badRequest("GitHub authorization response was incomplete", "GITHUB_CALLBACK_INVALID");

    const oauthState = await prisma.oAuthIntegrationState.findUnique({ where: { stateHash: stateHash(query.state) } });
    if (!oauthState || oauthState.provider !== ConnectedProvider.GITHUB || oauthState.usedAt || oauthState.expiresAt.getTime() <= Date.now()) {
      throw AppError.badRequest("Invalid or expired GitHub authorization state", "GITHUB_STATE_INVALID");
    }
    assertOAuthBrowserBinding(query.state, oauthState.browserBindingHash, cookieHeader);
    const claimed = await prisma.oAuthIntegrationState.updateMany({
      where: { id: oauthState.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) throw AppError.badRequest("GitHub authorization state has already been used", "GITHUB_STATE_REPLAYED");

    const tokenResponse = await githubRequest(GITHUB_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code: query.code,
        redirect_uri: env.GITHUB_REDIRECT_URI,
      }),
    });
    if (!tokenResponse?.access_token) throw AppError.badRequest("GitHub did not return an access token", "GITHUB_TOKEN_INVALID");

    const profile = await githubRequest(GITHUB_API_URL + "/user", {
      headers: { Authorization: "Bearer " + tokenResponse.access_token },
    });
    if (!profile?.id) throw AppError.badRequest("GitHub did not return a stable account identifier", "GITHUB_PROFILE_INVALID");

    const existing = await prisma.connectedAccount.findUnique({
      where: { provider_providerAccountId: { provider: ConnectedProvider.GITHUB, providerAccountId: String(profile.id) } },
    });
    if (existing && existing.userId !== oauthState.userId) throw AppError.conflict("This GitHub account is already connected to another MAX Account");

    // Preserve a previously stored refresh token if GitHub does not rotate it
    // during a fresh authorization. Never overwrite a valid refresh token with
    // null merely because the provider omitted refresh_token in this response.
    const refreshTokenEnc = tokenResponse.refresh_token
      ? encrypt(tokenResponse.refresh_token)
      : existing?.refreshTokenEnc ?? null;
    const tokenExpiresAt = tokenResponse.expires_in
      ? new Date(Date.now() + Number(tokenResponse.expires_in) * 1000)
      : null;
    if (tokenExpiresAt && !refreshTokenEnc) {
      throw AppError.badRequest(
        "GitHub returned an expiring access token without a refresh token. Check the GitHub App's user-token expiration configuration and reconnect after correcting it.",
        "GITHUB_REFRESH_TOKEN_MISSING",
      );
    }

    await linkConnectedAccount({
      userId: oauthState.userId,
      provider: ConnectedProvider.GITHUB,
      providerAccountId: String(profile.id),
      createData: {
        userId: oauthState.userId,
        provider: ConnectedProvider.GITHUB,
        providerAccountId: String(profile.id),
        accessTokenEnc: encrypt(tokenResponse.access_token),
        refreshTokenEnc,
        scope: tokenResponse.scope || null,
        tokenExpiresAt,
      },
      updateData: {
        accessTokenEnc: encrypt(tokenResponse.access_token),
        refreshTokenEnc,
        scope: tokenResponse.scope || null,
        tokenExpiresAt,
      },
    });

    await auditService.record("CONNECTED_ACCOUNT_LINKED", {
      userId: oauthState.userId,
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
      metadata: { provider: "GITHUB", githubAccountId: String(profile.id) },
    });
    return { status: "connected" as const };
  },

  async accessToken(userId: string) {
    ensureConfigured();
    let account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.GITHUB } });
    if (!account?.accessTokenEnc) throw AppError.notFound("GitHub is not connected");
    if (account.status === "REAUTH_REQUIRED") {
      throw AppError.unauthorized("Your GitHub connection needs to be authorised again.", "GITHUB_REAUTH_REQUIRED");
    }
    if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now() + 60_000) {
      await this.refresh(userId);
      account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.GITHUB } });
    }
    if (!account?.accessTokenEnc) throw AppError.notFound("GitHub is not connected");
    return decrypt(account.accessTokenEnc);
  },

  async refresh(userId: string, force = false, expectedAccessToken?: string) {
    ensureConfigured();
    return singleFlight("GITHUB:" + userId, async () => {
      const account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.GITHUB } });
      if (!account?.accessTokenEnc) throw AppError.notFound("GitHub is not connected");
      if (expectedAccessToken && decrypt(account.accessTokenEnc) !== expectedAccessToken) return { status: "already_rotated" as const };
      if (!force && account.tokenExpiresAt && account.tokenExpiresAt.getTime() > Date.now() + 60_000) {
        return { status: "already_fresh" as const };
      }
      if (!account.refreshTokenEnc) {
        await prisma.connectedAccount.update({ where: { id: account.id }, data: { status: "REAUTH_REQUIRED", statusReason: "refresh_token_missing", statusUpdatedAt: new Date() } });
        throw AppError.unauthorized("Your GitHub connection expired. Please connect GitHub again.", "GITHUB_REAUTH_REQUIRED");
      }

      try {
        const refreshed = await githubRequest(GITHUB_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({
            client_id: env.GITHUB_CLIENT_ID,
            client_secret: env.GITHUB_CLIENT_SECRET,
            grant_type: "refresh_token",
            refresh_token: decrypt(account.refreshTokenEnc),
          }),
        });
        if (!refreshed?.access_token) throw AppError.badRequest("GitHub did not return a refreshed access token", "GITHUB_REFRESH_INVALID");
        await prisma.connectedAccount.update({
          where: { id: account.id },
          data: {
            accessTokenEnc: encrypt(refreshed.access_token),
            refreshTokenEnc: refreshed.refresh_token ? encrypt(refreshed.refresh_token) : account.refreshTokenEnc,
            scope: refreshed.scope ?? account.scope,
            tokenExpiresAt: refreshed.expires_in ? new Date(Date.now() + Number(refreshed.expires_in) * 1000) : account.tokenExpiresAt,
            status: "CONNECTED",
            statusReason: null,
            statusUpdatedAt: null,
          },
        });
        return { status: "refreshed" as const };
      } catch (error) {
        if (isInvalidOAuthRefreshGrant(error)) {
          await prisma.connectedAccount.update({ where: { id: account.id }, data: { status: "REAUTH_REQUIRED", statusReason: "refresh_token_invalid", statusUpdatedAt: new Date() } });
          throw AppError.unauthorized("Your GitHub connection expired. Please connect GitHub again.", "GITHUB_REAUTH_REQUIRED");
        }
        throw error;
      }
    });
  },

  async apiRequest(userId: string, path: string) {
    let token = await this.accessToken(userId);
    try {
      return await githubRequest(GITHUB_API_URL + path, { headers: { Authorization: "Bearer " + token } });
    } catch (error) {
      if (!(error instanceof AppError) || (error.details as { status?: number } | undefined)?.status !== 401) throw error;
      await this.refresh(userId, true, token);
      token = await this.accessToken(userId);
      return githubRequest(GITHUB_API_URL + path, { headers: { Authorization: "Bearer " + token } });
    }
  },

  async me(userId: string) {
    return this.apiRequest(userId, "/user");
  },

  async repos(userId: string) {
    return this.apiRequest(userId, "/user/repos?sort=updated&per_page=100");
  },
};
