import { Router } from "express";
import { deviceController } from "../controllers/device.controller";
import { authenticate } from "../middleware/authenticate";
import { authenticateDeviceRead } from "../middleware/authenticateDeviceRead";
import { validate } from "../middleware/validate";
import { revokeDeviceSchema, revokeSessionSchema } from "../validators/profile.validators";

const router = Router();

/**
 * @openapi
 * /devices:
 *   get:
 *     tags: [Devices]
 *     summary: List the authenticated user's known devices
 */
router.get("/", authenticateDeviceRead, deviceController.listDevices);

/**
 * @openapi
 * /devices/{deviceId}/trust:
 *   post:
 *     tags: [Devices]
 *     summary: Mark a device as trusted
 */
router.post("/:deviceId/trust", authenticate, validate(revokeDeviceSchema), deviceController.trustDevice);

/**
 * @openapi
 * /devices/{deviceId}:
 *   delete:
 *     tags: [Devices]
 *     summary: Revoke/remove a device
 */
router.delete("/:deviceId", authenticate, validate(revokeDeviceSchema), deviceController.revokeDevice);

/**
 * @openapi
 * /devices/sessions:
 *   get:
 *     tags: [Devices]
 *     summary: List active sessions
 */
router.get("/sessions/all", authenticateDeviceRead, deviceController.listSessions);

/**
 * @openapi
 * /devices/sessions/{sessionId}:
 *   delete:
 *     tags: [Devices]
 *     summary: Revoke a specific session
 */
router.delete(
  "/sessions/:sessionId",
  authenticate,
  validate(revokeSessionSchema),
  deviceController.revokeSession
);

/**
 * @openapi
 * /devices/sessions:
 *   delete:
 *     tags: [Devices]
 *     summary: Revoke all sessions (log out everywhere)
 */
router.delete("/sessions", authenticate, deviceController.revokeAllSessions);

/**
 * @openapi
 * /devices/login-history:
 *   get:
 *     tags: [Devices]
 *     summary: List login history
 */
router.get("/login-history", authenticateDeviceRead, deviceController.loginHistory);

export default router;
