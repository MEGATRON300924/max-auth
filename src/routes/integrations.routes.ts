import { Router } from "express";
import { authenticateSubscription } from "../middleware/authenticateSubscription";
import { integrationsController } from "../controllers/integrations.controller";
import { slackController } from "../controllers/slack.controller";
import { notionController } from "../controllers/notion.controller";
import { oauthRateLimiter } from "../middleware/rateLimiter";

const router = Router();

// Slack's registered OAuth redirect URI. The callback validates the one-time
// state and browser-binding cookie created by the authenticated connect route.
router.get("/slack/callback", slackController.callback);
router.get("/notion/callback", notionController.callback);

router.use(authenticateSubscription);
router.get("/slack/connect", oauthRateLimiter, slackController.connect);
router.get("/notion/connect", oauthRateLimiter, notionController.connect);
router.get("/notion/me", notionController.me);
router.post("/notion/search", notionController.search);
router.get("/notion/pages/:pageId", notionController.retrievePage);
router.get("/notion/blocks/:blockId/children", notionController.blockChildren);
router.post("/notion/pages", notionController.createPage);
router.patch("/notion/pages/:pageId", notionController.updatePage);
router.post("/notion/data-sources/:dataSourceId/query", notionController.queryDataSource);
router.get("/catalog", integrationsController.catalog);
router.get("/entitlements", integrationsController.entitlements);
router.get("/:integrationId/entitlement", integrationsController.entitlement);

export default router;
