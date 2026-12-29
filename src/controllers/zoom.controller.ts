import { Request, Response, NextFunction } from "express";
import { zoomService } from "../services/zoom.service";
import { ok } from "../utils/response";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { createOAuthBrowserBinding, setOAuthBrowserBindingCookie, clearOAuthBrowserBindingCookie } from "../security/oauthBrowserBinding";

function recordBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw AppError.badRequest("A JSON object is required.", "INVALID_REQUEST_BODY");
  return value as Record<string, unknown>;
}
function safePageSize(value: unknown) {
  if (value === undefined) return 30;
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > 100) throw AppError.badRequest("page_size must be an integer between 1 and 100.", "ZOOM_INPUT_INVALID");
  return size;
}
function safeTimezone(value: unknown) {
  if (typeof value !== "string" || value.length > 80) throw AppError.badRequest("Timezone must be a valid IANA timezone.", "ZOOM_INPUT_INVALID");
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date()); } catch { throw AppError.badRequest("Timezone must be a valid IANA timezone, such as Africa/Lagos.", "ZOOM_INPUT_INVALID"); }
  return value;
}
function safeSettings(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) throw AppError.badRequest("Meeting settings must be a JSON object.", "ZOOM_INPUT_INVALID");
  const source = value as Record<string, unknown>;
  const allowed: Record<string, unknown> = {};
  for (const key of ["waiting_room", "meeting_authentication", "mute_upon_entry", "join_before_host", "host_video", "participant_video"]) {
    if (source[key] !== undefined) { if (typeof source[key] !== "boolean") throw AppError.badRequest(key + " must be a boolean.", "ZOOM_INPUT_INVALID"); allowed[key] = source[key]; }
  }
  if (source.passcode !== undefined) { if (typeof source.passcode !== "string" || !/^[A-Za-z0-9]{6,10}$/.test(source.passcode)) throw AppError.badRequest("Zoom passcodes must contain 6–10 letters or numbers.", "ZOOM_INPUT_INVALID"); allowed.passcode = source.passcode; }
  if (source.auto_recording !== undefined) { if (!["none", "local", "cloud"].includes(String(source.auto_recording))) throw AppError.badRequest("auto_recording must be none, local or cloud.", "ZOOM_INPUT_INVALID"); allowed.auto_recording = source.auto_recording; }
  return allowed;
}
function safeMeetingNumber(value: unknown) {
  if (typeof value !== "string" || !/^[0-9]{9,11}$/.test(value.trim())) {
    throw AppError.badRequest("Meeting number must contain 9–11 digits.", "ZOOM_INPUT_INVALID");
  }
  return value.trim();
}
function safeMeetingId(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 256 || !/^[A-Za-z0-9_+=\/-]+$/.test(value) || value.includes("..")) throw AppError.badRequest("Meeting ID is invalid.", "ZOOM_INPUT_INVALID");
  return value.trim();
}
export const zoomController = {
  async connect(req: Request, res: Response, next: NextFunction) {
    try {
      const binding = createOAuthBrowserBinding();
      const authorizationUrl = await zoomService.createAuthorizationUrl(req.user!.sub, binding.hash);
      const state = new URL(authorizationUrl).searchParams.get("state");
      if (!state) throw new Error("Zoom authorization URL did not contain state");
      setOAuthBrowserBindingCookie(res, state, binding.value);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { authorizationUrl });
    } catch (error) { return next(error); }
  },
  async callback(req: Request, res: Response) {
    const state = typeof req.query.state === "string" ? req.query.state : undefined;
    try {
      const result = await zoomService.handleCallback({ code: typeof req.query.code === "string" ? req.query.code : undefined, state, error: typeof req.query.error === "string" ? req.query.error : undefined }, req.headers.cookie);
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(env.FRONTEND_URL + "/connected-apps?zoom=" + result.status);
    } catch (error) {
      const code = error instanceof AppError ? error.code : "ZOOM_CALLBACK_UNEXPECTED";
      const category = code.startsWith("OAUTH_BROWSER_BINDING") ? "browser_binding" : code.startsWith("ZOOM_STATE") ? "oauth_state" : code.startsWith("ZOOM_") ? "zoom_provider" : code === "PROVIDER_ACCOUNT_ALREADY_LINKED" ? "account_conflict" : "application";
      console.error("[Zoom OAuth callback]", JSON.stringify({ category, code: /^[A-Z0-9_]{1,80}$/.test(code) ? code : "ZOOM_CALLBACK_FAILED", timestamp: new Date().toISOString() }));
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      const publicCode = category === "browser_binding" ? "browser_check_failed" : category === "oauth_state" ? "authorization_expired" : category === "account_conflict" ? "account_already_linked" : category === "zoom_provider" ? "zoom_rejected" : "connection_failed";
      return res.redirect(env.FRONTEND_URL + "/connected-apps?zoom=error&zoom_error=" + publicCode);
    }
  },
  async meetingSdkSession(req: Request, res: Response, next: NextFunction) {
    try {
      const body = recordBody(req.body);
      const meetingNumber = safeMeetingNumber(body.meetingNumber);
      if (body.role !== "participant" && body.role !== "host") {
        throw AppError.badRequest("Choose whether to join as a participant or start as the host.", "ZOOM_INPUT_INVALID");
      }
      const data = await zoomService.createMeetingSdkSession(req.user!.sub, meetingNumber, body.role);
      res.setHeader("Cache-Control", "private, no-store, max-age=0");
      res.setHeader("Pragma", "no-cache");
      return ok(res, data);
    } catch (error) { return next(error); }
  },
  async me(req: Request, res: Response, next: NextFunction) { try { const data = await zoomService.me(req.user!.sub); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async meetings(req: Request, res: Response, next: NextFunction) { try { const data = await zoomService.listMeetings(req.user!.sub, { type: typeof req.query.type === "string" && ["upcoming", "scheduled", "live", "previous_meetings"].includes(req.query.type) ? req.query.type : "upcoming", page_size: safePageSize(req.query.page_size), next_page_token: typeof req.query.next_page_token === "string" ? req.query.next_page_token : undefined }); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async meeting(req: Request, res: Response, next: NextFunction) { try { const data = await zoomService.getMeeting(req.user!.sub, safeMeetingId(req.params.meetingId)); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async participants(req: Request, res: Response, next: NextFunction) { try { const data = await zoomService.listPastParticipants(req.user!.sub, safeMeetingId(req.params.meetingId), { page_size: safePageSize(req.query.page_size), next_page_token: typeof req.query.next_page_token === "string" ? req.query.next_page_token : undefined }); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async createMeeting(req: Request, res: Response, next: NextFunction) { try { const body = recordBody(req.body); const topic = typeof body.topic === "string" ? body.topic.trim() : ""; if (!topic || topic.length > 200) throw AppError.badRequest("Meeting topic must contain 1–200 characters.", "ZOOM_INPUT_INVALID"); const duration = body.duration === undefined ? 30 : Number(body.duration); if (!Number.isInteger(duration) || duration < 1 || duration > 1440) throw AppError.badRequest("Meeting duration must be between 1 and 1440 minutes.", "ZOOM_INPUT_INVALID"); if (body.start_time !== undefined && (typeof body.start_time !== "string" || !Number.isFinite(Date.parse(body.start_time)))) throw AppError.badRequest("Meeting start_time must be a valid ISO date-time.", "ZOOM_INPUT_INVALID"); const payload = { topic, type: body.start_time ? 2 : 1, duration, ...(typeof body.start_time === "string" ? { start_time: body.start_time } : {}), ...(body.timezone !== undefined ? { timezone: safeTimezone(body.timezone) } : {}), ...(body.agenda !== undefined ? { agenda: String(body.agenda).slice(0, 2000) } : {}), settings: safeSettings(body.settings) }; const data = await zoomService.createMeeting(req.user!.sub, payload); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async updateMeeting(req: Request, res: Response, next: NextFunction) { try { const body = recordBody(req.body); const allowed: Record<string, unknown> = {}; for (const key of ["topic", "start_time", "duration", "timezone", "agenda"]) if (body[key] !== undefined) allowed[key] = body[key];
    if (body.settings !== undefined) allowed.settings = safeSettings(body.settings);
    if (allowed.timezone !== undefined) allowed.timezone = safeTimezone(allowed.timezone); if (!Object.keys(allowed).length) throw AppError.badRequest("Provide at least one meeting field to update.", "ZOOM_INPUT_INVALID"); if (typeof allowed.topic === "string" && (!allowed.topic.trim() || allowed.topic.length > 200)) throw AppError.badRequest("Meeting topic must contain 1–200 characters.", "ZOOM_INPUT_INVALID"); if (allowed.start_time !== undefined && (typeof allowed.start_time !== "string" || !Number.isFinite(Date.parse(allowed.start_time)))) throw AppError.badRequest("Meeting start_time must be a valid ISO date-time.", "ZOOM_INPUT_INVALID"); if (allowed.duration !== undefined && (!Number.isInteger(Number(allowed.duration)) || Number(allowed.duration) < 1 || Number(allowed.duration) > 1440)) throw AppError.badRequest("Meeting duration must be between 1 and 1440 minutes.", "ZOOM_INPUT_INVALID"); const data = await zoomService.updateMeeting(req.user!.sub, safeMeetingId(req.params.meetingId), allowed); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async deleteMeeting(req: Request, res: Response, next: NextFunction) { try { await zoomService.deleteMeeting(req.user!.sub, safeMeetingId(req.params.meetingId)); res.setHeader("Cache-Control", "no-store"); return res.status(204).end(); } catch (error) { return next(error); } },
  async recordings(req: Request, res: Response, next: NextFunction) { try { const from = typeof req.query.from === "string" ? req.query.from : ""; const to = typeof req.query.to === "string" ? req.query.to : ""; if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || Date.parse(from) > Date.parse(to)) throw AppError.badRequest("Provide a valid recording date range using from and to (YYYY-MM-DD).", "ZOOM_INPUT_INVALID"); const data = await zoomService.listRecordings(req.user!.sub, { from, to, page_size: typeof req.query.page_size === "string" ? Number(req.query.page_size) : 30 }); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async transcript(req: Request, res: Response, next: NextFunction) { try { const data = await zoomService.transcript(req.user!.sub, safeMeetingId(req.params.meetingId)); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } }
};
