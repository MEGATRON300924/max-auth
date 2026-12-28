import crypto from "node:crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../database/prisma";
import { linkConnectedAccount } from "./connectedAccountLink.service";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import { assertOAuthBrowserBinding } from "../security/oauthBrowserBinding";
import { integrationEntitlementService } from "./integrationEntitlement.service";

const AUTHORIZE_URL = "https://linear.app/oauth/authorize";
const TOKEN_URL = "https://api.linear.app/oauth/token";
const GRAPHQL_URL = "https://api.linear.app/graphql";
const SCOPES = ["read", "issues:create", "comments:create"];
const STATE_TTL_MS = 10 * 60 * 1000;
const REFRESH_EARLY_MS = 2 * 60 * 1000;

function ensureConfigured() {
  if (!env.LINEAR_CLIENT_ID || !env.LINEAR_CLIENT_SECRET || !env.LINEAR_REDIRECT_URI || !env.LINEAR_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("Linear integration is not configured. Add the Linear OAuth credentials and token encryption key.", 503, "SERVICE_UNAVAILABLE");
  }
}
function encryptionKey() {
  if (!env.LINEAR_TOKEN_ENCRYPTION_KEY) throw new AppError("Linear token encryption is not configured.", 503, "SERVICE_UNAVAILABLE");
  return crypto.createHash("sha256").update(env.LINEAR_TOKEN_ENCRYPTION_KEY).digest();
}
function encrypt(value: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decrypt(value: string) {
  const [ivRaw, tagRaw, encryptedRaw] = value.split(".");
  if (!ivRaw || !tagRaw || !encryptedRaw) throw new AppError("Invalid encrypted Linear credential.", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivRaw, "base64url"));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedRaw, "base64url")), decipher.final()]).toString("utf8");
}
function hashState(value: string) { return crypto.createHash("sha256").update(value).digest("hex"); }
function randomState() { return crypto.randomBytes(32).toString("base64url"); }
function basicAuth() { return "Basic " + Buffer.from(env.LINEAR_CLIENT_ID + ":" + env.LINEAR_CLIENT_SECRET).toString("base64"); }

async function exchangeToken(body: URLSearchParams) {
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: basicAuth(), "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body,
    signal: AbortSignal.timeout(12_000),
  });
  const payload: any = await response.json().catch(() => ({}));
  if (!response.ok || !payload.access_token) {
    const providerError = typeof payload.error === "string" ? payload.error.slice(0, 80) : "unknown";
    console.warn("[Linear OAuth token exchange failed]", JSON.stringify({ status: response.status, providerError }));
    throw AppError.badRequest("Linear could not complete authorization. Check the OAuth application and callback URL.", "LINEAR_TOKEN_EXCHANGE_FAILED", { providerStatus: response.status });
  }
  return payload;
}

async function getAccount(userId: string) {
  const account = await prisma.connectedAccount.findFirst({
    where: { userId, provider: ConnectedProvider.LINEAR, status: "CONNECTED" },
    orderBy: { linkedAt: "desc" },
  });
  if (!account?.accessTokenEnc) throw AppError.notFound("Connect Linear before using this feature.", "LINEAR_NOT_CONNECTED");
  return account;
}

async function accessTokenFor(userId: string) {
  ensureConfigured();
  let account = await getAccount(userId);
  if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now() + REFRESH_EARLY_MS) {
    if (!account.refreshTokenEnc) {
      await prisma.connectedAccount.update({ where: { id: account.id }, data: { status: "REAUTH_REQUIRED", statusReason: "refresh_token_missing", statusUpdatedAt: new Date() } });
      throw AppError.unauthorized("Your Linear connection needs to be reconnected.", "LINEAR_REAUTH_REQUIRED");
    }
    const oldRefreshTokenEnc = account.refreshTokenEnc;
    let token: any;
    try {
      token = await exchangeToken(new URLSearchParams({ grant_type: "refresh_token", refresh_token: decrypt(oldRefreshTokenEnc) }));
    } catch (error) {
      // A concurrent request may already have rotated this refresh token. Reuse
      // the persisted replacement instead of failing a request unnecessarily.
      const latest = await prisma.connectedAccount.findUnique({ where: { id: account.id } });
      if (latest?.status === "CONNECTED" && latest.accessTokenEnc && latest.refreshTokenEnc !== oldRefreshTokenEnc &&
          (!latest.tokenExpiresAt || latest.tokenExpiresAt.getTime() > Date.now() + 30_000)) {
        return decrypt(latest.accessTokenEnc);
      }
      throw error;
    }
    const nextExpiry = new Date(Date.now() + Math.max(60, Number(token.expires_in) || 86400) * 1000);
    const updated = await prisma.connectedAccount.updateMany({
      where: { id: account.id, refreshTokenEnc: oldRefreshTokenEnc },
      data: {
        accessTokenEnc: encrypt(token.access_token),
        refreshTokenEnc: token.refresh_token ? encrypt(token.refresh_token) : oldRefreshTokenEnc,
        tokenExpiresAt: nextExpiry,
        scope: Array.isArray(token.scope) ? token.scope.join(",") : (token.scope || account.scope),
        status: "CONNECTED", statusReason: null, statusUpdatedAt: null,
      },
    });
    account = await prisma.connectedAccount.findUnique({ where: { id: account.id } }) || account;
    // Another request may have rotated the refresh token first; use the latest persisted pair.
    if (updated.count === 0 && account.status !== "CONNECTED") throw AppError.unauthorized("Your Linear connection needs to be reconnected.", "LINEAR_REAUTH_REQUIRED");
  }
  return decrypt(account.accessTokenEnc!);
}

