import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { trelloService } from "../services/trello.service";
import { ok } from "../utils/response";
import { createOAuthBrowserBinding, setOAuthBrowserBindingCookie, clearOAuthBrowserBindingCookie } from "../security/oauthBrowserBinding";

export const trelloController = {
  async connect(req: Request, res: Response, next: NextFunction) {
    try {
      const binding = createOAuthBrowserBinding();
      const authorizationUrl = await trelloService.createAuthorizationUrl(req.user!.sub, binding.hash);
      const state = new URL(authorizationUrl).searchParams.get("return_url");
      const stateValue = state ? new URL(state).searchParams.get("state") : null;
      if (!stateValue) throw new Error("Trello authorization URL did not contain state");
      setOAuthBrowserBindingCookie(res, stateValue, binding.value);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { authorizationUrl });
    } catch (error) { return next(error); }
  },

  async complete(req: Request, res: Response, next: NextFunction) {
    const parsed = z.object({ state: z.string().min(32).max(128), token: z.string().min(20).max(512) }).strict().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ success: false, error: { code: "TRELLO_CALLBACK_INVALID", message: "Trello returned an incomplete authorization response." } });
    try {
      const result = await trelloService.completeAuthorization(parsed.data, req.headers.cookie);
      clearOAuthBrowserBindingCookie(res, parsed.data.state);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, result);
    } catch (error) {
      clearOAuthBrowserBindingCookie(res, parsed.data.state);
      return next(error);
    }
  }
};
