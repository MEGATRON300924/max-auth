import { Router } from "express";
import { authenticate, optionalAuthenticate } from "../middleware/authenticate";
import { subscriptionController } from "../controllers/subscription.controller";
import { maxCodeController } from "../controllers/maxCode.controller";
import { authenticateMaxService } from "../middleware/serviceAuthenticate";

const router = Router();

router.get("/plans", optionalAuthenticate, subscriptionController.plans);
router.get("/callback", subscriptionController.callback);
router.post("/paystack/webhook", subscriptionController.paystackWebhook);
router.post("/agentaos/webhook", subscriptionController.agentOsWebhook);
router.post("/checkout", authenticate, subscriptionController.checkout);
router.get("/me", authenticate, subscriptionController.me);
router.get("/max-code", authenticate, maxCodeController.summary);
router.post("/cancel", authenticate, subscriptionController.cancel);
router.post("/internal/users/:userId/max-code/usage/consume", authenticateMaxService, maxCodeController.consume);
router.post("/internal/users/:userId/max-code/usage/release", authenticateMaxService, maxCodeController.release);

export default router;
