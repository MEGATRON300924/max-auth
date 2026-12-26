import crypto from "node:crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../database/prisma";
import { linkConnectedAccount } from "./connectedAccountLink.service";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import { assertOAuthBrowserBinding } from "../security/oauthBrowserBinding";
import { integrationEntitlementService } from "./integrationEntitlement.service";

const NOTION_AUTHORIZE_URL = "https://api.notion.com/v1/oauth/authorize";
const NOTION_TOKEN_URL = "https://api.notion.com/v1/oauth/token";
const NOTION_API_URL = "https://api.notion.com/v1";
const NOTION_VERSION = "2026-12-01";
const STATE_TTL_MS = 10 * 60 * 1000;

function ensureConfigured() {
  if (!env.NOTION_CLIENT_ID || !env.NOTION_CLIENT_SECRET || !env.NOTION_REDIRECT_URI || !env.NOTION_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("Notion integration is not configured. Check the Notion OAuth and token encryption environment variables.", 503, "SERVICE_UNAVAILABLE");
  }
}
function encryptionKey(): Buffer {
  if (!env.NOTION_TOKEN_ENCRYPTION_KEY) throw new AppError("Notion token encryption is not configured", 503, "SERVICE_UNAVAILABLE");
  return crypto.createHash("sha256").update(env.NOTION_TOKEN_ENCRYPTION_KEY).digest();
}
function encrypt(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decrypt(value: string): string {
  const [ivRaw, tagRaw, encryptedRaw] = value.split(".");
  if (!ivRaw || !tagRaw || !encryptedRaw) throw new AppError("Invalid encrypted Notion credential", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivRaw, "base64url"));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedRaw, "base64url")), decipher.final()]).toString("utf8");
}
function hashState(value: string) { return crypto.createHash("sha256").update(value).digest("hex"); }
function randomState() { return crypto.randomBytes(32).toString("base64url"); }

async function notionRequest(url: string, accessToken: string, init: RequestInit = {}) {
  const response = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Notion-Version": NOTION_VERSION,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
    signal: init.signal ?? AbortSignal.timeout(12_000),
  });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    const providerCode = typeof body?.code === "string" && /^[a-z0-9_]{1,80}$/.test(body.code) ? body.code : "unknown";
    console.warn("[Notion API request failed]", JSON.stringify({ status: response.status, code: providerCode }));
    throw new AppError(
      response.status === 401 ? "Your Notion connection needs to be reconnected." : "Notion API request failed.",
      response.status === 401 ? 401 : response.status === 429 ? 429 : response.status >= 500 ? 502 : 400,
      response.status === 401 ? "NOTION_REAUTH_REQUIRED" : "NOTION_REQUEST_FAILED",
      { providerStatus: response.status, providerCode },
    );
  }
  return body;
}

async function notionApiRequest(userId: string, path: string, init: RequestInit = {}) {
  const account = await prisma.connectedAccount.findFirst({
    where: { userId, provider: ConnectedProvider.NOTION, status: "CONNECTED" },
    orderBy: { linkedAt: "desc" },
  });
  if (!account?.accessTokenEnc) throw AppError.notFound("Connect a Notion workspace before using this feature.", "NOTION_NOT_CONNECTED");
  try {
    return await notionRequest(NOTION_API_URL + path, decrypt(account.accessTokenEnc), init);
  } catch (error) {
    if (error instanceof AppError && error.code === "NOTION_REAUTH_REQUIRED") {
      await prisma.connectedAccount.update({
        where: { id: account.id },
        data: { status: "REAUTH_REQUIRED", statusReason: "notion_token_rejected", statusUpdatedAt: new Date() },
      });
    }
    throw error;
  }
}

