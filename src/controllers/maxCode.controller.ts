import { Request, Response, NextFunction } from "express";
import { ok } from "../utils/response";
import { maxCodeUsageService } from "../services/maxCodeUsage.service";
import { maxCodeBillingService } from "../services/maxCodeBilling.service";

export const maxCodeController = {
  async catalog(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await maxCodeBillingService.catalog(req.user!.sub);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, data);
    } catch (error) { return next(error); }
  },
  async checkout(req: Request, res: Response, next: NextFunction) {
    try {
      const product = req.body?.product;
      if (product !== "STANDALONE" && product !== "ADDON") return res.status(400).json({ success: false, error: { code: "INVALID_MAX_CODE_PRODUCT", message: "Choose Max Code standalone or add-on." } });
      const data = await maxCodeBillingService.checkout(req.user!.sub, product);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, data, 201);
    } catch (error) { return next(error); }
  },
  async cancel(req: Request, res: Response, next: NextFunction) {
    try {
      const data = await maxCodeBillingService.cancel(req.user!.sub);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, data);
    } catch (error) { return next(error); }
  },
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
