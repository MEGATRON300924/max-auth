function applyDatabaseConnectionLimit(env, limit = 1) {
  if (!env.DATABASE_URL) throw new Error("DATABASE_URL is required before applying a connection limit.");

  const url = new URL(env.DATABASE_URL);
  const current = Number(url.searchParams.get("connection_limit"));
  if (!Number.isFinite(current) || current <= 0 || current > limit) {
    url.searchParams.set("connection_limit", String(limit));
  }
  env.DATABASE_URL = url.toString();
}

async function usernameMigrationCanBeRolledBack(prisma) {
  const rows = await prisma.$queryRaw`
    SELECT
      COUNT(*) FILTER (WHERE LOWER(BTRIM(username)) = 'max')::int AS legacy_max_count,
      COUNT(*) FILTER (WHERE LOWER(BTRIM(username)) IN ('max1', 'max2'))::int AS target_name_count,
      EXISTS (
        SELECT 1
        FROM users
        GROUP BY LOWER(username)
        HAVING COUNT(*) > 1 AND LOWER(username) <> 'max'
      ) AS has_other_collisions,
      EXISTS (
        SELECT 1
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'users'
          AND indexname = 'users_username_lower_unique_idx'
      ) AS username_index_exists
    FROM users
  `;

  const row = rows[0] ?? {};
  return Number(row.legacy_max_count) === 2
    && Number(row.target_name_count) === 0
    && row.has_other_collisions !== true
    && row.username_index_exists !== true;
}

module.exports = {
  applyDatabaseConnectionLimit,
  usernameMigrationCanBeRolledBack
};
