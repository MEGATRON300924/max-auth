import { NextFunction, Request, Response } from "express";
import { prisma } from "../database/prisma";
import { AppError } from "../utils/AppError";

/**
 * Must run after authenticate. Partner governance is restricted to the protected
 * primary platform-owner account, not merely any administrator.
 */
export async function requirePlatformOwner(req: Request, _res: Response, next: NextFunction) {
  try {
    if (!req.user) return next(AppError.unauthorized());
    const user = await prisma.user.findUnique({
      where: { id: req.user.sub },
      select: {
        username: true,
        isAdmin: true,
        status: true,
        adminAccess: { select: { fullAccess: true, isActive: true } }
      }
    });
    if (!user || user.username.toLowerCase() !== "zionopaaje" || !user.isAdmin ||
        user.status !== "ACTIVE" || !user.adminAccess?.isActive || !user.adminAccess.fullAccess) {
      return next(AppError.forbidden("Only the primary MAX platform owner can manage partner integrations"));
    }
    return next();
  } catch (error) {
    return next(error);
  }
}
