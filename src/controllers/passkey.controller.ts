import { Request, Response, NextFunction } from "express";
import { passkeyService } from "../services/passkey.service";
import { getRequestContext } from "../utils/requestContext";
import { ok } from "../utils/response";
import { env } from "../config/env";

const cookieOptions = {
  httpOnly: true, secure: env.COOKIE_SECURE, sameSite: env.COOKIE_SAME_SITE,
  path: "/api/v1/auth",
} as const;

export const passkeyController = {
  async list(req: Request, res: Response, next: NextFunction) {
    try { return ok(res, { passkeys: await passkeyService.list(req.user!.sub) }); } catch (error) { next(error); }
  },
  async registrationOptions(req: Request, res: Response, next: NextFunction) {
    try { res.setHeader("Cache-Control", "no-store"); return ok(res, await passkeyService.registrationOptions(req.user!.sub)); } catch (error) { next(error); }
  },
  async verifyRegistration(req: Request, res: Response, next: NextFunction) {
    try { res.setHeader("Cache-Control", "no-store"); return ok(res, await passkeyService.verifyRegistration(req.user!.sub, req.body.response, req.body.label)); } catch (error) { next(error); }
  },
  async authenticationOptions(req: Request, res: Response, next: NextFunction) {
    try { res.setHeader("Cache-Control", "no-store"); return ok(res, await passkeyService.authenticationOptions(req.body.identifier)); } catch (error) { next(error); }
  },
  async verifyAuthentication(req: Request, res: Response, next: NextFunction) {
    try {
      res.setHeader("Cache-Control", "no-store");
      const result = await passkeyService.verifyAuthentication(req.body.identifier, req.body.response, getRequestContext(req), req.body.rememberMe !== false, req.body.mfaCode);
      res.cookie(env.REFRESH_COOKIE_NAME, result.refreshToken, { ...cookieOptions, maxAge: env.SESSION_IDLE_TIMEOUT_DAYS * 24 * 60 * 60 * 1000 });
      return ok(res, { user: result.user, accessToken: result.accessToken });
    } catch (error) { next(error); }
  },
  async remove(req: Request, res: Response, next: NextFunction) {
    try { return ok(res, await passkeyService.remove(req.user!.sub, req.params.id)); } catch (error) { next(error); }
  },
};