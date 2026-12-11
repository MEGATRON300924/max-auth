import { Router } from "express";
import { authenticate, optionalAuthenticate } from "../middleware/authenticate";
import { subscriptionController } from "../controllers/subscription.controller";
import { maxCodeController } from "../controllers/maxCode.controller";

const router = Router();

router.get("/plans", optionalAuthenticate, subscriptionController.plans);
router.get("/callback", subscriptionController.callback);
router.post("/paystack/webhook", subscriptionController.paystackWebhook);
router.post("/agentaos/webhook", subscriptionController.agentOsWebhook);
router.post("/checkout", authenticate, subscriptionController.checkout);
router.get("/me", authenticate, subscriptionController.me);
router.get("/max-code", authenticate, maxCodeController.summary);
router.get("/max-code/catalog", authenticate, maxCodeController.catalog);
router.post("/max-code/checkout", authenticate, maxCodeController.checkout);
router.post("/max-code/cancel", authenticate, maxCodeController.cancel);
router.post("/cancel", authenticate, subscriptionController.cancel);

export default router;
