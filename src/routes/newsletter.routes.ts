import { Router } from "express";
import { z } from "zod";
import { validate } from "../middleware/validate";
import { newsletterRateLimiter } from "../middleware/rateLimiter";
import { newsletterController } from "../controllers/newsletter.controller";

const router = Router();
const subscribeSchema = z.object({
  body: z.object({
    email: z.string().trim().email().max(255),
    userType: z.literal("Newsletter"),
    source: z.literal("MAX AI Ecosystem Waitlist"),
    website: z.string().max(200).optional(),
  }),
});

router.post("/subscribers", newsletterRateLimiter, newsletterController.originGuard, validate(subscribeSchema), newsletterController.subscribe);
router.get("/unsubscribe", newsletterController.unsubscribe);
router.post("/unsubscribe", newsletterController.unsubscribe);

export default router;
