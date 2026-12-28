import { Request, Response, NextFunction } from "express";
import { linearService } from "../services/linear.service";
import { ok } from "../utils/response";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { createOAuthBrowserBinding, setOAuthBrowserBindingCookie, clearOAuthBrowserBindingCookie } from "../security/oauthBrowserBinding";

function recordBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw AppError.badRequest("A JSON object is required.", "INVALID_REQUEST_BODY");
  return value as Record<string, unknown>;
}
function safeId(value: unknown, label: string) {
  if (typeof value !== "string" || !value.trim() || value.length > 128) throw AppError.badRequest(label + " is invalid.", "LINEAR_INPUT_INVALID");
  return value.trim();
}
export const linearController = {
  async connect(req: Request, res: Response, next: NextFunction) {
    try {
      const binding = createOAuthBrowserBinding();
      const authorizationUrl = await linearService.createAuthorizationUrl(req.user!.sub, binding.hash);
      const state = new URL(authorizationUrl).searchParams.get("state");
      if (!state) throw new Error("Linear authorization URL did not contain state");
      setOAuthBrowserBindingCookie(res, state, binding.value);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { authorizationUrl });
    } catch (error) { return next(error); }
  },
  async callback(req: Request, res: Response) {
    const state = typeof req.query.state === "string" ? req.query.state : undefined;
    try {
      const result = await linearService.handleCallback({
        code: typeof req.query.code === "string" ? req.query.code : undefined,
        state, error: typeof req.query.error === "string" ? req.query.error : undefined,
      }, req.headers.cookie);
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(env.FRONTEND_URL + `/connected-apps?linear=${result.status}`);
    } catch (error) {
      const code = error instanceof AppError ? error.code : "LINEAR_CALLBACK_UNEXPECTED";
      const category = code.startsWith("OAUTH_BROWSER_BINDING") ? "browser_binding" :
        code.startsWith("LINEAR_STATE") ? "oauth_state" :
        code.startsWith("LINEAR_") ? "linear_provider" :
        code === "PROVIDER_ACCOUNT_ALREADY_LINKED" ? "account_conflict" : "application";
      console.error("[Linear OAuth callback]", JSON.stringify({ category, code: /^[A-Z0-9_]{1,80}$/.test(code) ? code : "LINEAR_CALLBACK_FAILED", timestamp: new Date().toISOString() }));
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      const publicCode = category === "browser_binding" ? "browser_check_failed" : category === "oauth_state" ? "authorization_expired" : category === "account_conflict" ? "account_already_linked" : category === "linear_provider" ? "linear_rejected" : "connection_failed";
      return res.redirect(env.FRONTEND_URL + `/connected-apps?linear=error&linear_error=${publicCode}`);
    }
  },
  async me(req: Request, res: Response, next: NextFunction) { try { const data = await linearService.me(req.user!.sub); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async teams(req: Request, res: Response, next: NextFunction) { try { const data = await linearService.teams(req.user!.sub); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async projects(req: Request, res: Response, next: NextFunction) { try { const data = await linearService.projects(req.user!.sub); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async cycles(req: Request, res: Response, next: NextFunction) { try { const data = await linearService.cycles(req.user!.sub); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async issues(req: Request, res: Response, next: NextFunction) { try { const data = await linearService.issues(req.user!.sub, { first: typeof req.query.first === "string" ? Number(req.query.first) : undefined, after: typeof req.query.after === "string" ? req.query.after : undefined }); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async createIssue(req: Request, res: Response, next: NextFunction) { try { const body = recordBody(req.body); const teamId = safeId(body.teamId, "teamId"); const title = typeof body.title === "string" ? body.title.trim() : ""; if (!title || title.length > 300) throw AppError.badRequest("Issue title must contain 1–300 characters.", "LINEAR_INPUT_INVALID"); const data = await linearService.createIssue(req.user!.sub, { teamId, title, ...(typeof body.description === "string" ? { description: body.description.slice(0, 20000) } : {}), ...(typeof body.assigneeId === "string" ? { assigneeId: safeId(body.assigneeId, "assigneeId") } : {}), ...(typeof body.priority === "number" && Number.isInteger(body.priority) && body.priority >= 0 && body.priority <= 4 ? { priority: body.priority } : {}), ...(typeof body.projectId === "string" ? { projectId: safeId(body.projectId, "projectId") } : {}) }); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async updateIssue(req: Request, res: Response, next: NextFunction) { try { const body = recordBody(req.body); const allowed: Record<string, unknown> = {}; for (const key of ["title", "description", "assigneeId", "priority", "stateId", "projectId", "dueDate"]) if (body[key] !== undefined) allowed[key] = body[key]; if (!Object.keys(allowed).length) throw AppError.badRequest("Provide at least one supported issue field to update.", "LINEAR_INPUT_INVALID"); if (typeof allowed.title === "string" && (!allowed.title.trim() || allowed.title.length > 300)) throw AppError.badRequest("Issue title must contain 1–300 characters.", "LINEAR_INPUT_INVALID"); const data = await linearService.updateIssue(req.user!.sub, safeId(req.params.issueId, "issueId"), allowed); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
  async createComment(req: Request, res: Response, next: NextFunction) { try { const body = recordBody(req.body); const comment = typeof body.body === "string" ? body.body.trim() : ""; if (!comment || comment.length > 10000) throw AppError.badRequest("Comment must contain 1–10,000 characters.", "LINEAR_INPUT_INVALID"); const data = await linearService.createComment(req.user!.sub, safeId(req.params.issueId, "issueId"), comment); res.setHeader("Cache-Control", "no-store"); return ok(res, data); } catch (error) { return next(error); } },
};
