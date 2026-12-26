import { Router } from "express";
import { authenticateSubscription } from "../middleware/authenticateSubscription";
import { integrationsController } from "../controllers/integrations.controller";
import { slackController } from "../controllers/slack.controller";
import { notionController } from "../controllers/notion.controller";
import { oauthRateLimiter } from "../middleware/rateLimiter";
import { integrationEntitlementService } from "../services/integrationEntitlement.service";
import { AppError } from "../utils/AppError";
import type { IntegrationPermission } from "../services/integrationEntitlement.service";

const router = Router();

function requireNotionPermission(permission: IntegrationPermission) {
  return async (req: import("express").Request, _res: import("express").Response, next: import("express").NextFunction) => {
    try {
      await integrationEntitlementService.authorize(req.user!.sub, "notion", permission);
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

// Slack's registered OAuth redirect URI. The callback validates the one-time
// state and browser-binding cookie created by the authenticated connect route.
router.get("/slack/callback", slackController.callback);
router.get("/notion/callback", notionController.callback);

router.use(authenticateSubscription);
router.get("/slack/connect", oauthRateLimiter, slackController.connect);
router.get("/notion/connect", oauthRateLimiter, requireNotionPermission("READ"), notionController.connect);
router.get("/notion/me", requireNotionPermission("READ"), notionController.me);
router.post("/notion/search", requireNotionPermission("READ"), notionController.search);
router.get("/notion/pages/:pageId", requireNotionPermission("READ"), notionController.retrievePage);
router.get("/notion/blocks/:blockId/children", requireNotionPermission("READ"), notionController.blockChildren);
router.post("/notion/pages", requireNotionPermission("WRITE"), notionController.createPage);
router.patch("/notion/pages/:pageId", requireNotionPermission("WRITE"), notionController.updatePage);
router.post("/notion/data-sources/:dataSourceId/query", requireNotionPermission("READ"), notionController.queryDataSource);
router.get("/catalog", integrationsController.catalog);
router.get("/entitlements", integrationsController.entitlements);
router.get("/:integrationId/entitlement", integrationsController.entitlement);

export default router;
