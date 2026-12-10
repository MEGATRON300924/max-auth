import { Request, Response, NextFunction } from "express";
import { ok } from "../utils/response";
import { maxCodeUsageService } from "../services/maxCodeUsage.service";

export const maxCodeController = {
  async summary(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await maxCodeUsageService.summary(req.user!.sub);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, data);
    } catch (error) { return next(error); }
  },
  async consume(req: Request, res: Response, next: NextFunction) {
    try {
      if (req.header("x-max-user-id") !== req.params.userId) return res.status(401).json({ success: false, error: { code: "USER_CONTEXT_INVALID", message: "MAX user context is missing or invalid." } });
      const key = req.body?.idempotencyKey;
      if (typeof key !== "string") return res.status(400).json({ success: false, error: { code: "INVALID_IDEMPOTENCY_KEY", message: "A valid idempotency key is required." } });
      const data = await maxCodeUsageService.consume(req.params.userId, key);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, data, 200);
    } catch (error) { return next(error); }
  },
  async release(req: Request, res: Response, next: NextFunction) {
    try {
      if (req.header("x-max-user-id") !== req.params.userId) return res.status(401).json({ success: false, error: { code: "USER_CONTEXT_INVALID", message: "MAX user context is missing or invalid." } });
      const key = req.body?.idempotencyKey;
      if (typeof key !== "string") return res.status(400).json({ success: false, error: { code: "INVALID_IDEMPOTENCY_KEY", message: "A valid idempotency key is required." } });
      const data = await maxCodeUsageService.releaseForSystemError(req.params.userId, key);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, data, 200);
    } catch (error) { return next(error); }
  }
};
