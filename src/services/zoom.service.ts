import crypto from "node:crypto";
import { ConnectedProvider } from "@prisma/client";
import { prisma } from "../database/prisma";
import { linkConnectedAccount } from "./connectedAccountLink.service";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import { assertOAuthBrowserBinding } from "../security/oauthBrowserBinding";
import { integrationEntitlementService } from "./integrationEntitlement.service";
import { createZoomMeetingSdkSignature } from "./zoomMeetingSdk.service";

const AUTHORIZE_URL = "https://zoom.us/oauth/authorize";
const TOKEN_URL = "https://zoom.us/oauth/token";
const API_URL = "https://api.zoom.us/v2";
const STATE_TTL_MS = 10 * 60 * 1000;
const SCOPES = [
  "user:read:user",
  "user:read:token",
  "meeting:read:list_upcoming_meetings",
  "meeting:read:list_meetings",
  "meeting:read:meeting",
  "meeting:read:list_past_participants",
  "meeting:write:meeting",
  "meeting:update:meeting",
  "meeting:delete:meeting",
  "cloud_recording:read:list_user_recordings",
  "cloud_recording:read:meeting_transcript"
];
const refreshFlights = new Map<string, Promise<string>>();

function meetingPathId(meetingId: string) {
  const encoded = encodeURIComponent(meetingId);
  return meetingId.includes("/") ? encodeURIComponent(encoded) : encoded;
}
function sanitizeMeeting<T extends Record<string, unknown>>(meeting: T): Omit<T, "start_url" | "host_key" | "password"> {
  const { start_url: _startUrl, host_key: _hostKey, password: _password, ...safe } = meeting;
  return safe;
}
function sanitizeMeetingResponse(payload: Record<string, unknown>) {
  if (Array.isArray(payload.meetings)) return { ...payload, meetings: payload.meetings.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object" && !Array.isArray(item))).map(sanitizeMeeting) };
  return sanitizeMeeting(payload);
}

type ZoomTokens = { access_token: string; refresh_token?: string; expires_in?: number; scope?: string };
type ZoomUser = { id?: string; email?: string; first_name?: string; last_name?: string; display_name?: string; type?: number };
class ZoomOAuthError extends Error {
  constructor(public status: number, public providerError: string) { super("Zoom OAuth request failed"); this.name = "ZoomOAuthError"; }
}

function ensureConfigured() {
  if (!env.ZOOM_CLIENT_ID || !env.ZOOM_CLIENT_SECRET || !env.ZOOM_REDIRECT_URI || !env.ZOOM_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("Zoom is not configured yet. Add the Zoom OAuth client ID, client secret, callback URL and token encryption key to MAX Auth.", 503, "SERVICE_UNAVAILABLE");
  }
}
function encryptionKey() {
  if (!env.ZOOM_TOKEN_ENCRYPTION_KEY || Buffer.byteLength(env.ZOOM_TOKEN_ENCRYPTION_KEY, "utf8") < 32) {
    throw new AppError("Zoom token encryption must use at least 32 bytes of unique secret material.", 503, "SERVICE_UNAVAILABLE");
  }
  return crypto.createHash("sha256").update(env.ZOOM_TOKEN_ENCRYPTION_KEY).digest();
}
function encrypt(value: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decrypt(value: string) {
  const [iv, tag, encrypted] = value.split(".");
  if (!iv || !tag || !encrypted) throw new AppError("Invalid encrypted Zoom credential.", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8");
}
const hashState = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const randomBase64Url = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

async function tokenRequest(body: URLSearchParams): Promise<ZoomTokens> {
  const credentials = Buffer.from(env.ZOOM_CLIENT_ID + ":" + env.ZOOM_CLIENT_SECRET).toString("base64");
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { Authorization: "Basic " + credentials, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: body.toString(),
    signal: AbortSignal.timeout(12_000)
  });
  const payload = await response.json().catch(() => ({})) as ZoomTokens & { error?: string; reason?: string };
  if (!response.ok || !payload.access_token) throw new ZoomOAuthError(response.status, String(payload.error || payload.reason || "token_exchange_failed"));
  return payload;
}

async function zoomUser(accessToken: string): Promise<ZoomUser> {
  const response = await fetch(API_URL + "/users/me", { headers: { Authorization: "Bearer " + accessToken, Accept: "application/json" }, signal: AbortSignal.timeout(12_000) });
  const payload = await response.json().catch(() => ({})) as ZoomUser;
  if (!response.ok) throw new AppError("Zoom could not verify the authorised account.", response.status === 429 ? 429 : response.status >= 500 ? 502 : 400, "ZOOM_IDENTITY_LOOKUP_FAILED");
  return payload;
}
async function markReauthRequired(accountId: string, reason: string) {
  await prisma.connectedAccount.updateMany({ where: { id: accountId, provider: ConnectedProvider.ZOOM }, data: { status: "REAUTH_REQUIRED", statusReason: reason, statusUpdatedAt: new Date() } });
}
async function refreshAccessToken(userId: string, accountId: string): Promise<string> {
  const existing = refreshFlights.get(accountId);
  if (existing) return existing;
  const flight = (async () => {
    const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId, provider: ConnectedProvider.ZOOM, status: "CONNECTED" } });
    if (!account?.refreshTokenEnc) {
      await markReauthRequired(accountId, "refresh_token_missing");
      throw AppError.unauthorized("Your Zoom connection needs to be reconnected.", "ZOOM_REAUTH_REQUIRED");
    }
    const oldRefreshTokenEnc = account.refreshTokenEnc;
    let tokens: ZoomTokens;
    try {
      tokens = await tokenRequest(new URLSearchParams({ grant_type: "refresh_token", refresh_token: decrypt(oldRefreshTokenEnc) }));
    } catch (error) {
      const latest = await prisma.connectedAccount.findUnique({ where: { id: accountId } });
      if (latest?.refreshTokenEnc && latest.refreshTokenEnc !== oldRefreshTokenEnc && latest.accessTokenEnc && latest.tokenExpiresAt && latest.tokenExpiresAt.getTime() > Date.now() + 30_000) return decrypt(latest.accessTokenEnc);
      if (error instanceof ZoomOAuthError && ["invalid_grant", "invalid_token"].includes(error.providerError)) {
        await markReauthRequired(accountId, "refresh_token_rejected");
        throw AppError.unauthorized("Your Zoom authorization has expired. Reconnect Zoom to continue.", "ZOOM_REAUTH_REQUIRED");
      }
      throw new AppError("Zoom token refresh is temporarily unavailable.", error instanceof ZoomOAuthError && error.status >= 500 ? 502 : 503, "ZOOM_REFRESH_FAILED");
    }
    if (!tokens.refresh_token) {
      await markReauthRequired(accountId, "refresh_token_missing_from_response");
      throw AppError.unauthorized("Zoom did not issue a replacement refresh token. Reconnect Zoom.", "ZOOM_REAUTH_REQUIRED");
    }
    const expiresAt = new Date(Date.now() + Math.max(60, tokens.expires_in || 3600) * 1000);
    const updated = await prisma.connectedAccount.updateMany({
      where: { id: accountId, userId, provider: ConnectedProvider.ZOOM, refreshTokenEnc: oldRefreshTokenEnc },
      data: { accessTokenEnc: encrypt(tokens.access_token), refreshTokenEnc: encrypt(tokens.refresh_token), tokenExpiresAt: expiresAt, scope: tokens.scope || account.scope, status: "CONNECTED", statusReason: null, statusUpdatedAt: null }
    });
    if (updated.count === 1) return tokens.access_token;
    const latest = await prisma.connectedAccount.findUnique({ where: { id: accountId } });
    if (latest?.accessTokenEnc && latest.tokenExpiresAt && latest.tokenExpiresAt.getTime() > Date.now() + 30_000) return decrypt(latest.accessTokenEnc);
    throw new AppError("Zoom token refresh raced with another request. Retry shortly.", 503, "ZOOM_REFRESH_RACE");
  })().finally(() => refreshFlights.delete(accountId));
  refreshFlights.set(accountId, flight);
  return flight;
}

