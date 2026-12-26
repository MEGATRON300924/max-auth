import crypto from "crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../database/prisma";
import { linkConnectedAccount } from "./connectedAccountLink.service";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import { assertOAuthBrowserBinding } from "../security/oauthBrowserBinding";

const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";
const SLACK_TOKEN_URL = "https://slack.com/api/oauth.v2.access";
const SLACK_SCOPES = [
  "channels:read", "channels:history", "groups:read", "groups:history",
  "im:read", "im:history", "mpim:read", "mpim:history",
  "users:read", "users:read.email", "chat:write", "files:write",
];
const STATE_TTL_MS = 10 * 60 * 1000;

function ensureConfigured() {
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET || !env.SLACK_REDIRECT_URI || !env.SLACK_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("Slack integration is not configured yet. Check the Slack OAuth and token encryption environment variables.", 503, "SERVICE_UNAVAILABLE");
  }
}
function encryptionKey(): Buffer {
  if (!env.SLACK_TOKEN_ENCRYPTION_KEY) throw new AppError("Slack token encryption is not configured", 503, "SERVICE_UNAVAILABLE");
  return crypto.createHash("sha256").update(env.SLACK_TOKEN_ENCRYPTION_KEY).digest();
}
function encrypt(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function hashState(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function randomState(): string {
  return crypto.randomBytes(32).toString("base64url");
}
async function slackRequest(url: string, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok || body?.ok === false) {
    // Slack error identifiers are useful for diagnostics; never log response bodies or credentials.
    const providerError = typeof body?.error === "string" && /^[a-z0-9_]{1,80}$/.test(body.error)
      ? body.error : "unknown";
    console.error("[Slack API request failed]", JSON.stringify({
      provider: "SLACK", operation: "oauth.v2.access", httpStatus: response.status, providerError,
    }));
    throw AppError.badRequest("Slack API request failed", "SLACK_REQUEST_FAILED", { status: response.status, providerError });
  }
  return body;
}

export const slackService = {
  async createAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureConfigured();
    const state = randomState();
    await prisma.oAuthIntegrationState.create({
      data: {
        provider: ConnectedProvider.SLACK,
        stateHash: hashState(state),
        userId,
        browserBindingHash,
        verifierEnc: encrypt(state),
        expiresAt: new Date(Date.now() + STATE_TTL_MS),
        requestedScopes: SLACK_SCOPES,
      },
    });
    const params = new URLSearchParams({
      client_id: env.SLACK_CLIENT_ID,
      redirect_uri: env.SLACK_REDIRECT_URI,
      scope: SLACK_SCOPES.join(","),
      state,
    });
    return SLACK_AUTHORIZE_URL + "?" + params.toString();
  },

  async handleCallback(query: { code?: string; state?: string; error?: string }, cookieHeader?: string) {
    ensureConfigured();
    if (query.error) {
      if (query.state) {
        await prisma.oAuthIntegrationState.deleteMany({
          where: { provider: ConnectedProvider.SLACK, stateHash: hashState(query.state) },
        });
      }
      throw AppError.badRequest("Slack authorization was cancelled", "SLACK_ACCESS_DENIED");
    }
    if (!query.code || !query.state) {
      throw AppError.badRequest("Slack authorization response was incomplete", "SLACK_CALLBACK_INVALID");
    }

    const stateRecord = await prisma.oAuthIntegrationState.findUnique({
      where: { stateHash: hashState(query.state) },
    });
    if (!stateRecord || stateRecord.provider !== ConnectedProvider.SLACK || stateRecord.usedAt || stateRecord.expiresAt.getTime() <= Date.now()) {
      throw AppError.badRequest("Invalid or expired Slack authorization state", "SLACK_STATE_INVALID");
    }
    assertOAuthBrowserBinding(query.state, stateRecord.browserBindingHash, cookieHeader);
    const claimed = await prisma.oAuthIntegrationState.updateMany({
      where: { id: stateRecord.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) {
      throw AppError.badRequest("Slack authorization state has already been used", "SLACK_STATE_REPLAYED");
    }

    const token = await slackRequest(SLACK_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: env.SLACK_CLIENT_ID,
        client_secret: env.SLACK_CLIENT_SECRET,
        code: query.code,
        redirect_uri: env.SLACK_REDIRECT_URI,
      }),
    });
    if (!token?.access_token || !token?.team?.id) {
      throw AppError.badRequest("Slack did not return a valid workspace installation", "SLACK_TOKEN_INVALID");
    }

    const installerId = token?.authed_user?.id || token?.bot_user_id || "workspace";
    const providerAccountId = String(token.team.id) + ":" + String(installerId);
    const existing = await prisma.connectedAccount.findUnique({
      where: { provider_providerAccountId: { provider: ConnectedProvider.SLACK, providerAccountId } },
    });
    if (existing && existing.userId !== stateRecord.userId) {
      throw AppError.conflict("This Slack installation is already connected to another MAX Account", "PROVIDER_ACCOUNT_ALREADY_LINKED");
    }

    const expiresAt = token.expires_in ? new Date(Date.now() + Number(token.expires_in) * 1000) : null;
    await linkConnectedAccount({
      userId: stateRecord.userId,
      provider: ConnectedProvider.SLACK,
      providerAccountId,
      createData: {
        userId: stateRecord.userId,
        provider: ConnectedProvider.SLACK,
        providerAccountId,
        accessTokenEnc: encrypt(token.access_token),
        refreshTokenEnc: token.refresh_token ? encrypt(token.refresh_token) : null,
        scope: token.scope || SLACK_SCOPES.join(","),
        tokenExpiresAt: expiresAt,
      },
      updateData: {
        accessTokenEnc: encrypt(token.access_token),
        refreshTokenEnc: token.refresh_token ? encrypt(token.refresh_token) : existing?.refreshTokenEnc ?? null,
        scope: token.scope || SLACK_SCOPES.join(","),
        tokenExpiresAt: expiresAt,
      },
    });

    await auditService.record("CONNECTED_ACCOUNT_LINKED", {
      userId: stateRecord.userId,
      metadata: {
        provider: "SLACK",
        workspaceId: String(token.team.id),
        workspaceName: String(token.team.name || ""),
        installerId: String(installerId),
      },
    });
    return { status: "connected" as const };
  },
};
