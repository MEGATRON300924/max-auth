import { Router } from "express";
import { profileController } from "../controllers/profile.controller";
import { spotlightReviewAccessController } from "../controllers/spotlightReviewAccess.controller";
import { authenticateProfile } from "../middleware/authenticateProfile";
import { validate } from "../middleware/validate";
import { updateProfileSchema, updateAIProfileSchema } from "../validators/profile.validators";
import { updateInterestProfileConsentSchema } from "../validators/interestProfileConsent.validators";

const router = Router();

router.use(authenticateProfile);

/**
 * @openapi
 * /profile:
 *   get:
 *     tags: [Profile]
 *     summary: Get the authenticated user's profile
 */
router.get("/", profileController.getProfile);
router.get("/permissions", spotlightReviewAccessController.myPermission);

/**
 * @openapi
 * /profile:
 *   patch:
 *     tags: [Profile]
 *     summary: Update the authenticated user's profile
 */
router.patch("/", validate(updateProfileSchema), profileController.updateProfile);

/**
 * @openapi
 * /profile/ai:
 *   get:
 *     tags: [Profile]
 *     summary: Get the AI personalization profile (interests, preferences, etc.)
 */
router.get("/ai", profileController.getAIProfile);

/**
 * @openapi
 * /profile/ai:
 *   patch:
 *     tags: [Profile]
 *     summary: Update the AI personalization profile
 */
router.patch("/ai", validate(updateAIProfileSchema), profileController.updateAIProfile);

/**
 * @openapi
 * /profile/ai/interest-profile-consent:
 *   patch:
 *     tags: [Profile]
 *     summary: Grant or revoke consent for derived interest profiling
 */
router.patch(
  "/ai/interest-profile-consent",
  validate(updateInterestProfileConsentSchema),
  profileController.updateInterestProfileConsent
);

export default router;