async function linearRequest(userId: string, query: string, variables: Record<string, unknown> = {}) {
  const token = await accessTokenFor(userId);
  const response = await fetch(GRAPHQL_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(15_000),
  });
  const payload: any = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const account = await getAccount(userId);
    await prisma.connectedAccount.update({ where: { id: account.id }, data: { status: "REAUTH_REQUIRED", statusReason: "linear_token_rejected", statusUpdatedAt: new Date() } });
    throw AppError.unauthorized("Your Linear connection needs to be reconnected.", "LINEAR_REAUTH_REQUIRED");
  }
  if (!response.ok || payload.errors?.length) {
    const message = Array.isArray(payload.errors) ? String(payload.errors[0]?.message || "") : "";
    console.warn("[Linear GraphQL request failed]", JSON.stringify({ status: response.status, providerMessage: message.slice(0, 100) }));
    throw new AppError("Linear could not complete that request.", response.status === 429 ? 429 : response.status >= 500 ? 502 : 400, "LINEAR_REQUEST_FAILED");
  }
  return payload.data;
}

export const linearService = {
  async createAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureConfigured();
    const state = randomState();
    await prisma.oAuthIntegrationState.create({
      data: {
        provider: ConnectedProvider.LINEAR, stateHash: hashState(state), userId, browserBindingHash,
        verifierEnc: encrypt(state), expiresAt: new Date(Date.now() + STATE_TTL_MS), requestedScopes: SCOPES,
      },
    });
    const params = new URLSearchParams({
      client_id: env.LINEAR_CLIENT_ID, redirect_uri: env.LINEAR_REDIRECT_URI,
      response_type: "code", scope: SCOPES.join(","), state, actor: "user",
    });
    return AUTHORIZE_URL + "?" + params.toString();
  },

  async handleCallback(input: { code?: string; state?: string; error?: string }, cookieHeader?: string) {
    ensureConfigured();
    if (input.error) {
      if (input.state) await prisma.oAuthIntegrationState.deleteMany({ where: { provider: ConnectedProvider.LINEAR, stateHash: hashState(input.state) } });
      throw AppError.badRequest("Linear authorization was cancelled.", "LINEAR_ACCESS_DENIED");
    }
    if (!input.code || !input.state) throw AppError.badRequest("Linear authorization response was incomplete.", "LINEAR_CALLBACK_INVALID");
    const stateRecord = await prisma.oAuthIntegrationState.findUnique({ where: { stateHash: hashState(input.state) } });
    if (!stateRecord || stateRecord.provider !== ConnectedProvider.LINEAR || stateRecord.usedAt || stateRecord.expiresAt.getTime() <= Date.now()) {
      throw AppError.badRequest("Invalid or expired Linear authorization state.", "LINEAR_STATE_INVALID");
    }
    assertOAuthBrowserBinding(input.state, stateRecord.browserBindingHash, cookieHeader);
    const claimed = await prisma.oAuthIntegrationState.updateMany({
      where: { id: stateRecord.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) throw AppError.badRequest("Linear authorization state has already been used.", "LINEAR_STATE_REPLAYED");
    await integrationEntitlementService.authorize(stateRecord.userId, "linear", "READ");

    const token = await exchangeToken(new URLSearchParams({
      grant_type: "authorization_code", code: input.code, redirect_uri: env.LINEAR_REDIRECT_URI,
    }));
    const viewerData = await fetch(GRAPHQL_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token.access_token, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "{ viewer { id name email } }" }),
      signal: AbortSignal.timeout(12_000),
    });
    const viewerPayload: any = await viewerData.json().catch(() => ({}));
    const viewer = viewerPayload?.data?.viewer;
    if (!viewer?.id) throw AppError.badRequest("Linear did not return the authorised user identity.", "LINEAR_IDENTITY_LOOKUP_FAILED");
    const providerAccountId = String(viewer.id);
    const existing = await prisma.connectedAccount.findUnique({
      where: { provider_providerAccountId: { provider: ConnectedProvider.LINEAR, providerAccountId } },
    });
    if (existing && existing.userId !== stateRecord.userId) throw AppError.conflict("This Linear account is already connected to another MAX Account.", "PROVIDER_ACCOUNT_ALREADY_LINKED");
    await linkConnectedAccount({
      userId: stateRecord.userId, provider: ConnectedProvider.LINEAR, providerAccountId,
      createData: {
        userId: stateRecord.userId, provider: ConnectedProvider.LINEAR, providerAccountId,
        accessTokenEnc: encrypt(token.access_token), refreshTokenEnc: token.refresh_token ? encrypt(token.refresh_token) : null,
        scope: Array.isArray(token.scope) ? token.scope.join(",") : (token.scope || SCOPES.join(",")),
        tokenExpiresAt: new Date(Date.now() + Math.max(60, Number(token.expires_in) || 86400) * 1000),
      },
      updateData: {
        accessTokenEnc: encrypt(token.access_token), refreshTokenEnc: token.refresh_token ? encrypt(token.refresh_token) : existing?.refreshTokenEnc ?? null,
        scope: Array.isArray(token.scope) ? token.scope.join(",") : (token.scope || SCOPES.join(",")),
        tokenExpiresAt: new Date(Date.now() + Math.max(60, Number(token.expires_in) || 86400) * 1000),
      },
    });
    await auditService.record("CONNECTED_ACCOUNT_LINKED", { userId: stateRecord.userId, metadata: { provider: "LINEAR", linearUserId: providerAccountId, name: String(viewer.name || ""), email: String(viewer.email || "") } });
    return { status: "connected" as const };
  },

  async me(userId: string) {
    await integrationEntitlementService.authorize(userId, "linear", "READ");
    return linearRequest(userId, "{ viewer { id name email } }");
  },
  async teams(userId: string) {
    await integrationEntitlementService.authorize(userId, "linear", "READ");
    return linearRequest(userId, "{ teams { nodes { id name key description } } }");
  },
  async projects(userId: string) {
    await integrationEntitlementService.authorize(userId, "linear", "READ");
    return linearRequest(userId, "{ projects { nodes { id name description state url } } }");
  },
  async cycles(userId: string) {
    await integrationEntitlementService.authorize(userId, "linear", "READ");
    return linearRequest(userId, "{ cycles { nodes { id name number startsAt endsAt progress team { id name key } } } }");
  },
  async issues(userId: string, input: { first?: number; after?: string; filter?: Record<string, unknown> }) {
    await integrationEntitlementService.authorize(userId, "linear", "READ");
    return linearRequest(userId, "query Issues($first: Int, $after: String, $filter: IssueFilter) { issues(first: $first, after: $after, filter: $filter) { nodes { id identifier title description url priority state { id name } assignee { id name } team { id name key } project { id name } createdAt updatedAt } pageInfo { hasNextPage endCursor } } }", {
      first: Math.min(50, Math.max(1, input.first || 20)), after: input.after, filter: input.filter,
    });
  },
  async createIssue(userId: string, input: { teamId: string; title: string; description?: string; assigneeId?: string; priority?: number; projectId?: string }) {
    await integrationEntitlementService.authorize(userId, "linear", "WRITE");
    return linearRequest(userId, "mutation CreateIssue($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { id identifier title url } } }", { input });
  },
  async updateIssue(userId: string, issueId: string, input: Record<string, unknown>) {
    await integrationEntitlementService.authorize(userId, "linear", "WRITE");
    return linearRequest(userId, "mutation UpdateIssue($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success issue { id identifier title url priority } } }", { id: issueId, input });
  },
  async createComment(userId: string, issueId: string, body: string) {
    await integrationEntitlementService.authorize(userId, "linear", "WRITE");
    return linearRequest(userId, "mutation CreateComment($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { id body url } } }", { input: { issueId, body } });
  },
};
