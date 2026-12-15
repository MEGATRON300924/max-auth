import { PrismaClient } from "@prisma/client";
import { env } from "../config/env";
import { withDatabaseConnectionLimit } from "./connectionUrl";

declare global {
  // eslint-disable-next-line no-var
  var __prisma__: PrismaClient | undefined;
}

/**
 * Single shared Prisma Client instance.
 * Query/error logging is handled via Prisma built-in log option rather than
 * event subscriptions, to avoid brittle typing across Prisma versions.
 *
 * Supabase's session pool has a small shared client ceiling. Bound each MAX Auth
 * process to three connections so a rolling Render deploy cannot have the old
 * and new instances exhaust the pool before the new instance finishes startup.
 */
const databaseUrl = env.isProduction
  ? withDatabaseConnectionLimit(env.DATABASE_URL)
  : env.DATABASE_URL;

export const prisma =
  global.__prisma__ ??
  new PrismaClient({
    datasources: { db: { url: databaseUrl } },
    log: env.isProduction ? ["error"] : ["error", "warn"],
  });

if (!env.isProduction) {
  global.__prisma__ = prisma;
}
