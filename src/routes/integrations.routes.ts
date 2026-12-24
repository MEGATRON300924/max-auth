import { Router } from "express";
import { authenticateSubscription } from "../middleware/authenticateSubscription";
import { integrationsController } from "../controllers/integrations.controller";

const router = Router();

router.use(authenticateSubscription);
router.get("/catalog", integrationsController.catalog);
router.get("/entitlements", integrationsController.entitlements);
router.get("/:integrationId/entitlement", integrationsController.entitlement);

export default router;
