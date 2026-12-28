import crypto from "node:crypto";
import { Request, Response, NextFunction } from "express";
import { trelloService } from "../services/trello.service";
import { ok } from "../utils/response";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { createOAuthBrowserBinding, setOAuthBrowserBindingCookie, clearOAuthBrowserBindingCookie } from "../security/oauthBrowserBinding";

export const trelloController = {
  async connect(req: Request, res: Response, next: NextFunction) {
    try {
      const binding = createOAuthBrowserBinding();
      const { authorizationUrl, state } = await trelloService.createAuthorizationUrl(req.user!.sub, binding.hash);
      setOAuthBrowserBindingCookie(res, state, binding.value);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { authorizationUrl });
    } catch (error) { return next(error); }
  },

  async callback(req: Request, res: Response) {
    const state = typeof req.query.state === "string" ? req.query.state : undefined;
    try {
      await trelloService.handleCallback({
        code: typeof req.query.code === "string" ? req.query.code : undefined,
        state,
        error: typeof req.query.error === "string" ? req.query.error : undefined
      }, req.headers.cookie);
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(env.FRONTEND_URL + "/connected-apps?trello=connected");
    } catch (error) {
      const code = error instanceof AppError ? error.code : "TRELLO_CALLBACK_UNEXPECTED";
      const category = code.startsWith("TRELLO_STATE") || code.startsWith("OAUTH_BROWSER_BINDING") ? "state_or_browser" :
        code === "PROVIDER_ACCOUNT_ALREADY_LINKED" ? "account_conflict" :
        code.startsWith("TRELLO_") ? "provider" : "application";
      const fingerprint = state ? crypto.createHash("sha256").update(state).digest("hex").slice(0, 12) : "missing";
      console.error("[Trello OAuth callback]", JSON.stringify({ category, code: /^[A-Z0-9_]{1,80}$/.test(code) ? code : "TRELLO_CALLBACK_FAILED", stateFingerprint: fingerprint, timestamp: new Date().toISOString() }));
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(env.FRONTEND_URL + "/connected-apps?trello=error");
    }
  }
};
