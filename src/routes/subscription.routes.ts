import { Router } from "express";
import { authenticate } from "../middleware/authenticate";
import { subscriptionController } from "../controllers/subscription.controller";

const router = Router();

router.get("/plans", subscriptionController.plans);
router.get("/callback", subscriptionController.callback);
router.get("/confirmation/:userId/:sessionId", authenticate, subscriptionController.confirmation);
router.post("/paystack/webhook", subscriptionController.paystackWebhook);
router.post("/checkout", authenticate, subscriptionController.checkout);
router.get("/me", authenticate, subscriptionController.me);

export default router;
