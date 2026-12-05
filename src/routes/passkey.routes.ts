import { Router } from "express";
import { z } from "zod";
import { passkeyController } from "../controllers/passkey.controller";
import { authenticate } from "../middleware/authenticate";
import { loginRateLimiter, sensitiveActionRateLimiter } from "../middleware/rateLimiter";
import { validate } from "../middleware/validate";

const router = Router();
const registrationSchema = z.object({ body: z.object({ response: z.record(z.string(), z.unknown()), label: z.string().max(80).optional() }) });
const authenticationSchema = z.object({ body: z.object({ identifier: z.string().min(3).max(255) }) });
const verifyAuthenticationSchema = z.object({ body: z.object({ identifier: z.string().min(3).max(255), response: z.record(z.string(), z.unknown()), rememberMe: z.boolean().optional(), mfaCode: z.string().min(6).max(32).optional() }) });

router.get("/", authenticate, passkeyController.list);
router.post("/registration/options", authenticate, sensitiveActionRateLimiter, passkeyController.registrationOptions);
router.post("/registration/verify", authenticate, sensitiveActionRateLimiter, validate(registrationSchema), passkeyController.verifyRegistration);
router.post("/authentication/options", loginRateLimiter, validate(authenticationSchema), passkeyController.authenticationOptions);
router.post("/authentication/verify", loginRateLimiter, validate(verifyAuthenticationSchema), passkeyController.verifyAuthentication);
router.delete("/:id", authenticate, sensitiveActionRateLimiter, passkeyController.remove);

export default router;