import { Request, Response, NextFunction } from "express";
import { z } from "zod";
import { slackApiService } from "../services/slackApi.service";
import { ok } from "../utils/response";

const pagination = z.object({ cursor: z.string().trim().max(500).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }).strict();
const historyQuery = pagination.extend({ oldest: z.string().max(32).optional(), latest: z.string().max(32).optional() }).strict();

export const internalSlackController = {
  async me(req: Request, res: Response, next: NextFunction) {
    try { return ok(res, { workspace: await slackApiService.me(req.params.userId) }); } catch (error) { next(error); }
  },
  async channels(req: Request, res: Response, next: NextFunction) {
    try { const input = pagination.parse(req.query); return ok(res, await slackApiService.channels(req.params.userId, { cursor: input.cursor, limit: input.limit })); } catch (error) { next(error); }
  },
  async users(req: Request, res: Response, next: NextFunction) {
    try { const input = pagination.parse(req.query); return ok(res, await slackApiService.users(req.params.userId, { cursor: input.cursor, limit: input.limit })); } catch (error) { next(error); }
  },
  async history(req: Request, res: Response, next: NextFunction) {
    try {
      const channelId = z.string().trim().min(1).max(120).parse(req.params.channelId);
      const input = historyQuery.parse(req.query);
      return ok(res, await slackApiService.history(req.params.userId, channelId, { cursor: input.cursor, limit: input.limit, oldest: input.oldest, latest: input.latest }));
    } catch (error) { next(error); }
  },
  async replies(req: Request, res: Response, next: NextFunction) {
    try {
      const channelId = z.string().trim().min(1).max(120).parse(req.params.channelId);
      const threadTs = z.string().regex(/^\d{10}\.\d{6}$/).parse(req.params.threadTs);
      const input = pagination.parse(req.query);
      return ok(res, await slackApiService.replies(req.params.userId, channelId, threadTs, { cursor: input.cursor, limit: input.limit }));
    } catch (error) { next(error); }
  },
  async search(req: Request, res: Response, next: NextFunction) {
    try {
      const input = z.object({ query: z.string().trim().min(2).max(200), limit: z.number().int().min(1).max(50).optional() }).strict().parse(req.body || {});
      return ok(res, await slackApiService.search(req.params.userId, input.query, input.limit));
    } catch (error) { next(error); }
  },
  async send(req: Request, res: Response, next: NextFunction) {
    try {
      const input = z.object({ channel: z.string().trim().min(1).max(120), text: z.string().trim().min(1).max(40000), threadTs: z.string().regex(/^\d{10}\.\d{6}$/).optional() }).strict().parse(req.body);
      return ok(res, await slackApiService.sendMessage(req.params.userId, input), 201);
    } catch (error) { next(error); }
  }
};
