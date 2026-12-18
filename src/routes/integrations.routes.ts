import { Router } from "express";
import { authenticateSubscription } from "../middleware/authenticateSubscription";
import { integrationEntitlementService, IntegrationPermission } from "../services/integrationEntitlement.service";
import { ok } from "../utils/response";

const router = Router();
router.use(authenticateSubscription);

router.get("/entitlements", async (req, res, next) => {
  try {
    const result = await integrationEntitlementService.resolve(req.user!.sub);
    res.setHeader("Cache-Control", "no-store");
    return ok(res, result);
  } catch (error) { next(error); }
});

router.get("/:integrationId/entitlement", async (req, res, next) => {
  try {
    const result = await integrationEntitlementService.resolve(req.user!.sub);
    const integration = result.integrations.find((item) => item.id === req.params.integrationId);
    if (!integration) return res.status(404).json({ success: false, error: { code: "INTEGRATION_NOT_FOUND", message: "Unknown integration." } });
    res.setHeader("Cache-Control", "no-store");
    return ok(res, { plan: result.plan, ...integration });
  } catch (error) { next(error); }
});

router.post("/:integrationId/authorize", async (req, res, next) => {
  try {
    const permission = req.body?.permission as IntegrationPermission;
    if (!["READ", "WRITE", "EXECUTE"].includes(permission)) {
      return res.status(400).json({ success: false, error: { code: "INVALID_INTEGRATION_PERMISSION", message: "Choose READ, WRITE or EXECUTE." } });
    }
    const result = await integrationEntitlementService.authorize(req.user!.sub, req.params.integrationId, permission);
    res.setHeader("Cache-Control", "no-store");
    return ok(res, result);
  } catch (error) { next(error); }
});

export default router;
