-- The two existing "max" identities are retained and renamed deterministically.
-- Oldest account receives max1; the next receives max2. Stop if live data differs.
DO $$
DECLARE
  reserved_count INTEGER;
BEGIN
  SELECT COUNT(*) INTO reserved_count
  FROM "users"
  WHERE LOWER(BTRIM("username")) = 'max';

  IF reserved_count <> 2 THEN
    RAISE EXCEPTION 'Expected exactly two existing MAX usernames to rename; found %. Inspect account IDs and resolve manually before applying this migration.', reserved_count;
  END IF;

  WITH ranked AS (
    SELECT "id", ROW_NUMBER() OVER (ORDER BY "createdAt" ASC, "id" ASC) AS position
    FROM "users"
    WHERE LOWER(BTRIM("username")) = 'max'
  )
  UPDATE "users" AS users
  SET "username" = CASE ranked.position
    WHEN 1 THEN 'max1'
    WHEN 2 THEN 'max2'
  END
  FROM ranked
  WHERE users."id" = ranked."id";
END $$;

-- Enforce case-insensitive uniqueness after the known collision is resolved.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "users"
    GROUP BY LOWER("username")
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce case-insensitive username uniqueness: other duplicate usernames exist when compared without case. Resolve duplicates before retrying this migration.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "users_username_lower_unique_idx"
  ON "users" (LOWER("username"));
