import crypto from "node:crypto";
import { Request, Response, NextFunction } from "express";
import { slackService } from "../services/slack.service";
import { ok } from "../utils/response";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { createOAuthBrowserBinding, setOAuthBrowserBindingCookie, clearOAuthBrowserBindingCookie } from "../security/oauthBrowserBinding";

function getSafeCallbackError(error: unknown): { code: string; statusCode: number; category: string } {
  if (error instanceof AppError) {
    const code = error.code || "OAUTH_CALLBACK_FAILED";
    const category =
      code.startsWith("OAUTH_BROWSER_BINDING") ? "browser_binding" :
      code.startsWith("SLACK_STATE") ? "oauth_state" :
      code.startsWith("SLACK_") ? "slack_provider" :
      code === "PROVIDER_ACCOUNT_ALREADY_LINKED" ? "account_conflict" :
      "application";
    return { code, statusCode: error.statusCode, category };
  }
  if (error instanceof Error && error.name === "AbortError") {
    return { code: "SLACK_REQUEST_TIMEOUT", statusCode: 504, category: "slack_provider" };
  }
  return { code: "OAUTH_CALLBACK_UNEXPECTED", statusCode: 500, category: "unexpected" };
}

export const slackController = {
  async connect(req: Request, res: Response, next: NextFunction) {
    try {
      const binding = createOAuthBrowserBinding();
      const authorizationUrl = await slackService.createAuthorizationUrl(req.user!.sub, binding.hash);
      const state = new URL(authorizationUrl).searchParams.get("state");
      if (!state) throw new Error("Slack authorization URL did not contain state");
      setOAuthBrowserBindingCookie(res, state, binding.value);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { authorizationUrl });
    } catch (error) {
      next(error);
    }
  },

  async callback(req: Request, res: Response) {
    const state = typeof req.query.state === "string" ? req.query.state : undefined;
    try {
      const result = await slackService.handleCallback({
        code: typeof req.query.code === "string" ? req.query.code : undefined,
        state,
        error: typeof req.query.error === "string" ? req.query.error : undefined,
      }, req.headers.cookie);
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(env.FRONTEND_URL + `/connected-apps?slack=${result.status}`);
    } catch (error) {
      const diagnostic = getSafeCallbackError(error);
      // Never log the authorization code, OAuth state, cookies, access tokens, or secrets.
      // The short fingerprint only correlates repeated callback diagnostics.
      const stateFingerprint = state
        ? crypto.createHash("sha256").update(state).digest("hex").slice(0, 12)
        : "missing";
      console.error("[Slack OAuth callback]", JSON.stringify({
        provider: "SLACK",
        category: diagnostic.category,
        code: diagnostic.code,
        statusCode: diagnostic.statusCode,
        stateFingerprint,
        timestamp: new Date().toISOString(),
      }));
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      const publicCode = diagnostic.category === "browser_binding" ? "browser_check_failed" :
        diagnostic.category === "oauth_state" ? "authorization_expired" :
        diagnostic.category === "slack_provider" ? "slack_rejected" :
        diagnostic.category === "account_conflict" ? "account_already_linked" :
        "connection_failed";
      return res.redirect(env.FRONTEND_URL + `/connected-apps?slack=error&slack_error=${publicCode}`);
    }
  },
};
