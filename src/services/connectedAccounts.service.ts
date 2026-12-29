import crypto from "crypto";
import { Request } from "express";
import { prisma } from "../database/prisma";
import { linkConnectedAccount } from "./connectedAccountLink.service";
import { zoomService } from "./zoom.service";
import { ConnectedProvider } from "@prisma/client";
import { AppError } from "../utils/AppError";
import { auditService } from "./audit.service";
import { env } from "../config/env";
import { assertOAuthBrowserBinding } from "../security/oauthBrowserBinding";
import { isInvalidOAuthRefreshGrant } from "../utils/oauthRefreshError";
import { singleFlight } from "../utils/singleFlight";

const SPOTIFY_AUTHORIZE_URL = "https://accounts.spotify.com/authorize";
const SPOTIFY_TOKEN_URL = "https://accounts.spotify.com/api/token";
const SPOTIFY_ME_URL = "https://api.spotify.com/v1/me";
const SPOTIFY_SCOPES = [
  "user-read-private",
  "user-read-email",
  "user-top-read",
  "user-read-recently-played",
  "user-read-currently-playing",
  "user-read-playback-state",
  "user-modify-playback-state",
  "user-library-read",
  "playlist-read-private",
];
const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const GOOGLE_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/drive",
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/tasks",
  "https://www.googleapis.com/auth/contacts.readonly",
  "https://www.googleapis.com/auth/contacts",
  "https://www.googleapis.com/auth/youtube.readonly",
];
const STATE_TTL_MS = 10 * 60 * 1000;

function encryptionKey(): Buffer {
  if (!env.SPOTIFY_TOKEN_ENCRYPTION_KEY) throw new AppError("Spotify integration encryption is not configured", 503, "SERVICE_UNAVAILABLE");
  return crypto.createHash("sha256").update(env.SPOTIFY_TOKEN_ENCRYPTION_KEY).digest();
}
function encrypt(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function decrypt(value: string): string {
  const [ivRaw, tagRaw, encryptedRaw] = value.split(".");
  if (!ivRaw || !tagRaw || !encryptedRaw) throw new AppError("Invalid encrypted Spotify credential", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivRaw, "base64url"));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedRaw, "base64url")), decipher.final()]).toString("utf8");
}
function randomBase64Url(bytes = 32) { return crypto.randomBytes(bytes).toString("base64url"); }
function pkceChallenge(verifier: string) { return crypto.createHash("sha256").update(verifier).digest("base64url"); }
function stateHash(state: string) { return crypto.createHash("sha256").update(state).digest("hex"); }
function ensureGoogleConfigured() {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI || !env.GOOGLE_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("Google integration is not configured yet", 503, "SERVICE_UNAVAILABLE");
  }
}
function googleEncryptionKey(): Buffer {
  if (!env.GOOGLE_TOKEN_ENCRYPTION_KEY) throw new AppError("Google integration encryption is not configured", 503, "SERVICE_UNAVAILABLE");
  return crypto.createHash("sha256").update(env.GOOGLE_TOKEN_ENCRYPTION_KEY).digest();
}
function googleEncrypt(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", googleEncryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return [iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), encrypted.toString("base64url")].join(".");
}
function googleDecrypt(value: string): string {
  const [ivRaw, tagRaw, encryptedRaw] = value.split(".");
  if (!ivRaw || !tagRaw || !encryptedRaw) throw new AppError("Invalid encrypted Google credential", 500, "INTERNAL_ERROR");
  const decipher = crypto.createDecipheriv("aes-256-gcm", googleEncryptionKey(), Buffer.from(ivRaw, "base64url"));
  decipher.setAuthTag(Buffer.from(tagRaw, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(encryptedRaw, "base64url")), decipher.final()]).toString("utf8");
}
async function googleRequest(url: string, options: RequestInit): Promise<any> {
  const response = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(10_000) });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      body?.error_description ||
      body?.error?.message ||
      body?.error ||
      "Google request failed";
    throw AppError.badRequest(String(message), "GOOGLE_REQUEST_FAILED", {
      status: response.status,
      error: body?.error,
    });
  }
  return body;
}

function ensureConfigured() {
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET || !env.SPOTIFY_REDIRECT_URI || !env.SPOTIFY_TOKEN_ENCRYPTION_KEY) {
    throw new AppError("Spotify integration is not configured yet", 503, "SERVICE_UNAVAILABLE");
  }
}
async function spotifyRequest(url: string, options: RequestInit): Promise<any> {
  const response = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(10_000) });
  const body: any = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Spotify token endpoints commonly return { error: "invalid_grant" } rather
    // than error_description. Preserve that code so refreshSpotify can correctly
    // detect revoked/expired refresh tokens and request a fresh OAuth connection.
    const providerError = typeof body?.error === "string" ? body.error : body?.error?.message;
    const message = body?.error_description || providerError || "Spotify request failed";
    console.warn("[spotify] Provider request rejected", {
      status: response.status,
      error: String(providerError || "unknown").slice(0, 120),
      hasErrorDescription: Boolean(body?.error_description)
    });
    throw AppError.badRequest(String(message), "SPOTIFY_REQUEST_FAILED", {
      status: response.status,
      providerError: String(providerError || "unknown").slice(0, 120)
    });
  }
  return body;
}

