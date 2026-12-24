import { Request, Response, NextFunction } from "express";
import { integrationEntitlementService } from "../services/integrationEntitlement.service";
import { getIntegrationDefinition } from "../config/integrationCatalog";
import { ok } from "../utils/response";
import { AppError } from "../utils/AppError";

export const integrationsController = {
  async catalog(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await integrationEntitlementService.catalog(req.user!.sub);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, result);
    } catch (error) { return next(error); }
  },

  async entitlements(req: Request, res: Response, next: NextFunction) {
    try {
      const result = await integrationEntitlementService.resolve(req.user!.sub);
      res.setHeader("Cache-Control", "no-store");
      return ok(res, {
        plan: result.plan,
        maxCode: result.maxCode,
        integrations: result.integrations.map(({ id, accessLevel, entitled, requiresOrganisationEntitlement, entitlementSource, status }) => ({
          id, accessLevel, entitled, requiresOrganisationEntitlement, entitlementSource, status
        }))
      });
    } catch (error) { return next(error); }
  },

  async entitlement(req: Request, res: Response, next: NextFunction) {
    try {
      if (!getIntegrationDefinition(req.params.integrationId)) {
        throw AppError.notFound("Integration was not found.", "INTEGRATION_NOT_FOUND");
      }
      const result = await integrationEntitlementService.getIntegration(req.user!.sub, req.params.integrationId);
      if (!result) throw AppError.notFound("Integration was not found.", "INTEGRATION_NOT_FOUND");
      res.setHeader("Cache-Control", "no-store");
      return ok(res, { integration: result });
    } catch (error) { return next(error); }
  }
};