export const notionService = {
  async createAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureConfigured();
    const state = randomState();
    await prisma.oAuthIntegrationState.create({
      data: {
        provider: ConnectedProvider.NOTION,
        stateHash: hashState(state),
        userId,
        browserBindingHash,
        verifierEnc: encrypt(state),
        expiresAt: new Date(Date.now() + STATE_TTL_MS),
        requestedScopes: ["read_content", "insert_content", "update_content"],
      },
    });
    const params = new URLSearchParams({
      client_id: env.NOTION_CLIENT_ID,
      response_type: "code",
      owner: "user",
      redirect_uri: env.NOTION_REDIRECT_URI,
      state,
    });
    return NOTION_AUTHORIZE_URL + "?" + params.toString();
  },

  async handleCallback(query: { code?: string; state?: string; error?: string }, cookieHeader?: string) {
    ensureConfigured();
    if (query.error) {
      if (query.state) await prisma.oAuthIntegrationState.deleteMany({
        where: { provider: ConnectedProvider.NOTION, stateHash: hashState(query.state) },
      });
      throw AppError.badRequest("Notion authorization was cancelled", "NOTION_ACCESS_DENIED");
    }
    if (!query.code || !query.state) throw AppError.badRequest("Notion authorization response was incomplete", "NOTION_CALLBACK_INVALID");

    const stateRecord = await prisma.oAuthIntegrationState.findUnique({ where: { stateHash: hashState(query.state) } });
    if (!stateRecord || stateRecord.provider !== ConnectedProvider.NOTION || stateRecord.usedAt || stateRecord.expiresAt.getTime() <= Date.now()) {
      throw AppError.badRequest("Invalid or expired Notion authorization state", "NOTION_STATE_INVALID");
    }
    assertOAuthBrowserBinding(query.state, stateRecord.browserBindingHash, cookieHeader);
    const claimed = await prisma.oAuthIntegrationState.updateMany({
      where: { id: stateRecord.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) throw AppError.badRequest("Notion authorization state has already been used", "NOTION_STATE_REPLAYED");

    await integrationEntitlementService.authorize(stateRecord.userId, "notion", "READ");

    const basic = Buffer.from(env.NOTION_CLIENT_ID + ":" + env.NOTION_CLIENT_SECRET).toString("base64");
    const response = await fetch(NOTION_TOKEN_URL, {
      method: "POST",
      headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code", code: query.code, redirect_uri: env.NOTION_REDIRECT_URI }),
      signal: AbortSignal.timeout(12_000),
    });
    const token: any = await response.json().catch(() => ({}));
    if (!response.ok || !token?.access_token || !token?.bot_id || !token?.workspace_id) {
      const providerCode = typeof token?.error === "string" ? token.error : typeof token?.message === "string" ? token.message.slice(0, 100) : "unknown";
      console.warn("[Notion OAuth token exchange failed]", JSON.stringify({ status: response.status, providerCode }));
      throw AppError.badRequest("Notion could not complete the authorization. Check the OAuth credentials and redirect URI.", "NOTION_TOKEN_EXCHANGE_FAILED", { providerStatus: response.status });
    }

    const providerAccountId = String(token.bot_id);
    const existing = await prisma.connectedAccount.findUnique({
      where: { provider_providerAccountId: { provider: ConnectedProvider.NOTION, providerAccountId } },
    });
    if (existing && existing.userId !== stateRecord.userId) {
      throw AppError.conflict("This Notion connection is already linked to another MAX Account.", "PROVIDER_ACCOUNT_ALREADY_LINKED");
    }
    await linkConnectedAccount({
      userId: stateRecord.userId,
      provider: ConnectedProvider.NOTION,
      providerAccountId,
      createData: {
        userId: stateRecord.userId,
        provider: ConnectedProvider.NOTION,
        providerAccountId,
        accessTokenEnc: encrypt(token.access_token),
        refreshTokenEnc: null,
        scope: "read_content,insert_content,update_content",
        tokenExpiresAt: null,
      },
      updateData: {
        accessTokenEnc: encrypt(token.access_token),
        refreshTokenEnc: null,
        scope: "read_content,insert_content,update_content",
        tokenExpiresAt: null,
      },
    });
    await auditService.record("CONNECTED_ACCOUNT_LINKED", {
      userId: stateRecord.userId,
      metadata: {
        provider: "NOTION",
        workspaceId: String(token.workspace_id),
        workspaceName: String(token.workspace_name || ""),
        botId: providerAccountId,
      },
    });
    return { status: "connected" as const };
  },

  async me(userId: string) {
    await integrationEntitlementService.authorize(userId, "notion", "READ");
    return notionApiRequest(userId, "/users/me");
  },

  async search(userId: string, input: { query?: string; filter?: any; sort?: any; start_cursor?: string; page_size?: number }) {
    await integrationEntitlementService.authorize(userId, "notion", "READ");
    const body: Record<string, unknown> = {};
    if (input.query) body.query = input.query.slice(0, 200);
    if (input.filter) body.filter = input.filter;
    if (input.sort) body.sort = input.sort;
    if (input.start_cursor) body.start_cursor = input.start_cursor;
    if (input.page_size) body.page_size = Math.min(100, Math.max(1, input.page_size));
    return notionApiRequest(userId, "/search", { method: "POST", body: JSON.stringify(body) });
  },

  async retrievePage(userId: string, pageId: string) {
    await integrationEntitlementService.authorize(userId, "notion", "READ");
    return notionApiRequest(userId, `/pages/${encodeURIComponent(pageId)}`);
  },

  async blockChildren(userId: string, blockId: string, input: { start_cursor?: string; page_size?: number }) {
    await integrationEntitlementService.authorize(userId, "notion", "READ");
    const params = new URLSearchParams();
    if (input.start_cursor) params.set("start_cursor", input.start_cursor);
    if (input.page_size) params.set("page_size", String(Math.min(100, Math.max(1, input.page_size))));
    const suffix = params.toString() ? "?" + params.toString() : "";
    return notionApiRequest(userId, `/blocks/${encodeURIComponent(blockId)}/children${suffix}`);
  },

  async createPage(userId: string, payload: Record<string, unknown>) {
    await integrationEntitlementService.authorize(userId, "notion", "WRITE");
    if (!payload.parent || !payload.properties) throw AppError.badRequest("A Notion page parent and properties are required.", "NOTION_PAGE_INVALID");
    return notionApiRequest(userId, "/pages", { method: "POST", body: JSON.stringify(payload) });
  },

  async updatePage(userId: string, pageId: string, payload: Record<string, unknown>) {
    await integrationEntitlementService.authorize(userId, "notion", "WRITE");
    if (!Object.keys(payload).length) throw AppError.badRequest("Provide at least one page property to update.", "NOTION_PAGE_UPDATE_EMPTY");
    return notionApiRequest(userId, `/pages/${encodeURIComponent(pageId)}`, { method: "PATCH", body: JSON.stringify(payload) });
  },

  async queryDataSource(userId: string, dataSourceId: string, payload: Record<string, unknown>) {
    await integrationEntitlementService.authorize(userId, "notion", "READ");
    return notionApiRequest(userId, `/data_sources/${encodeURIComponent(dataSourceId)}/query`, { method: "POST", body: JSON.stringify(payload) });
  },

  async appendBlockChildren(userId: string, blockId: string, payload: Record<string, unknown>) {
    await integrationEntitlementService.authorize(userId, "notion", "WRITE");
    if (!Array.isArray(payload.children) || payload.children.length === 0) throw AppError.badRequest("At least one Notion content block is required.", "NOTION_BLOCKS_INVALID");
    return notionApiRequest(userId, `/blocks/${encodeURIComponent(blockId)}/children`, { method: "PATCH", body: JSON.stringify(payload) });
  },

  async updateBlock(userId: string, blockId: string, payload: Record<string, unknown>) {
    await integrationEntitlementService.authorize(userId, "notion", "WRITE");
    if (!Object.keys(payload).length) throw AppError.badRequest("Provide at least one Notion block field to update.", "NOTION_BLOCK_UPDATE_EMPTY");
    return notionApiRequest(userId, `/blocks/${encodeURIComponent(blockId)}`, { method: "PATCH", body: JSON.stringify(payload) });
  },


};