export const zoomService = {
  async createAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureConfigured();
    const state = randomBase64Url();
    await prisma.oAuthIntegrationState.create({ data: { provider: ConnectedProvider.ZOOM, stateHash: hashState(state), userId, browserBindingHash, verifierEnc: encrypt(randomBase64Url()), expiresAt: new Date(Date.now() + STATE_TTL_MS), requestedScopes: SCOPES } });
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({ response_type: "code", client_id: env.ZOOM_CLIENT_ID, redirect_uri: env.ZOOM_REDIRECT_URI, state }).toString();
    return url.toString();
  },
  async handleCallback(input: { code?: string; state?: string; error?: string }, cookieHeader?: string) {
    ensureConfigured();
    const state = input.state;
    if (!state || !/^[A-Za-z0-9_-]{32,128}$/.test(state)) throw AppError.badRequest("Zoom authorization state is invalid.", "ZOOM_STATE_INVALID");
    const record = await prisma.oAuthIntegrationState.findUnique({ where: { stateHash: hashState(state) } });
    if (!record || record.provider !== ConnectedProvider.ZOOM || record.usedAt || record.expiresAt.getTime() <= Date.now()) throw AppError.badRequest("Zoom authorization has expired. Start the connection again.", "ZOOM_STATE_INVALID");
    assertOAuthBrowserBinding(state, record.browserBindingHash, cookieHeader);
    if (input.error) {
      await prisma.oAuthIntegrationState.updateMany({ where: { id: record.id, usedAt: null }, data: { usedAt: new Date() } });
      throw AppError.badRequest("Zoom authorization was declined or could not be completed.", "ZOOM_AUTHORIZATION_DECLINED");
    }
    if (!input.code || input.code.length > 2048) throw AppError.badRequest("Zoom did not return an authorization code.", "ZOOM_CODE_MISSING");
    const claimed = await prisma.oAuthIntegrationState.updateMany({ where: { id: record.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw AppError.badRequest("Zoom authorization has already been used.", "ZOOM_STATE_REPLAYED");
    await integrationEntitlementService.authorize(record.userId, "zoom", "READ");
    let tokens: ZoomTokens;
    try { tokens = await tokenRequest(new URLSearchParams({ grant_type: "authorization_code", code: input.code, redirect_uri: env.ZOOM_REDIRECT_URI })); }
    catch { throw AppError.badRequest("Zoom rejected the authorization code. Start the connection again.", "ZOOM_CODE_EXCHANGE_FAILED"); }
    if (!tokens.refresh_token) throw AppError.badRequest("Zoom did not return a refresh token. Confirm the User OAuth app is configured correctly.", "ZOOM_REFRESH_TOKEN_MISSING");
    const user = await zoomUser(tokens.access_token);
    if (!user.id) throw AppError.badRequest("Zoom did not return the authorised user identity.", "ZOOM_IDENTITY_LOOKUP_FAILED");
    const providerAccountId = String(user.id);
    const existing = await prisma.connectedAccount.findUnique({ where: { provider_providerAccountId: { provider: ConnectedProvider.ZOOM, providerAccountId } } });
    if (existing && existing.userId !== record.userId) throw AppError.conflict("This Zoom account is already connected to another MAX Account.", "PROVIDER_ACCOUNT_ALREADY_LINKED");
    const expiresAt = new Date(Date.now() + Math.max(60, tokens.expires_in || 3600) * 1000);
    await linkConnectedAccount({
      userId: record.userId, provider: ConnectedProvider.ZOOM, providerAccountId,
      createData: { userId: record.userId, provider: ConnectedProvider.ZOOM, providerAccountId, accessTokenEnc: encrypt(tokens.access_token), refreshTokenEnc: encrypt(tokens.refresh_token), scope: tokens.scope || SCOPES.join(" "), tokenExpiresAt: expiresAt },
      updateData: { accessTokenEnc: encrypt(tokens.access_token), refreshTokenEnc: encrypt(tokens.refresh_token), scope: tokens.scope || SCOPES.join(" "), tokenExpiresAt: expiresAt, status: "CONNECTED", statusReason: null, statusUpdatedAt: null }
    });
    await auditService.record("CONNECTED_ACCOUNT_LINKED", { userId: record.userId, metadata: { provider: "ZOOM", zoomUserId: providerAccountId, email: String(user.email || "") } });
    return { status: "connected" as const, user: { id: providerAccountId, email: String(user.email || ""), name: String(user.display_name || [user.first_name, user.last_name].filter(Boolean).join(" ")) } };
  },
  async accessTokenFor(userId: string) {
    ensureConfigured();
    const account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.ZOOM }, orderBy: { linkedAt: "desc" } });
    if (!account?.accessTokenEnc) throw AppError.notFound("Connect Zoom before using this feature.", "ZOOM_NOT_CONNECTED");
    if (account.status !== "CONNECTED") throw AppError.unauthorized("Your Zoom connection needs attention. Reconnect Zoom to continue.", "ZOOM_REAUTH_REQUIRED");
    if (account.tokenExpiresAt && account.tokenExpiresAt.getTime() <= Date.now() + 60_000) return refreshAccessToken(userId, account.id);
    return decrypt(account.accessTokenEnc);
  },
  async apiRequest(userId: string, path: string, method = "GET", body?: Record<string, unknown>) {
    const token = await this.accessTokenFor(userId);
    const url = new URL(API_URL + path);
    const response = await fetch(url, { method, headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000) });
    const payload = await response.json().catch(() => ({}));
    if (response.status === 401) {
      const account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.ZOOM } });
      if (account) await markReauthRequired(account.id, "zoom_access_token_rejected");
      throw AppError.unauthorized("Zoom rejected the saved access token. Reconnect Zoom to continue.", "ZOOM_REAUTH_REQUIRED");
    }
    if (!response.ok) {
      const status = response.status === 429 ? 429 : response.status >= 500 ? 502 : response.status;
      const code = response.status === 403 ? "ZOOM_PERMISSION_DENIED" : response.status === 404 ? "ZOOM_RESOURCE_NOT_FOUND" : response.status === 429 ? "ZOOM_RATE_LIMITED" : response.status === 400 ? "ZOOM_INVALID_REQUEST" : "ZOOM_REQUEST_FAILED";
      const message = response.status === 403 ? "Zoom denied this request. Check the app scopes, meeting permissions and account plan." : response.status === 404 ? "Zoom could not find that meeting or recording." : response.status === 429 ? "Zoom is rate-limiting requests. Wait briefly and try again." : response.status === 400 ? "Zoom rejected the meeting details. Check the meeting ID, date, duration and settings." : "Zoom could not complete that request.";
      throw new AppError(message, status, code);
    }
    return payload as Record<string, unknown>;
  },
  async createMeetingSdkSession(userId: string, meetingNumber: string, role: "participant" | "host") {
    ensureConfigured();
    const sdkClientId = env.ZOOM_MEETING_SDK_CLIENT_ID || env.ZOOM_CLIENT_ID;
    const sdkClientSecret = env.ZOOM_MEETING_SDK_CLIENT_SECRET || env.ZOOM_CLIENT_SECRET;
    if (!sdkClientId || !sdkClientSecret) {
      throw new AppError("Zoom Meeting SDK credentials are not configured in MAX Auth.", 503, "ZOOM_MEETING_SDK_NOT_CONFIGURED");
    }
    const account = await prisma.connectedAccount.findFirst({
      where: { userId, provider: ConnectedProvider.ZOOM, status: "CONNECTED" },
      orderBy: { linkedAt: "desc" }
    });
    if (!account?.providerAccountId) throw AppError.notFound("Connect Zoom before joining a meeting in MAX Chat.", "ZOOM_NOT_CONNECTED");
    await this.accessTokenFor(userId);

    if (role === "host") {
      await integrationEntitlementService.authorize(userId, "zoom", "EXECUTE");
      const meeting = await this.apiRequest(userId, "/meetings/" + encodeURIComponent(meetingNumber));
      if (String(meeting.host_id || "") !== String(account.providerAccountId)) {
        throw AppError.forbidden("You can only start a meeting hosted by the Zoom account connected to your MAX Account.", "ZOOM_MEETING_HOST_MISMATCH");
      }
    }

    // Attribute every human participant to the Zoom account they connected.
    // The Meeting SDK's external-meeting policy requires an approved app and a
    // user ZAK (or the separately authorised OBF flow for bots).
    const zakResponse = await this.apiRequest(userId, "/users/" + encodeURIComponent(account.providerAccountId) + "/token?type=zak");
    if (typeof zakResponse.token !== "string" || !zakResponse.token) {
      throw new AppError("Zoom did not return a user access token. Reconnect Zoom and confirm the User > View a user's zak token scope is enabled.", 403, "ZOOM_ZAK_UNAVAILABLE");
    }
    const zak = zakResponse.token;

    const generated = createZoomMeetingSdkSignature({
      clientId: sdkClientId,
      clientSecret: sdkClientSecret,
      meetingNumber,
      role: role === "host" ? 1 : 0
    });
    return {
      signature: generated.signature,
      meetingNumber,
      role: role === "host" ? 1 : 0,
      expiresAt: new Date(generated.expiresAt * 1000).toISOString(),
      ...(zak ? { zak } : {})
    };
  },
  async me(userId: string) { return this.apiRequest(userId, "/users/me"); },
  async revoke(userId: string, accountId: string) {
    ensureConfigured();
    const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId, provider: ConnectedProvider.ZOOM } });
    if (!account?.accessTokenEnc) return;
    const credentials = Buffer.from(env.ZOOM_CLIENT_ID + ":" + env.ZOOM_CLIENT_SECRET).toString("base64");
    const response = await fetch("https://zoom.us/oauth/revoke", { method: "POST", headers: { Authorization: "Basic " + credentials, "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams({ token: decrypt(account.accessTokenEnc) }).toString(), signal: AbortSignal.timeout(10_000) });
    if (!response.ok && response.status !== 401) throw new AppError("Zoom could not revoke the connected authorization. Try unlinking again.", response.status >= 500 ? 502 : 503, "ZOOM_REVOKE_FAILED");
  },
  async listMeetings(userId: string, query: { type?: string; page_size?: number; next_page_token?: string }) {
    const params = new URLSearchParams();
    params.set("type", query.type || "upcoming");
    params.set("page_size", String(Math.min(100, Math.max(1, query.page_size || 30))));
    if (query.next_page_token) params.set("next_page_token", query.next_page_token);
    return sanitizeMeetingResponse(await this.apiRequest(userId, "/users/me/meetings?" + params.toString()));
  },
  async getMeeting(userId: string, meetingId: string) { return sanitizeMeetingResponse(await this.apiRequest(userId, "/meetings/" + meetingPathId(meetingId))); },
  async createMeeting(userId: string, body: Record<string, unknown>) { return sanitizeMeetingResponse(await this.apiRequest(userId, "/users/me/meetings", "POST", body)); },
  async updateMeeting(userId: string, meetingId: string, body: Record<string, unknown>) { return sanitizeMeetingResponse(await this.apiRequest(userId, "/meetings/" + meetingPathId(meetingId), "PATCH", body)); },
  async deleteMeeting(userId: string, meetingId: string) { return this.apiRequest(userId, "/meetings/" + meetingPathId(meetingId), "DELETE"); },
  async listPastParticipants(userId: string, meetingId: string, query: { page_size?: number; next_page_token?: string }) {
    const params = new URLSearchParams();
    params.set("page_size", String(Math.min(100, Math.max(1, query.page_size || 30))));
    if (query.next_page_token) params.set("next_page_token", query.next_page_token);
    return this.apiRequest(userId, "/past_meetings/" + meetingPathId(meetingId) + "/participants?" + params.toString());
  },
  async listRecordings(userId: string, query: { from: string; to: string; page_size?: number }) {
    const params = new URLSearchParams({ from: query.from, to: query.to, page_size: String(Math.min(100, Math.max(1, query.page_size || 30))) });
    const payload = await this.apiRequest(userId, "/users/me/recordings?" + params.toString());
    if (Array.isArray(payload.meetings)) payload.meetings = payload.meetings.map((item) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return item;
      const meeting = item as Record<string, unknown>;
      return { ...meeting, recording_files: Array.isArray(meeting.recording_files) ? meeting.recording_files.map((file) => {
        if (!file || typeof file !== "object" || Array.isArray(file)) return file;
        const { download_url: _downloadUrl, play_url: _playUrl, ...safeFile } = file as Record<string, unknown>;
        return safeFile;
      }) : [] };
    });
    return payload;
  },
  async transcript(userId: string, meetingId: string) {
    const info = await this.apiRequest(userId, "/meetings/" + meetingPathId(meetingId) + "/transcript");
    const downloadUrl = typeof info.download_url === "string" ? info.download_url : "";
    const { download_url: _downloadUrl, ...safeInfo } = info;
    if (!downloadUrl) return safeInfo;
    let parsedDownloadUrl: URL;
    try { parsedDownloadUrl = new URL(downloadUrl); } catch { return safeInfo; }
    if (parsedDownloadUrl.protocol !== "https:" || !(parsedDownloadUrl.hostname === "zoom.us" || parsedDownloadUrl.hostname.endsWith(".zoom.us"))) return safeInfo;
    const token = await this.accessTokenFor(userId);
    const response = await fetch(downloadUrl, { headers: { Authorization: "Bearer " + token }, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new AppError("Zoom returned transcript metadata but the transcript file could not be downloaded.", response.status === 429 ? 429 : response.status >= 500 ? 502 : response.status, "ZOOM_TRANSCRIPT_DOWNLOAD_FAILED");
    return { ...safeInfo, transcript: (await response.text()).slice(0, 200_000) };
  }
};