export const connectedAccountsService = {
  listIdentity(userId: string) {
    return prisma.connectedAccount.findMany({
      where: { userId },
      select: { provider: true, providerAccountId: true, linkedAt: true, updatedAt: true },
      orderBy: { provider: "asc" },
    });
  },

  list(userId: string) {
    return prisma.connectedAccount.findMany({
      where: { userId },
      select: { id: true, provider: true, scope: true, tokenExpiresAt: true, status: true, statusReason: true, statusUpdatedAt: true, linkedAt: true, updatedAt: true },
    });
  },

  async link(userId: string, provider: ConnectedProvider, data: { providerAccountId: string; accessTokenEnc?: string; refreshTokenEnc?: string; scope?: string; tokenExpiresAt?: Date }, ctx: { ipAddress?: string; userAgent?: string }) {
    const account = await linkConnectedAccount({
      userId,
      provider,
      providerAccountId: data.providerAccountId,
      createData: { userId, provider, ...data },
      updateData: { ...data },
    });
    await auditService.record("CONNECTED_ACCOUNT_LINKED", { userId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, metadata: { provider } });
    return account;
  },

  async unlink(userId: string, connectedAccountId: string, ctx: { ipAddress?: string; userAgent?: string }) {
    const account = await prisma.connectedAccount.findUnique({ where: { id: connectedAccountId } });
    if (!account || account.userId !== userId) throw AppError.notFound("Connected account not found");
    if (account.provider === ConnectedProvider.ZOOM) {
      try { await zoomService.revoke(userId, account.id); }
      catch (error) { console.warn("[Zoom unlink] Provider revocation failed; removing local credentials anyway.", error instanceof Error ? error.name : "unknown_error"); }
    }
    await prisma.connectedAccount.delete({ where: { id: connectedAccountId } });
    await auditService.record("CONNECTED_ACCOUNT_UNLINKED", { userId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent, metadata: { provider: account.provider } });
  },

  async createSpotifyAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureConfigured();
    const verifier = randomBase64Url(64);
    const state = randomBase64Url(32);
    await prisma.oAuthIntegrationState.create({ data: {
      provider: ConnectedProvider.SPOTIFY, stateHash: stateHash(state), userId, browserBindingHash, verifierEnc: encrypt(verifier), expiresAt: new Date(Date.now() + STATE_TTL_MS),
    } });
    const params = new URLSearchParams({
      response_type: "code", client_id: env.SPOTIFY_CLIENT_ID, redirect_uri: env.SPOTIFY_REDIRECT_URI,
      scope: SPOTIFY_SCOPES.join(" "), state, code_challenge_method: "S256", code_challenge: pkceChallenge(verifier),
    });
    return SPOTIFY_AUTHORIZE_URL + "?" + params.toString();
  },

  async handleSpotifyCallback(query: { code?: string; state?: string; error?: string }, req: Request) {
    ensureConfigured();
    if (query.error) {
      if (query.state) await prisma.oAuthIntegrationState.deleteMany({ where: { provider: ConnectedProvider.SPOTIFY, stateHash: stateHash(query.state) } });
      throw AppError.badRequest("Spotify authorization was cancelled", "SPOTIFY_ACCESS_DENIED");
    }
    if (!query.code || !query.state) throw AppError.badRequest("Spotify authorization response was incomplete", "SPOTIFY_CALLBACK_INVALID");
    const oauthState = await prisma.oAuthIntegrationState.findUnique({ where: { stateHash: stateHash(query.state) } });
    if (!oauthState || oauthState.provider !== ConnectedProvider.SPOTIFY || oauthState.usedAt || oauthState.expiresAt.getTime() <= Date.now()) {
      throw AppError.badRequest("Invalid or expired Spotify authorization state", "SPOTIFY_STATE_INVALID");
    }
    assertOAuthBrowserBinding(query.state, oauthState.browserBindingHash, req.headers.cookie);
    const claimed = await prisma.oAuthIntegrationState.updateMany({
      where: { id: oauthState.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() },
    });
    if (claimed.count !== 1) throw AppError.badRequest("Spotify authorization state has already been used", "SPOTIFY_STATE_REPLAYED");

    const verifier = decrypt(oauthState.verifierEnc);
    const basic = Buffer.from(env.SPOTIFY_CLIENT_ID + ":" + env.SPOTIFY_CLIENT_SECRET).toString("base64");
    let token: any;
    let profile: any;
    try {
      token = await spotifyRequest(SPOTIFY_TOKEN_URL, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + basic },
        body: new URLSearchParams({ grant_type: "authorization_code", code: query.code, redirect_uri: env.SPOTIFY_REDIRECT_URI, code_verifier: verifier }),
      });
      profile = await spotifyRequest(SPOTIFY_ME_URL, { headers: { Authorization: "Bearer " + token.access_token } });
    } catch (error) {
      throw error;
    }

    await linkConnectedAccount({
      userId: oauthState.userId,
      provider: ConnectedProvider.SPOTIFY,
      providerAccountId: profile.id,
      createData: { userId: oauthState.userId, provider: ConnectedProvider.SPOTIFY, providerAccountId: profile.id, accessTokenEnc: encrypt(token.access_token), refreshTokenEnc: token.refresh_token ? encrypt(token.refresh_token) : null, scope: token.scope || SPOTIFY_SCOPES.join(" "), tokenExpiresAt: new Date(Date.now() + Number(token.expires_in || 3600) * 1000) },
      updateData: { accessTokenEnc: encrypt(token.access_token), ...(token.refresh_token ? { refreshTokenEnc: encrypt(token.refresh_token) } : {}), scope: token.scope || SPOTIFY_SCOPES.join(" "), tokenExpiresAt: new Date(Date.now() + Number(token.expires_in || 3600) * 1000), status: "CONNECTED", statusReason: null, statusUpdatedAt: null },
    });
    await auditService.record("CONNECTED_ACCOUNT_LINKED", { userId: oauthState.userId, ipAddress: req.ip, userAgent: req.headers["user-agent"], metadata: { provider: "SPOTIFY", spotifyAccountId: profile.id } });
    return { status: "connected" as const };
  },

  async createGoogleCalendarAuthorizationUrl(userId: string, browserBindingHash: string, scopes: string[]) {
    ensureGoogleConfigured();
    const verifier = randomBase64Url(64);
    const state = randomBase64Url(32);
    await prisma.oAuthIntegrationState.create({ data: { provider: ConnectedProvider.GOOGLE, stateHash: stateHash(state), userId, browserBindingHash, verifierEnc: googleEncrypt(verifier), requestedScopes: Array.from(new Set(["openid", "email", "profile", ...scopes])), expiresAt: new Date(Date.now() + STATE_TTL_MS) } });
    const params = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: env.GOOGLE_REDIRECT_URI, response_type: "code", access_type: "offline", prompt: "consent", scope: Array.from(new Set(["openid", "email", "profile", ...scopes])).join(" "), state, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" });
    return GOOGLE_AUTHORIZE_URL + "?" + params.toString();
  },

  async createYouTubeMusicAuthorizationUrl(userId: string, browserBindingHash: string) {
    ensureGoogleConfigured();
    const verifier = randomBase64Url(64);
    const state = "ym_" + randomBase64Url(32);
    const scopes = ["openid", "email", "profile", "https://www.googleapis.com/auth/youtube.readonly"];
    await prisma.oAuthIntegrationState.create({ data: { provider: ConnectedProvider.YOUTUBE_MUSIC, stateHash: stateHash(state), userId, browserBindingHash, verifierEnc: googleEncrypt(verifier), requestedScopes: scopes, expiresAt: new Date(Date.now() + STATE_TTL_MS) } });
    const params = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: env.GOOGLE_REDIRECT_URI, response_type: "code", access_type: "offline", prompt: "consent", scope: scopes.join(" "), state, code_challenge: pkceChallenge(verifier), code_challenge_method: "S256" });
    return GOOGLE_AUTHORIZE_URL + "?" + params.toString();
  },

  async handleGoogleCalendarCallback(query: { code?: string; state?: string; error?: string }, req?: Request) {
    ensureGoogleConfigured();
    if (query.error) {
      if (query.state) await prisma.oAuthIntegrationState.deleteMany({ where: { stateHash: stateHash(query.state) } });
      throw AppError.badRequest("Google authorization was cancelled", "GOOGLE_ACCESS_DENIED");
    }
    if (!query.code || !query.state) throw AppError.badRequest("Google authorization response was incomplete", "GOOGLE_CALLBACK_INVALID");
    const oauthState = await prisma.oAuthIntegrationState.findUnique({ where: { stateHash: stateHash(query.state) } });
    const allowedProviders: ConnectedProvider[] = [ConnectedProvider.GOOGLE, ConnectedProvider.YOUTUBE_MUSIC];
    if (!oauthState || !allowedProviders.includes(oauthState.provider) || oauthState.usedAt || oauthState.expiresAt.getTime() <= Date.now()) throw AppError.badRequest("Invalid or expired Google authorization state", "GOOGLE_STATE_INVALID");
    assertOAuthBrowserBinding(query.state, oauthState.browserBindingHash, req?.headers.cookie);
    const claimed = await prisma.oAuthIntegrationState.updateMany({ where: { id: oauthState.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw AppError.badRequest("Google authorization state has already been used", "GOOGLE_STATE_REPLAYED");
    const verifier = googleDecrypt(oauthState.verifierEnc);
    const token = await googleRequest(GOOGLE_TOKEN_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, code: query.code, grant_type: "authorization_code", redirect_uri: env.GOOGLE_REDIRECT_URI, code_verifier: verifier }) });
    const profile = await googleRequest(GOOGLE_USERINFO_URL, { headers: { Authorization: "Bearer " + token.access_token } });
    if (!profile.sub) throw AppError.badRequest("Google did not return a stable account identifier", "GOOGLE_PROFILE_INVALID");

    const provider = oauthState.provider;
    if (provider === ConnectedProvider.GOOGLE) {
      const existingGoogle = await prisma.connectedAccount.findUnique({
        where: { provider_providerAccountId: { provider: ConnectedProvider.GOOGLE, providerAccountId: profile.sub } }
      });
      if (existingGoogle && existingGoogle.userId !== oauthState.userId) {
        throw AppError.conflict("This Google account is already connected to another MAX Account", "GOOGLE_ACCOUNT_ALREADY_LINKED");
      }
      await linkConnectedAccount({
        userId: oauthState.userId,
        provider: ConnectedProvider.GOOGLE,
        providerAccountId: profile.sub,
        createData: {
          userId: oauthState.userId,
          provider: ConnectedProvider.GOOGLE,
          providerAccountId: profile.sub,
          accessTokenEnc: googleEncrypt(token.access_token),
          refreshTokenEnc: token.refresh_token ? googleEncrypt(token.refresh_token) : null,
          scope: token.scope || (oauthState.requestedScopes.length ? oauthState.requestedScopes.join(" ") : GOOGLE_SCOPES.join(" ")),
          tokenExpiresAt: new Date(Date.now() + Number(token.expires_in || 3600) * 1000)
        },
        updateData: {
          accessTokenEnc: googleEncrypt(token.access_token),
          refreshTokenEnc: token.refresh_token ? googleEncrypt(token.refresh_token) : existingGoogle?.refreshTokenEnc ?? null,
          scope: token.scope || (oauthState.requestedScopes.length ? oauthState.requestedScopes.join(" ") : GOOGLE_SCOPES.join(" ")),
          tokenExpiresAt: new Date(Date.now() + Number(token.expires_in || 3600) * 1000),
          status: "CONNECTED",
          statusReason: null,
          statusUpdatedAt: null
        }
      });
      await auditService.record("CONNECTED_ACCOUNT_LINKED", { userId: oauthState.userId, ipAddress: req?.ip, userAgent: req?.headers["user-agent"], metadata: { provider: "GOOGLE", service: "google_services" } });
      return { status: "connected" as const, service: "google_services" as const };
    }

    const existing = await prisma.connectedAccount.findUnique({ where: { provider_providerAccountId: { provider: ConnectedProvider.YOUTUBE_MUSIC, providerAccountId: profile.sub } } });
    if (existing && existing.userId !== oauthState.userId) throw AppError.conflict("This Google account is already connected to another MAX Account for YouTube Music");
    const scopes = ["openid", "email", "profile", "https://www.googleapis.com/auth/youtube.readonly"];
    await linkConnectedAccount({
      userId: oauthState.userId,
      provider: ConnectedProvider.YOUTUBE_MUSIC,
      providerAccountId: profile.sub,
      createData: { userId: oauthState.userId, provider: ConnectedProvider.YOUTUBE_MUSIC, providerAccountId: profile.sub, accessTokenEnc: googleEncrypt(token.access_token), refreshTokenEnc: token.refresh_token ? googleEncrypt(token.refresh_token) : null, scope: token.scope || (oauthState.requestedScopes.length ? oauthState.requestedScopes.join(" ") : scopes.join(" ")), tokenExpiresAt: new Date(Date.now() + Number(token.expires_in || 3600) * 1000) },
      updateData: { accessTokenEnc: googleEncrypt(token.access_token), refreshTokenEnc: token.refresh_token ? googleEncrypt(token.refresh_token) : existing?.refreshTokenEnc ?? null, scope: token.scope || (oauthState.requestedScopes.length ? oauthState.requestedScopes.join(" ") : scopes.join(" ")), tokenExpiresAt: new Date(Date.now() + Number(token.expires_in || 3600) * 1000), status: "CONNECTED", statusReason: null, statusUpdatedAt: null },
    });
    await auditService.record("CONNECTED_ACCOUNT_LINKED", { userId: oauthState.userId, ipAddress: req?.ip, userAgent: req?.headers["user-agent"], metadata: { provider: "YOUTUBE_MUSIC", service: "youtube_music" } });
    return { status: "connected" as const, service: "youtube_music" as const };
  },

  async googleAccessToken(userId: string, requiredScopes: string[], forceRefresh = false, expectedAccessToken?: string) {
    ensureGoogleConfigured();
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user || user.status !== "ACTIVE") throw AppError.forbidden("This MAX Account is not active", "ACCOUNT_NOT_ACTIVE");
    const wantsYouTube = requiredScopes.includes("https://www.googleapis.com/auth/youtube.readonly");
    const account = wantsYouTube
      ? await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.YOUTUBE_MUSIC } }) || await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.GOOGLE } })
      : await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.GOOGLE } });
    if (!account?.accessTokenEnc) throw AppError.notFound("Google is not connected");
    if (account.status === "REAUTH_REQUIRED") {
      throw AppError.unauthorized("Google authorization needs attention. Please reconnect Google.", "GOOGLE_REAUTH_REQUIRED");
    }
    const granted = new Set((account.scope || "").split(/\s+/).filter(Boolean));
    const gmailModifyScope = "https://www.googleapis.com/auth/gmail.modify";
    const scopeGranted = (scope: string) => granted.has(scope) || (
      scope === "https://www.googleapis.com/auth/gmail.readonly" && granted.has(gmailModifyScope)
    );
    const missing = requiredScopes.filter((scope) => !scopeGranted(scope));
    if (missing.length) throw AppError.badRequest("Google access has not been granted for: " + missing.join(", "), "GOOGLE_SCOPE_REQUIRED", { missingScopes: missing });

    let accessToken = googleDecrypt(account.accessTokenEnc);
    if (forceRefresh || !account.tokenExpiresAt || account.tokenExpiresAt.getTime() <= Date.now() + 60_000) {
      await singleFlight("GOOGLE:" + account.provider + ":" + userId, async () => {
        const latest = await prisma.connectedAccount.findFirst({ where: { userId, provider: account.provider } });
        if (!latest?.accessTokenEnc) throw AppError.notFound("Google is not connected");
        if (expectedAccessToken && googleDecrypt(latest.accessTokenEnc) !== expectedAccessToken) return;
        if (!forceRefresh && latest.tokenExpiresAt && latest.tokenExpiresAt.getTime() > Date.now() + 60_000) return;
        if (!latest.refreshTokenEnc) {
          await prisma.connectedAccount.update({ where: { id: latest.id }, data: { status: "REAUTH_REQUIRED", statusReason: "refresh_token_missing", statusUpdatedAt: new Date() } });
          throw AppError.unauthorized("Google authorization expired. Please reconnect Google.", "GOOGLE_REAUTH_REQUIRED");
        }
        try {
          const refreshed = await googleRequest(GOOGLE_TOKEN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              client_id: env.GOOGLE_CLIENT_ID,
              client_secret: env.GOOGLE_CLIENT_SECRET,
              grant_type: "refresh_token",
              refresh_token: googleDecrypt(latest.refreshTokenEnc),
            }),
          });
          if (!refreshed?.access_token) throw AppError.badRequest("Google did not return a refreshed access token", "GOOGLE_REFRESH_INVALID");
          await prisma.connectedAccount.update({
            where: { id: latest.id },
            data: {
              accessTokenEnc: googleEncrypt(refreshed.access_token),
              ...(refreshed.refresh_token ? { refreshTokenEnc: googleEncrypt(refreshed.refresh_token) } : {}),
              tokenExpiresAt: new Date(Date.now() + Number(refreshed.expires_in || 3600) * 1000),
              status: "CONNECTED",
              statusReason: null,
              statusUpdatedAt: null,
            },
          });
        } catch (error) {
          if (isInvalidOAuthRefreshGrant(error)) {
            await prisma.connectedAccount.update({ where: { id: latest.id }, data: { status: "REAUTH_REQUIRED", statusReason: "refresh_token_invalid", statusUpdatedAt: new Date() } });
            throw AppError.unauthorized("Google authorization expired. Please reconnect Google.", "GOOGLE_REAUTH_REQUIRED");
          }
          throw error;
        }
      });
      const refreshedAccount = await prisma.connectedAccount.findFirst({ where: { userId, provider: account.provider } });
      if (!refreshedAccount?.accessTokenEnc) throw AppError.notFound("Google is not connected");
      accessToken = googleDecrypt(refreshedAccount.accessTokenEnc);
    }
    return accessToken;
  },

  async googleApiRequest(userId: string, baseUrl: string, path: string, requiredScopes: string[], init: RequestInit = {}) {
    let accessToken = await this.googleAccessToken(userId, requiredScopes);
    const send = (token: string) => googleRequest(baseUrl + path, {
      ...init,
      headers: { ...(init.headers || {}), Authorization: "Bearer " + token, Accept: "application/json" },
    });
    try {
      return await send(accessToken);
    } catch (error) {
      if (!(error instanceof AppError) || (error.details as { status?: number } | undefined)?.status !== 401) throw error;
      accessToken = await this.googleAccessToken(userId, requiredScopes, true, accessToken);
      return send(accessToken);
    }
  },

  async googleCalendarRequest(userId: string, path: string, init: RequestInit = {}) {
    return this.googleApiRequest(
      userId,
      "https://www.googleapis.com/calendar/v3",
      path,
      ["https://www.googleapis.com/auth/calendar.events"],
      init,
    );
  },

  async listGoogleCalendars(userId: string) {
    ensureGoogleConfigured();
    const account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.GOOGLE } });
    if (!account?.accessTokenEnc) throw AppError.notFound("Google Calendar is not connected");
    const calendarListScope = "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
    if (!account.scope?.split(/\s+/).includes(calendarListScope)) {
      return {
        items: [{ id: "primary", summary: "Primary calendar", primary: true }],
        nextPageToken: null,
      };
    }
    return this.googleCalendarRequest(userId, "/users/me/calendarList");
  },

  async listGoogleCalendarEvents(userId: string, options: { calendarId?: string; timeMin?: string; timeMax?: string; maxResults?: number; pageToken?: string } = {}) {
    const params = new URLSearchParams();
    params.set("singleEvents", "true");
    params.set("orderBy", "startTime");
    if (options.timeMin) params.set("timeMin", options.timeMin);
    if (options.timeMax) params.set("timeMax", options.timeMax);
    if (options.maxResults) params.set("maxResults", String(Math.min(Math.max(options.maxResults, 1), 250)));
    if (options.pageToken) params.set("pageToken", options.pageToken);
    return this.googleCalendarRequest(userId, "/calendars/" + encodeURIComponent(options.calendarId || "primary") + "/events?" + params.toString());
  },

  async getGoogleCalendarEvent(userId: string, eventId: string, calendarId = "primary") {
    if (!eventId.trim()) throw AppError.badRequest("Calendar event ID is required", "GOOGLE_CALENDAR_EVENT_ID_REQUIRED");
    return this.googleCalendarRequest(userId, "/calendars/" + encodeURIComponent(calendarId) + "/events/" + encodeURIComponent(eventId));
  },

  async createGoogleCalendarEvent(userId: string, event: Record<string, unknown>, calendarId = "primary") {
    return this.googleCalendarRequest(userId, "/calendars/" + encodeURIComponent(calendarId) + "/events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });
  },

  async updateGoogleCalendarEvent(userId: string, eventId: string, event: Record<string, unknown>, calendarId = "primary") {
    return this.googleCalendarRequest(userId, "/calendars/" + encodeURIComponent(calendarId) + "/events/" + encodeURIComponent(eventId), {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(event),
    });
  },

  async deleteGoogleCalendarEvent(userId: string, eventId: string, calendarId = "primary") {
    await this.googleCalendarRequest(userId, "/calendars/" + encodeURIComponent(calendarId) + "/events/" + encodeURIComponent(eventId), { method: "DELETE" });
    return { status: "deleted" as const };
  },

  async listGoogleDriveFiles(userId: string, options: { q?: string; pageSize?: number; pageToken?: string; orderBy?: string } = {}) {
    const params = new URLSearchParams();
    params.set("fields", "nextPageToken,files(id,name,mimeType,webViewLink,createdTime,modifiedTime,size,parents,trashed)");
    params.set("pageSize", String(Math.min(Math.max(options.pageSize || 50, 1), 100)));
    if (options.q) params.set("q", options.q);
    if (options.pageToken) params.set("pageToken", options.pageToken);
    if (options.orderBy) params.set("orderBy", options.orderBy);
    return this.googleApiRequest(userId, "https://www.googleapis.com/drive/v3", "/files?" + params.toString(), ["https://www.googleapis.com/auth/drive"]);
  },

  async getGoogleDriveFile(userId: string, fileId: string, download = false) {
    if (!fileId.trim()) throw AppError.badRequest("Drive file ID is required", "GOOGLE_DRIVE_FILE_ID_REQUIRED");
    const params = new URLSearchParams({ fields: "id,name,mimeType,webViewLink,createdTime,modifiedTime,size,parents,trashed" });
    if (download) params.set("alt", "media");
    return this.googleApiRequest(userId, "https://www.googleapis.com/drive/v3", "/files/" + encodeURIComponent(fileId) + "?" + params.toString(), ["https://www.googleapis.com/auth/drive"]);
  },

  async createGoogleDriveFile(userId: string, metadata: Record<string, unknown>) {
    return this.googleApiRequest(userId, "https://www.googleapis.com/drive/v3", "/files", ["https://www.googleapis.com/auth/drive"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metadata),
    });
  },

  async updateGoogleDriveFile(userId: string, fileId: string, metadata: Record<string, unknown>) {
    if (!fileId.trim()) throw AppError.badRequest("Drive file ID is required", "GOOGLE_DRIVE_FILE_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://www.googleapis.com/drive/v3", "/files/" + encodeURIComponent(fileId), ["https://www.googleapis.com/auth/drive"], {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(metadata),
    });
  },

  async deleteGoogleDriveFile(userId: string, fileId: string) {
    if (!fileId.trim()) throw AppError.badRequest("Drive file ID is required", "GOOGLE_DRIVE_FILE_ID_REQUIRED");
    await this.googleApiRequest(userId, "https://www.googleapis.com/drive/v3", "/files/" + encodeURIComponent(fileId), ["https://www.googleapis.com/auth/drive"], { method: "DELETE" });
    return { status: "deleted" as const };
  },

  async uploadGoogleDriveBinary(userId: string, input: { name: string; mimeType: string; content: Buffer; parentId?: string }) {
    const name = input.name.trim().replace(/[\\/\\\\]/g, "_").slice(0, 240);
    const mimeType = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(input.mimeType) ? input.mimeType : "application/octet-stream";
    if (!name || !input.content.length || input.content.length > 25 * 1024 * 1024) {
      throw AppError.badRequest("A filename and file content up to 25 MB are required", "GOOGLE_DRIVE_UPLOAD_INVALID");
    }
    const boundary = "max-drive-" + crypto.randomBytes(18).toString("hex");
    const metadata: Record<string, unknown> = { name, mimeType };
    if (input.parentId) metadata.parents = [input.parentId];
    const prefix = Buffer.from("--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + JSON.stringify(metadata) + "\r\n--" + boundary + "\r\nContent-Type: " + mimeType + "\r\n\r\n");
    const suffix = Buffer.from("\r\n--" + boundary + "--");
    const body = Buffer.concat([prefix, input.content, suffix]);
    return this.googleApiRequest(userId, "https://www.googleapis.com/upload/drive/v3", "/files?uploadType=multipart&fields=id,name,mimeType,size,parents,createdTime,modifiedTime", ["https://www.googleapis.com/auth/drive"], {
      method: "POST",
      headers: { "Content-Type": "multipart/related; boundary=" + boundary },
      body,
    });
  },

  async downloadGoogleDriveBinary(userId: string, fileId: string) {
    if (!fileId.trim()) throw AppError.badRequest("Drive file ID is required", "GOOGLE_DRIVE_FILE_ID_REQUIRED");
    const metadata = await this.getGoogleDriveFile(userId, fileId, false);
    const request = async (token: string) => fetch("https://www.googleapis.com/drive/v3/files/" + encodeURIComponent(fileId) + "?alt=media", {
      headers: { Authorization: "Bearer " + token },
      signal: AbortSignal.timeout(30000),
    });
    let token = await this.googleAccessToken(userId, ["https://www.googleapis.com/auth/drive"]);
    let response = await request(token);
    if (response.status === 401) {
      token = await this.googleAccessToken(userId, ["https://www.googleapis.com/auth/drive"], true, token);
      response = await request(token);
    }
    if (!response.ok) {
      throw AppError.badRequest("Google Drive could not download this file", "GOOGLE_DRIVE_DOWNLOAD_FAILED", { status: response.status });
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 25 * 1024 * 1024) throw AppError.badRequest("This file exceeds the 25 MB MAX storage limit", "GOOGLE_DRIVE_FILE_TOO_LARGE");
    return { name: metadata?.name || "file", mimeType: metadata?.mimeType || "application/octet-stream", parents: metadata?.parents || [], size: bytes.length, contentBase64: bytes.toString("base64") };
  },

  async createGoogleDoc(userId: string, title: string) {
    const normalizedTitle = title.trim().slice(0, 200);
    if (!normalizedTitle) throw AppError.badRequest("Google Docs document title is required", "GOOGLE_DOC_TITLE_REQUIRED");
    return this.googleApiRequest(userId, "https://docs.googleapis.com/v1", "/documents", ["https://www.googleapis.com/auth/documents"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: normalizedTitle }),
    });
  },

  async getGoogleDoc(userId: string, documentId: string) {
    if (!documentId.trim()) throw AppError.badRequest("Google Docs document ID is required", "GOOGLE_DOC_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://docs.googleapis.com/v1", "/documents/" + encodeURIComponent(documentId), ["https://www.googleapis.com/auth/documents"]);
  },

  async updateGoogleDoc(userId: string, documentId: string, requests: unknown[]) {
    if (!documentId.trim()) throw AppError.badRequest("Google Docs document ID is required", "GOOGLE_DOC_ID_REQUIRED");
    if (!Array.isArray(requests) || requests.length < 1 || requests.length > 1000) throw AppError.badRequest("Google Docs update requires between 1 and 1000 requests", "GOOGLE_DOC_REQUESTS_INVALID");
    return this.googleApiRequest(userId, "https://docs.googleapis.com/v1", "/documents/" + encodeURIComponent(documentId) + ":batchUpdate", ["https://www.googleapis.com/auth/documents"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests }),
    });
  },

  async getGoogleSheet(userId: string, spreadsheetId: string, range?: string) {
    if (!spreadsheetId.trim()) throw AppError.badRequest("Google Sheets spreadsheet ID is required", "GOOGLE_SHEET_ID_REQUIRED");
    const path = "/v4/spreadsheets/" + encodeURIComponent(spreadsheetId) + (range ? "?range=" + encodeURIComponent(range) : "");
    return this.googleApiRequest(userId, "https://sheets.googleapis.com", path, ["https://www.googleapis.com/auth/drive"]);
  },

  async updateGoogleSheet(userId: string, spreadsheetId: string, range: string, values: unknown[][], valueInputOption = "USER_ENTERED") {
    if (!spreadsheetId.trim() || !range.trim()) throw AppError.badRequest("Spreadsheet ID and range are required", "GOOGLE_SHEET_INPUT_REQUIRED");
    const path = "/v4/spreadsheets/" + encodeURIComponent(spreadsheetId) + "/values/" + encodeURIComponent(range) + "?valueInputOption=" + encodeURIComponent(valueInputOption);
    return this.googleApiRequest(userId, "https://sheets.googleapis.com", path, ["https://www.googleapis.com/auth/drive"], {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ values }),
    });
  },

  async getGoogleSlides(userId: string, presentationId: string) {
    if (!presentationId.trim()) throw AppError.badRequest("Google Slides presentation ID is required", "GOOGLE_SLIDES_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://slides.googleapis.com", "/v1/presentations/" + encodeURIComponent(presentationId), ["https://www.googleapis.com/auth/drive"]);
  },

  async updateGoogleSlides(userId: string, presentationId: string, requests: unknown[]) {
    if (!presentationId.trim()) throw AppError.badRequest("Google Slides presentation ID is required", "GOOGLE_SLIDES_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://slides.googleapis.com", "/v1/presentations/" + encodeURIComponent(presentationId) + ":batchUpdate", ["https://www.googleapis.com/auth/drive"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requests }),
    });
  },

  async listGmailMessages(userId: string, options: { q?: string; maxResults?: number; pageToken?: string } = {}) {
    const params = new URLSearchParams();
    if (options.q) params.set("q", options.q);
    if (options.maxResults) params.set("maxResults", String(Math.min(Math.max(options.maxResults, 1), 100)));
    if (options.pageToken) params.set("pageToken", options.pageToken);
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/messages?" + params.toString(), ["https://www.googleapis.com/auth/gmail.readonly"]);
  },

  async getGmailMessage(userId: string, messageId: string, format = "full") {
    if (!messageId.trim()) throw AppError.badRequest("Gmail message ID is required", "GMAIL_MESSAGE_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/messages/" + encodeURIComponent(messageId) + "?format=" + encodeURIComponent(format), ["https://www.googleapis.com/auth/gmail.readonly"]);
  },

  async listGmailDrafts(userId: string, options: { q?: string; maxResults?: number; pageToken?: string } = {}) {
    const params = new URLSearchParams();
    if (options.q) params.set("q", options.q);
    if (options.maxResults) params.set("maxResults", String(Math.min(Math.max(options.maxResults, 1), 100)));
    if (options.pageToken) params.set("pageToken", options.pageToken);
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/drafts?" + params.toString(), ["https://www.googleapis.com/auth/gmail.modify"]);
  },

  async getGmailDraft(userId: string, draftId: string, format = "full") {
    if (!draftId.trim()) throw AppError.badRequest("Gmail draft ID is required", "GMAIL_DRAFT_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/drafts/" + encodeURIComponent(draftId) + "?format=" + encodeURIComponent(format), ["https://www.googleapis.com/auth/gmail.modify"]);
  },

  async createGmailDraft(userId: string, raw: string, threadId?: string) {
    if (!raw.trim()) throw AppError.badRequest("Gmail raw draft message is required", "GMAIL_RAW_REQUIRED");
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/drafts", ["https://www.googleapis.com/auth/gmail.modify"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: { raw, ...(threadId ? { threadId } : {}) } }),
    });
  },

  async updateGmailDraft(userId: string, draftId: string, raw: string, threadId?: string) {
    if (!draftId.trim()) throw AppError.badRequest("Gmail draft ID is required", "GMAIL_DRAFT_ID_REQUIRED");
    if (!raw.trim()) throw AppError.badRequest("Gmail raw draft message is required", "GMAIL_RAW_REQUIRED");
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/drafts/" + encodeURIComponent(draftId), ["https://www.googleapis.com/auth/gmail.modify"], {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: draftId, message: { raw, ...(threadId ? { threadId } : {}) } }),
    });
  },

  async sendGmailDraft(userId: string, draftId: string) {
    if (!draftId.trim()) throw AppError.badRequest("Gmail draft ID is required", "GMAIL_DRAFT_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/drafts/send", ["https://www.googleapis.com/auth/gmail.modify"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: draftId }),
    });
  },

  async deleteGmailDraft(userId: string, draftId: string) {
    if (!draftId.trim()) throw AppError.badRequest("Gmail draft ID is required", "GMAIL_DRAFT_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/drafts/" + encodeURIComponent(draftId), ["https://www.googleapis.com/auth/gmail.modify"], {
      method: "DELETE",
    });
  },

  async sendGmailMessage(userId: string, raw: string) {
    if (!raw.trim()) throw AppError.badRequest("Gmail raw message is required", "GMAIL_RAW_REQUIRED");
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/messages/send", ["https://www.googleapis.com/auth/gmail.modify"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ raw }),
    });
  },

  async modifyGmailMessage(userId: string, messageId: string, addLabelIds: string[] = [], removeLabelIds: string[] = []) {
    if (!messageId.trim()) throw AppError.badRequest("Gmail message ID is required", "GMAIL_MESSAGE_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://gmail.googleapis.com", "/gmail/v1/users/me/messages/" + encodeURIComponent(messageId) + "/modify", ["https://www.googleapis.com/auth/gmail.modify"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ addLabelIds, removeLabelIds }),
    });
  },

  async listGoogleTaskLists(userId: string) {
    return this.googleApiRequest(userId, "https://tasks.googleapis.com", "/tasks/v1/users/@me/lists", ["https://www.googleapis.com/auth/tasks"]);
  },

  async listGoogleTasks(userId: string, taskListId = "@default") {
    return this.googleApiRequest(userId, "https://tasks.googleapis.com", "/tasks/v1/lists/" + encodeURIComponent(taskListId) + "/tasks", ["https://www.googleapis.com/auth/tasks"]);
  },

  async createGoogleTask(userId: string, task: Record<string, unknown>, taskListId = "@default") {
    return this.googleApiRequest(userId, "https://tasks.googleapis.com", "/tasks/v1/lists/" + encodeURIComponent(taskListId) + "/tasks", ["https://www.googleapis.com/auth/tasks"], {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(task),
    });
  },

  async updateGoogleTask(userId: string, taskId: string, task: Record<string, unknown>, taskListId = "@default") {
    if (!taskId.trim()) throw AppError.badRequest("Google Task ID is required", "GOOGLE_TASK_ID_REQUIRED");
    return this.googleApiRequest(userId, "https://tasks.googleapis.com", "/tasks/v1/lists/" + encodeURIComponent(taskListId) + "/tasks/" + encodeURIComponent(taskId), ["https://www.googleapis.com/auth/tasks"], {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(task),
    });
  },

  async deleteGoogleTask(userId: string, taskId: string, taskListId = "@default") {
    if (!taskId.trim()) throw AppError.badRequest("Google Task ID is required", "GOOGLE_TASK_ID_REQUIRED");
    await this.googleApiRequest(userId, "https://tasks.googleapis.com", "/tasks/v1/lists/" + encodeURIComponent(taskListId) + "/tasks/" + encodeURIComponent(taskId), ["https://www.googleapis.com/auth/tasks"], { method: "DELETE" });
    return { status: "deleted" as const };
  },

  async listGoogleContacts(userId: string, pageSize = 100, pageToken?: string) {
    const params = new URLSearchParams({ pageSize: String(Math.min(Math.max(pageSize, 1), 1000)), personFields: "names,emailAddresses,phoneNumbers,organizations" });
    if (pageToken) params.set("pageToken", pageToken);
    return this.googleApiRequest(userId, "https://people.googleapis.com", "/v1/people/me/connections?" + params.toString(), ["https://www.googleapis.com/auth/contacts.readonly"]);
  },
  async searchGoogleContacts(userId: string, query: string, pageSize = 30) {
    const normalizedQuery = query.trim().slice(0, 200);
    if (!normalizedQuery) throw AppError.badRequest("A Google Contacts search query is required", "GOOGLE_CONTACTS_QUERY_REQUIRED");
    const params = new URLSearchParams({ query: normalizedQuery, pageSize: String(Math.min(Math.max(pageSize, 1), 30)), readMask: "names,emailAddresses,phoneNumbers,organizations" });
    return this.googleApiRequest(userId, "https://people.googleapis.com", "/v1/people:searchContacts?" + params.toString(), ["https://www.googleapis.com/auth/contacts.readonly"]);
  },
  async getGoogleContact(userId: string, resourceName: string) {
    if (!resourceName.trim() || !/^people\/[A-Za-z0-9_-]+$/.test(resourceName)) throw AppError.badRequest("A valid Google contact resource name is required", "GOOGLE_CONTACT_RESOURCE_REQUIRED");
    const params = new URLSearchParams({ personFields: "names,emailAddresses,phoneNumbers,organizations,metadata" });
    return this.googleApiRequest(userId, "https://people.googleapis.com", "/v1/" + encodeURIComponent(resourceName) + "?" + params.toString(), ["https://www.googleapis.com/auth/contacts.readonly"]);
  },
  async createGoogleContact(userId: string, person: Record<string, unknown>) {
    const params = new URLSearchParams({ personFields: "names,emailAddresses,phoneNumbers,organizations" });
    return this.googleApiRequest(userId, "https://people.googleapis.com", "/v1/people:createContact?" + params.toString(), ["https://www.googleapis.com/auth/contacts"], { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(person) });
  },
  async updateGoogleContact(userId: string, resourceName: string, person: Record<string, unknown>, updatePersonFields: string) {
    if (!resourceName.trim() || !/^people\/[A-Za-z0-9_-]+$/.test(resourceName)) throw AppError.badRequest("A valid Google contact resource name is required", "GOOGLE_CONTACT_RESOURCE_REQUIRED");
    if (!person.etag || typeof person.etag !== "string") throw AppError.badRequest("The latest contact etag is required to update a Google Contact", "GOOGLE_CONTACT_ETAG_REQUIRED");
    const allowed = new Set(["names", "emailAddresses", "phoneNumbers", "organizations", "addresses", "birthdays", "biographies", "urls", "userDefined"]);
    const fields = updatePersonFields.split(",").map(field => field.trim()).filter(field => allowed.has(field));
    if (!fields.length) throw AppError.badRequest("Choose at least one supported contact field to update", "GOOGLE_CONTACT_FIELDS_REQUIRED");
    const params = new URLSearchParams({ updatePersonFields: fields.join(","), personFields: "names,emailAddresses,phoneNumbers,organizations,metadata" });
    return this.googleApiRequest(userId, "https://people.googleapis.com", "/v1/" + encodeURIComponent(resourceName) + ":updateContact?" + params.toString(), ["https://www.googleapis.com/auth/contacts"], { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(person) });
  },
  async deleteGoogleContact(userId: string, resourceName: string) {
    if (!resourceName.trim() || !/^people\/[A-Za-z0-9_-]+$/.test(resourceName)) throw AppError.badRequest("A valid Google contact resource name is required", "GOOGLE_CONTACT_RESOURCE_REQUIRED");
    await this.googleApiRequest(userId, "https://people.googleapis.com", "/v1/" + encodeURIComponent(resourceName) + ":deleteContact", ["https://www.googleapis.com/auth/contacts"]);
    return { status: "deleted" as const };
  },

  async listGoogleYouTubeChannels(userId: string) {
    const params = new URLSearchParams({ part: "snippet,contentDetails,statistics", mine: "true" });
    return this.googleApiRequest(userId, "https://www.googleapis.com/youtube/v3", "/channels?" + params.toString(), ["https://www.googleapis.com/auth/youtube.readonly"]);
  },

  async listGoogleYouTubeSubscriptions(userId: string, options: { maxResults?: number; pageToken?: string } = {}) {
    const params = new URLSearchParams({
      part: "snippet,contentDetails",
      mine: "true",
      maxResults: String(Math.min(Math.max(options.maxResults || 50, 1), 50)),
    });
    if (options.pageToken) params.set("pageToken", options.pageToken);
    return this.googleApiRequest(userId, "https://www.googleapis.com/youtube/v3", "/subscriptions?" + params.toString(), ["https://www.googleapis.com/auth/youtube.readonly"]);
  },

  async searchGoogleYouTube(userId: string, query: string, options: { type?: "video" | "channel" | "playlist"; maxResults?: number; pageToken?: string } = {}) {
    if (!query.trim()) throw AppError.badRequest("YouTube search query is required", "YOUTUBE_SEARCH_QUERY_REQUIRED");
    const params = new URLSearchParams({
      part: "snippet",
      q: query.trim(),
      type: options.type || "video",
      maxResults: String(Math.min(Math.max(options.maxResults || 10, 1), 50)),
    });
    if (options.pageToken) params.set("pageToken", options.pageToken);
    return this.googleApiRequest(userId, "https://www.googleapis.com/youtube/v3", "/search?" + params.toString(), ["https://www.googleapis.com/auth/youtube.readonly"]);
  },

  async getGoogleYouTubeVideos(userId: string, videoIds: string) {
    const ids = videoIds.split(",").map((id) => id.trim()).filter(Boolean).slice(0, 50);
    if (!ids.length) throw AppError.badRequest("At least one YouTube video ID is required", "YOUTUBE_VIDEO_IDS_REQUIRED");
    const params = new URLSearchParams({ part: "snippet,contentDetails,statistics", id: ids.join(",") });
    return this.googleApiRequest(userId, "https://www.googleapis.com/youtube/v3", "/videos?" + params.toString(), ["https://www.googleapis.com/auth/youtube.readonly"]);
  },

  async searchYouTubeMusic(userId: string, query: string, options: { maxResults?: number; pageToken?: string } = {}) {
    if (!query.trim()) throw AppError.badRequest("A YouTube Music search query is required", "YOUTUBE_MUSIC_QUERY_REQUIRED");
    const params = new URLSearchParams({
      part: "snippet",
      q: query.trim().slice(0, 200),
      type: "video",
      videoCategoryId: "10",
      maxResults: String(Math.min(Math.max(options.maxResults || 15, 1), 50)),
    });
    if (options.pageToken) params.set("pageToken", options.pageToken);
    return this.googleApiRequest(userId, "https://www.googleapis.com/youtube/v3", "/search?" + params.toString(), ["https://www.googleapis.com/auth/youtube.readonly"]);
  },

  async researchYouTubeCreator(userId: string, query: string, options: { maxResults?: number } = {}) {
    const normalizedQuery = query.trim().slice(0, 200);
    if (!normalizedQuery) throw AppError.badRequest("A YouTube creator name is required", "YOUTUBE_CREATOR_QUERY_REQUIRED");

    const searchParams = new URLSearchParams({
      part: "snippet",
      q: normalizedQuery,
      type: "channel",
      maxResults: String(Math.min(Math.max(options.maxResults || 5, 1), 10)),
    });
    const search = await this.googleApiRequest(
      userId,
      "https://www.googleapis.com/youtube/v3",
      "/search?" + searchParams.toString(),
      ["https://www.googleapis.com/auth/youtube.readonly"],
    );
    const candidates = (search.items || [])
      .filter((item: any) => item?.id?.channelId)
      .map((item: any) => ({
        channelId: item.id.channelId,
        title: item.snippet?.title || "Unknown channel",
        description: item.snippet?.description || "",
        thumbnail: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.default?.url || "",
        channelUrl: "https://www.youtube.com/channel/" + encodeURIComponent(item.id.channelId),
      }));
    if (!candidates.length) return { query: normalizedQuery, candidates: [], channel: null, uploads: [] };

    // Prefer an exact channel-title match; otherwise return candidates so the
    // client can avoid silently attributing another creator's uploads.
    const norm = (value: string) => value.toLocaleLowerCase().replace(/[^a-z0-9]/g, "");
    const queryKey = norm(normalizedQuery);
    const exact = candidates.find((candidate: any) => norm(candidate.title) === queryKey);
    const closeMatch = exact || candidates.find((candidate: any) => {
      const titleKey = norm(candidate.title);
      return titleKey.length >= 4 && (queryKey.includes(titleKey) || titleKey.includes(queryKey));
    });
    // Only auto-resolve a unique close match. Ambiguous results are returned
    // to the client for clarification instead of attributing the wrong channel.
    const selected = exact || (candidates.filter((candidate: any) => {
      const titleKey = norm(candidate.title);
      return titleKey.length >= 4 && (queryKey.includes(titleKey) || titleKey.includes(queryKey));
    }).length === 1 ? closeMatch : null);
    if (!selected) return { query: normalizedQuery, candidates, channel: null, uploads: [] };

    const channelsParams = new URLSearchParams({
      part: "snippet,contentDetails",
      id: selected.channelId,
      maxResults: "1",
    });
    const channelResponse = await this.googleApiRequest(
      userId,
      "https://www.googleapis.com/youtube/v3",
      "/channels?" + channelsParams.toString(),
      ["https://www.googleapis.com/auth/youtube.readonly"],
    );
    const channel = channelResponse.items?.[0];
    const uploadsPlaylistId = channel?.contentDetails?.relatedPlaylists?.uploads;
    if (!uploadsPlaylistId) return { query: normalizedQuery, candidates, channel: selected, uploads: [] };

    const uploadsParams = new URLSearchParams({
      part: "snippet,contentDetails",
      playlistId: uploadsPlaylistId,
      maxResults: String(Math.min(Math.max(options.maxResults || 5, 1), 10)),
    });
    const uploadsResponse = await this.googleApiRequest(
      userId,
      "https://www.googleapis.com/youtube/v3",
      "/playlistItems?" + uploadsParams.toString(),
      ["https://www.googleapis.com/auth/youtube.readonly"],
    );
    const uploads = (uploadsResponse.items || []).map((item: any) => ({
      videoId: item.contentDetails?.videoId || item.snippet?.resourceId?.videoId || "",
      title: item.snippet?.title || "Untitled video",
      description: item.snippet?.description || "",
      publishedAt: item.contentDetails?.videoPublishedAt || item.snippet?.publishedAt || null,
      thumbnail: item.snippet?.thumbnails?.high?.url || item.snippet?.thumbnails?.medium?.url || item.snippet?.thumbnails?.default?.url || "",
      videoUrl: item.contentDetails?.videoId ? "https://www.youtube.com/watch?v=" + encodeURIComponent(item.contentDetails.videoId) : "",
    })).filter((item: any) => /^[A-Za-z0-9_-]{11}$/.test(item.videoId));

    return {
      query: normalizedQuery,
      candidates,
      channel: {
        ...selected,
        title: channel?.snippet?.title || selected.title,
        description: channel?.snippet?.description || selected.description,
        customUrl: channel?.snippet?.customUrl || null,
      },
      uploads,
    };
  },

  async listYouTubeMusicPlaylists(userId: string, options: { maxResults?: number; pageToken?: string } = {}) {
    const params = new URLSearchParams({
      part: "snippet,contentDetails,status",
      mine: "true",
      maxResults: String(Math.min(Math.max(options.maxResults || 25, 1), 50)),
    });
    if (options.pageToken) params.set("pageToken", options.pageToken);
    return this.googleApiRequest(userId, "https://www.googleapis.com/youtube/v3", "/playlists?" + params.toString(), ["https://www.googleapis.com/auth/youtube.readonly"]);
  },

  async listYouTubeMusicPlaylistItems(userId: string, playlistId: string, options: { maxResults?: number; pageToken?: string } = {}) {
    if (!playlistId.trim()) throw AppError.badRequest("A YouTube Music playlist ID is required", "YOUTUBE_MUSIC_PLAYLIST_ID_REQUIRED");
    const params = new URLSearchParams({
      part: "snippet,contentDetails",
      playlistId: playlistId.trim(),
      maxResults: String(Math.min(Math.max(options.maxResults || 25, 1), 50)),
    });
    if (options.pageToken) params.set("pageToken", options.pageToken);
    return this.googleApiRequest(userId, "https://www.googleapis.com/youtube/v3", "/playlistItems?" + params.toString(), ["https://www.googleapis.com/auth/youtube.readonly"]);
  },

  async listYouTubeMusicLikedSongs(userId: string, options: { maxResults?: number; pageToken?: string } = {}) {
    return this.listYouTubeMusicPlaylistItems(userId, "LL", options);
  },

  async spotifyAccessToken(userId: string) {
    ensureConfigured();
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { status: true } });
    if (!user || user.status !== "ACTIVE") throw AppError.forbidden("This MAX Account is not active", "ACCOUNT_NOT_ACTIVE");
    let account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.SPOTIFY } });
    if (!account?.accessTokenEnc) throw AppError.notFound("Spotify is not connected");
    if (account.status === "REAUTH_REQUIRED") {
      throw AppError.unauthorized("Your Spotify connection needs to be authorised again.", "SPOTIFY_REAUTH_REQUIRED");
    }
    if (!account.tokenExpiresAt || account.tokenExpiresAt.getTime() - Date.now() < 60_000) {
      await this.refreshSpotify(userId, false);
      account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.SPOTIFY } });
    }
    if (!account?.accessTokenEnc) throw AppError.notFound("Spotify is not connected");
    return decrypt(account.accessTokenEnc);
  },

  async spotifyApiRequest(userId: string, path: string, init: RequestInit = {}) {
    const requestWithToken = (accessToken: string) => fetch("https://api.spotify.com/v1" + path, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(10_000),
      headers: { Accept: "application/json", ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}), Authorization: "Bearer " + accessToken },
    });

    let accessToken = await this.spotifyAccessToken(userId);
    let response = await requestWithToken(accessToken);

    // Spotify may invalidate an access token before its recorded expiry. Refresh once
    // on 401, then retry the same request; never loop or replay more than once.
    if (response.status === 401) {
      await this.refreshSpotify(userId, true, accessToken);
      accessToken = await this.spotifyAccessToken(userId);
      response = await requestWithToken(accessToken);
    }

    const body: any = await response.json().catch(() => ({}));
    if (!response.ok) throw AppError.badRequest(body?.error?.message || "Spotify request failed", "SPOTIFY_REQUEST_FAILED", { status: response.status });
    return body;
  },

  async spotifyMe(userId: string) {
    return this.spotifyApiRequest(userId, "/me");
  },
  async spotifySearch(userId: string, query: string, options: { type?: string; limit?: number; offset?: number } = {}) {
    const q = query.trim();
    if (!q) throw AppError.badRequest("A Spotify search query is required", "SPOTIFY_QUERY_REQUIRED");
    const type = (options.type || "track").split(",").map((item) => item.trim()).filter((item) => ["track", "album", "artist", "playlist", "show", "episode"].includes(item)).join(",");
    if (!type) throw AppError.badRequest("A supported Spotify search type is required", "SPOTIFY_SEARCH_TYPE_INVALID");
    const params = new URLSearchParams({
      q: q.slice(0, 200),
      type,
      limit: String(Math.min(Math.max(options.limit || 20, 1), 50)),
      offset: String(Math.max(options.offset || 0, 0))
    });
    return this.spotifyApiRequest(userId, "/search?" + params.toString());
  },


  async spotifySavedTracks(userId: string, limit = 20, offset = 0) {
    const params = new URLSearchParams({
      limit: String(Math.min(Math.max(limit, 1), 50)),
      offset: String(Math.max(offset, 0)),
    });
    return this.spotifyApiRequest(userId, "/me/tracks?" + params.toString());
  },

  async spotifyPlaylists(userId: string, limit = 20, offset = 0) {
    const params = new URLSearchParams({
      limit: String(Math.min(Math.max(limit, 1), 50)),
      offset: String(Math.max(offset, 0)),
    });
    return this.spotifyApiRequest(userId, "/me/playlists?" + params.toString());
  },

  async spotifyTopArtists(userId: string, options: { timeRange?: "short_term" | "medium_term" | "long_term"; limit?: number; offset?: number } = {}) {
    const params = new URLSearchParams({ limit: String(Math.min(Math.max(options.limit || 20, 1), 50)), time_range: options.timeRange || "medium_term", offset: String(Math.max(options.offset || 0, 0)) });
    return this.spotifyApiRequest(userId, "/me/top/artists?" + params.toString());
  },

  async spotifyTopTracks(userId: string, options: { timeRange?: "short_term" | "medium_term" | "long_term"; limit?: number; offset?: number } = {}) {
    const params = new URLSearchParams({ limit: String(Math.min(Math.max(options.limit || 20, 1), 50)), time_range: options.timeRange || "medium_term", offset: String(Math.max(options.offset || 0, 0)) });
    return this.spotifyApiRequest(userId, "/me/top/tracks?" + params.toString());
  },

  async spotifyRecentlyPlayed(userId: string, limit = 20) {
    return this.spotifyApiRequest(userId, "/me/player/recently-played?limit=" + encodeURIComponent(String(Math.min(Math.max(limit, 1), 50))));
  },

  async spotifyCurrentlyPlaying(userId: string) {
    return this.spotifyApiRequest(userId, "/me/player");
  },

  async spotifyPlaybackState(userId: string) {
    return this.spotifyApiRequest(userId, "/me/player");
  },

  async spotifyPlay(userId: string, body: unknown) {
    return this.spotifyApiRequest(userId, "/me/player/play", { method: "PUT", body: JSON.stringify(body || {}) });
  },

  async spotifyPause(userId: string) {
    return this.spotifyApiRequest(userId, "/me/player/pause", { method: "PUT" });
  },

  async spotifyNext(userId: string) {
    return this.spotifyApiRequest(userId, "/me/player/next", { method: "POST" });
  },

  async spotifyPrevious(userId: string) {
    return this.spotifyApiRequest(userId, "/me/player/previous", { method: "POST" });
  },

  async refreshSpotify(userId: string, force = true, expectedAccessToken?: string) {
    ensureConfigured();
    return singleFlight("SPOTIFY:" + userId, async () => {
      const account = await prisma.connectedAccount.findFirst({ where: { userId, provider: ConnectedProvider.SPOTIFY } });
      if (!account?.refreshTokenEnc) {
        if (account) await prisma.connectedAccount.update({ where: { id: account.id }, data: { status: "REAUTH_REQUIRED", statusReason: "refresh_token_missing", statusUpdatedAt: new Date() } });
        throw AppError.unauthorized("Your Spotify connection needs to be authorised again.", "SPOTIFY_REAUTH_REQUIRED");
      }
      if (expectedAccessToken && account.accessTokenEnc && decrypt(account.accessTokenEnc) !== expectedAccessToken) return account;
      if (!force && account.tokenExpiresAt && account.tokenExpiresAt.getTime() > Date.now() + 60_000) return account;
      const refreshToken = decrypt(account.refreshTokenEnc);
      const basic = Buffer.from(env.SPOTIFY_CLIENT_ID + ":" + env.SPOTIFY_CLIENT_SECRET).toString("base64");
      let token: any;
      try {
        token = await spotifyRequest(SPOTIFY_TOKEN_URL, {
          method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + basic },
          body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
        });
      } catch (error) {
        if (isInvalidOAuthRefreshGrant(error)) {
          await prisma.connectedAccount.update({
            where: { id: account.id },
            data: { status: "REAUTH_REQUIRED", statusReason: "refresh_token_invalid", statusUpdatedAt: new Date() },
          });
          throw AppError.unauthorized("Your Spotify connection expired. Please connect Spotify again.", "SPOTIFY_REAUTH_REQUIRED");
        }
        throw error;
      }
      return prisma.connectedAccount.update({
        where: { id: account.id },
        data: { accessTokenEnc: encrypt(token.access_token), ...(token.refresh_token ? { refreshTokenEnc: encrypt(token.refresh_token) } : {}), scope: token.scope || account.scope, tokenExpiresAt: new Date(Date.now() + Number(token.expires_in || 3600) * 1000), status: "CONNECTED", statusReason: null, statusUpdatedAt: null },
        select: { id: true, provider: true, scope: true, tokenExpiresAt: true, linkedAt: true, updatedAt: true },
      });
    });
  },
};
