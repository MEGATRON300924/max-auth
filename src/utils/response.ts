import { Response } from "express";
import { getCurrentAge } from "./age";

export function ok(res: Response, data: unknown, statusCode = 200) {
  return res.status(statusCode).json({ success: true, data });
}

export function sanitizeUser<T extends { passwordHash?: string; dateOfBirth?: Date | null; timezone?: string | null }>(user: T) {
  const { passwordHash, dateOfBirth, ...safe } = user;
  const ageContext = dateOfBirth instanceof Date ? getCurrentAge(dateOfBirth, new Date(), user.timezone || "UTC") : null;
  return { ...safe, ageKnown: Boolean(dateOfBirth), ...(ageContext ? ageContext : {}) };
}
