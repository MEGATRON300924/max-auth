export const DEFAULT_PRODUCTION_DATABASE_CONNECTION_LIMIT = 3;

/**
 * Bound each Prisma process to a small share of the Supabase session pool.
 * Render may briefly run old and new instances together during deploys; the
 * Prisma default pool can otherwise consume the entire shared pool_size.
 */
export function withDatabaseConnectionLimit(
  connectionString: string,
  maxConnections = DEFAULT_PRODUCTION_DATABASE_CONNECTION_LIMIT,
): string {
  if (!Number.isInteger(maxConnections) || maxConnections < 1) {
    throw new Error("Database connection limit must be a positive integer.");
  }

  const url = new URL(connectionString);
  const configured = Number(url.searchParams.get("connection_limit"));
  const effective = Number.isInteger(configured) && configured > 0
    ? Math.min(configured, maxConnections)
    : maxConnections;

  url.searchParams.set("connection_limit", String(effective));
  return url.toString();
}
