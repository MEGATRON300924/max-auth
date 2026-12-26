import { Router } from "express";
import { authenticateSubscription } from "../middleware/authenticateSubscription";
import { integrationsController } from "../controllers/integrations.controller";
import { slackController } from "../controllers/slack.controller";
import { oauthRateLimiter } from "../middleware/rateLimiter";
import { authenticateSubscription } from "../middleware/authenticateSubscription";
import { clearOAuthBrowserBindingCookie } from "../security/oauthBrowserBinding";

const router = Router();

// Slack's registered OAuth redirect URI. The callback validates the one-time
// state and browser-binding cookie created by the authenticated connect route.
router.get("/slack/callback", slackController.callback);

router.use(authenticateSubscription);
router.get("/slack/connect", oauthRateLimiter, slackController.connect);
router.get("/catalog", integrationsController.catalog);
router.get("/entitlements", integrationsController.entitlements);
router.get("/:integrationId/entitlement", integrationsController.entitlement);

export default router;
