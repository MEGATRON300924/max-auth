import { Request, Response, NextFunction } from "express";
import { notionService } from "../services/notion.service";
import { ok } from "../utils/response";
import { env } from "../config/env";
import { AppError } from "../utils/AppError";
import { createOAuthBrowserBinding, setOAuthBrowserBindingCookie, clearOAuthBrowserBindingCookie } from "../security/oauthBrowserBinding";

function recordBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw AppError.badRequest("A JSON object is required.", "INVALID_REQUEST_BODY");
  }
  return value as Record<string, unknown>;
}

export const notionController = {
  async connect(req: Request, res: Response, next: NextFunction) {
    try {
      const binding = createOAuthBrowserBinding();
      const authorizationUrl = await notionService.createAuthorizationUrl(req.user!.sub, binding.hash);
      const state = new URL(authorizationUrl).searchParams.get("state");
      if (!state) throw new Error("Notion authorization URL did not contain state");
      setOAuthBrowserBindingCookie(res, state, binding.value);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { authorizationUrl });
    } catch (error) {
      return next(error);
    }
  },

  async callback(req: Request, res: Response) {
    const state = typeof req.query.state === "string" ? req.query.state : undefined;
    try {
      const result = await notionService.handleCallback({
        code: typeof req.query.code === "string" ? req.query.code : undefined,
        state,
        error: typeof req.query.error === "string" ? req.query.error : undefined,
      }, req.headers.cookie);
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      return res.redirect(env.FRONTEND_URL + `/connected-apps?notion=${result.status}`);
    } catch (error) {
      const code = error instanceof AppError ? error.code : "NOTION_CALLBACK_UNEXPECTED";
      const category = code.startsWith("OAUTH_BROWSER_BINDING") ? "browser_binding" :
        code.startsWith("NOTION_STATE") ? "oauth_state" :
        code.startsWith("NOTION_") ? "notion_provider" :
        code === "PROVIDER_ACCOUNT_ALREADY_LINKED" ? "account_conflict" : "application";
      console.error("[Notion OAuth callback]", JSON.stringify({
        category,
        code: /^[A-Z0-9_]{1,80}$/.test(code) ? code : "NOTION_CALLBACK_FAILED",
        timestamp: new Date().toISOString(),
      }));
      clearOAuthBrowserBindingCookie(res, state);
      res.setHeader("Cache-Control", "no-store");
      const publicCode = category === "browser_binding" ? "browser_check_failed" :
        category === "oauth_state" ? "authorization_expired" :
        category === "account_conflict" ? "account_already_linked" :
        category === "notion_provider" ? "notion_rejected" : "connection_failed";
      return res.redirect(env.FRONTEND_URL + `/connected-apps?notion=error&notion_error=${publicCode}`);
    }
  },

  async me(req: Request, res: Response, next: NextFunction) {
    try {
      const user = await notionService.me(req.user!.sub);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { user });
    } catch (error) { return next(error); }
  },

  async search(req: Request, res: Response, next: NextFunction) {
    try {
      const body = recordBody(req.body);
      const result = await notionService.search(req.user!.sub, {
        query: typeof body.query === "string" ? body.query : undefined,
        filter: body.filter,
        sort: body.sort,
        start_cursor: typeof body.start_cursor === "string" ? body.start_cursor : undefined,
        page_size: typeof body.page_size === "number" ? body.page_size : undefined,
      });
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { result });
    } catch (error) { return next(error); }
  },

  async retrievePage(req: Request, res: Response, next: NextFunction) {
    try {
      const page = await notionService.retrievePage(req.user!.sub, req.params.pageId);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { page });
    } catch (error) { return next(error); }
  },

  async blockChildren(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await notionService.blockChildren(req.user!.sub, req.params.blockId, {
        start_cursor: typeof req.query.start_cursor === "string" ? req.query.start_cursor : undefined,
        page_size: typeof req.query.page_size === "string" ? Number(req.query.page_size) : undefined,
      });
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { result });
    } catch (error) { return next(error); }
  },

  async createPage(req: Request, res: Response, next: NextFunction) {
    try {
      const page = await notionService.createPage(req.user!.sub, recordBody(req.body));
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { page });
    } catch (error) { return next(error); }
  },

  async updatePage(req: Request, res: Response, next: NextFunction) {
    try {
      const page = await notionService.updatePage(req.user!.sub, req.params.pageId, recordBody(req.body));
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { page });
    } catch (error) { return next(error); }
  },

  async queryDataSource(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await notionService.queryDataSource(req.user!.sub, req.params.dataSourceId, recordBody(req.body));
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { result });
    } catch (error) { return next(error); }
  },
};
