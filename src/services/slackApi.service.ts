import crypto from "node:crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";
import { integrationEntitlementService } from "./integrationEntitlement.service";
import { auditService } from "./audit.service";
import { env } from "../config/env";

const API = "https://slack.com/api";

function encryptionKey(): Buffer {
  if (!env.SLACK_TOKEN_ENCRYPTION_KEY) throw new AppError("Slack token encryption is not configured.", 503, "SERVICE_UNAVAILABLE");
  return crypto.createHash("sha256").update(env.SLACK_TOKEN_ENCRYPTION_KEY).digest();
}
function decrypt(value: string): string {
  const [iv, tag, encrypted] = value.split(".");
  if (!iv || !tag || !encrypted) throw new AppError("Invalid encrypted Slack credential.", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}
type SlackAccount = { id: string; accessTokenEnc: string | null; scope: string | null; status: string; providerAccountId: string };
async function accountFor(userId: string): Promise<SlackAccount> {
  const account = await prisma.connectedAccount.findFirst({
    where: { userId, provider: ConnectedProvider.SLACK, status: "CONNECTED" },
    orderBy: { linkedAt: "desc" },
    select: { id: true, accessTokenEnc: true, scope: true, status: true, providerAccountId: true }
  });
  if (!account?.accessTokenEnc) throw AppError.notFound("Connect a Slack workspace in MAX Auth before using Slack.", "SLACK_NOT_CONNECTED");
  return account;
}
async function slackApi<T>(token: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch(API + "/" + method, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(12_000)
  });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok || body.ok !== true) {
    const providerCode = typeof body.error === "string" && /^[a-z0-9_]{1,80}$/.test(body.error) ? body.error : "unknown";
    console.warn("[Slack API]", JSON.stringify({ method, status: response.status, providerCode }));
    if (response.status === 401 || ["invalid_auth", "token_revoked", "account_inactive"].includes(providerCode)) {
      throw new AppError("Your Slack connection has expired. Reconnect Slack in MAX Auth.", 401, "SLACK_REAUTH_REQUIRED");
    }
    if (response.status === 429 || providerCode === "ratelimited") {
      throw new AppError("Slack is rate limiting this request. Wait briefly and try again.", 429, "SLACK_RATE_LIMITED");
    }
    throw new AppError("Slack could not complete that request. Check the bot's workspace access and channel membership.", response.status >= 500 ? 502 : 400, "SLACK_REQUEST_FAILED", { providerCode });
  }
  return body as T;
}
async function withSlack<T>(userId: string, permission: "READ" | "WRITE", work: (token: string, account: SlackAccount) => Promise<T>): Promise<T> {
  await integrationEntitlementService.authorize(userId, "slack", permission);
  const account = await accountFor(userId);
  try { return await work(decrypt(account.accessTokenEnc!), account); }
  catch (error) {
    if (error instanceof AppError && error.code === "SLACK_REAUTH_REQUIRED") {
      await prisma.connectedAccount.update({ where: { id: account.id }, data: { status: "REAUTH_REQUIRED", statusReason: "slack_token_rejected", statusUpdatedAt: new Date() } });
    }
    throw error;
  }
}

