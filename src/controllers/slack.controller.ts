import { Request, Response, NextFunction } from "express";
import { slackService } from "../services/slack.service";
import { ok } from "../utils/response";
import { env } from "../config/env";
import { createOAuthBrowserBinding, setOAuthBrowserBindingCookie, clearOAuthBrowserBindingCookie } from "../security/oauthBrowserBinding";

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
    try {
      const result = await slackService.handleCallback({
        code: typeof req.query.code === "string" ? req.query.code : undefined,
        state: typeof req.query.state === "string" ? req.query.state : undefined,
        error: typeof req.query.error === "string" ? req.query.error : undefined,
      }, req.headers.cookie);
      clearOAuthBrowserBindingCookie(res, typeof req.query.state === "string" ? req.query.state : undefined);
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(env.FRONTEND_URL + `/connected-apps?slack=${result.status}`);
    } catch {
      clearOAuthBrowserBindingCookie(res, typeof req.query.state === "string" ? req.query.state : undefined);
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(env.FRONTEND_URL + "/connected-apps?slack=error");
    }
  },
};
