import { Router } from "express";
import { authenticate } from "../middleware/authenticate";
import { subscriptionController } from "../controllers/subscription.controller";

const router = Router();

router.get("/plans", subscriptionController.plans);
router.get("/me", authenticate, subscriptionController.me);

export default router;
