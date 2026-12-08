import { NextFunction, Request, Response } from "express";
import { AppError } from "../utils/AppError";
import { prisma } from "../database/prisma";

/**
 * Must be used AFTER `authenticate`.
 * Confirms the authenticated user has an active account and administrator access.
 */
export async function requireAdmin(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  try {
    if (!req.user) return next(AppError.unauthorized());

    const user = await prisma.user.findUnique({
      where: { id: req.user.sub },
      select: { isAdmin: true, status: true },
    });

    if (!user || user.status !== "ACTIVE" || !user.isAdmin) {
      return next(AppError.forbidden("Active administrator access required"));
    }
    next();
  } catch (err) {
    next(err);
  }
}