export const slackApiService = {
  async me(userId: string) {
    return withSlack(userId, "READ", async (token) => {
      const result = await slackApi<any>(token, "auth.test");
      return { team: { id: result.team_id, name: result.team }, user: { id: result.user_id, name: result.user }, url: result.url };
    });
  },
  async channels(userId: string, input: { cursor?: string; limit?: number; types?: string }) {
    return withSlack(userId, "READ", async (token) => {
      const result = await slackApi<any>(token, "conversations.list", {
        limit: Math.min(200, Math.max(1, input.limit ?? 100)),
        exclude_archived: true,
        types: input.types || "public_channel,private_channel",
        ...(input.cursor ? { cursor: input.cursor } : {})
      });
      return { channels: (result.channels || []).map((c: any) => ({ id: c.id, name: c.name, isPrivate: !!c.is_private, isMember: !!c.is_member, topic: c.topic?.value || "", purpose: c.purpose?.value || "", memberCount: c.num_members || 0 })), nextCursor: result.response_metadata?.next_cursor || null };
    });
  },
  async users(userId: string, input: { cursor?: string; limit?: number }) {
    return withSlack(userId, "READ", async (token) => {
      const result = await slackApi<any>(token, "users.list", { limit: Math.min(200, Math.max(1, input.limit ?? 100)), ...(input.cursor ? { cursor: input.cursor } : {}) });
      return { users: (result.members || []).filter((u: any) => !u.deleted && !u.is_bot).map((u: any) => ({ id: u.id, name: u.name, realName: u.real_name || u.profile?.real_name || "", displayName: u.profile?.display_name || "", title: u.profile?.title || "" })), nextCursor: result.response_metadata?.next_cursor || null };
    });
  },
  async history(userId: string, channelId: string, input: { cursor?: string; limit?: number; oldest?: string; latest?: string }) {
    return withSlack(userId, "READ", async (token) => {
      const result = await slackApi<any>(token, "conversations.history", { channel: channelId, limit: Math.min(100, Math.max(1, input.limit ?? 50)), ...(input.cursor ? { cursor: input.cursor } : {}), ...(input.oldest ? { oldest: input.oldest } : {}), ...(input.latest ? { latest: input.latest } : {}) });
      return { messages: (result.messages || []).map((m: any) => ({ ts: m.ts, user: m.user || null, text: m.text || "", threadTs: m.thread_ts || null, replyCount: m.reply_count || 0, files: (m.files || []).map((f: any) => ({ id: f.id, name: f.name, mimetype: f.mimetype, permalink: f.permalink })) })), hasMore: !!result.has_more, nextCursor: result.response_metadata?.next_cursor || null };
    });
  },
  async replies(userId: string, channelId: string, threadTs: string, input: { cursor?: string; limit?: number }) {
    return withSlack(userId, "READ", async (token) => {
      const result = await slackApi<any>(token, "conversations.replies", { channel: channelId, ts: threadTs, limit: Math.min(100, Math.max(1, input.limit ?? 50)), ...(input.cursor ? { cursor: input.cursor } : {}) });
      return { messages: (result.messages || []).map((m: any) => ({ ts: m.ts, user: m.user || null, text: m.text || "", threadTs: m.thread_ts || null })), hasMore: !!result.has_more, nextCursor: result.response_metadata?.next_cursor || null };
    });
  },
  async search(userId: string, query: string, limit = 20) {
    const term = query.trim().toLocaleLowerCase();
    if (term.length < 2) throw AppError.badRequest("Enter at least two characters to search Slack messages.", "SLACK_SEARCH_QUERY_INVALID");
    return withSlack(userId, "READ", async (token) => {
      const listed = await slackApi<any>(token, "conversations.list", { limit: 100, exclude_archived: true, types: "public_channel,private_channel" });
      const channels = (listed.channels || []).filter((c: any) => c.is_member).slice(0, 8);
      const results: any[] = [];
      for (const channel of channels) {
        const page = await slackApi<any>(token, "conversations.history", { channel: channel.id, limit: 100 });
        for (const message of page.messages || []) {
          if (String(message.text || "").toLocaleLowerCase().includes(term)) results.push({ channelId: channel.id, channelName: channel.name, ts: message.ts, user: message.user || null, text: message.text || "", threadTs: message.thread_ts || null });
        }
      }
      return { results: results.slice(0, Math.min(50, Math.max(1, limit))), partial: channels.length === 8 || !!listed.response_metadata?.next_cursor, searchedChannels: channels.length };
    });
  },
  async sendMessage(userId: string, input: { channel: string; text: string; threadTs?: string }) {
    return withSlack(userId, "WRITE", async (token, account) => {
      const result = await slackApi<any>(token, "chat.postMessage", { channel: input.channel, text: input.text, ...(input.threadTs ? { thread_ts: input.threadTs } : {}), unfurl_links: false, unfurl_media: false });
      await auditService.record("CONNECTED_ACCOUNT_LINKED", { userId, metadata: { provider: "SLACK", action: "MESSAGE_SENT", workspace: account.providerAccountId.split(":")[0], channelId: input.channel } });
      return { sent: true, channel: result.channel, ts: result.ts, message: result.message?.text || input.text };
    });
  }
};
