DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM "users"
    GROUP BY LOWER("username")
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot enforce case-insensitive username uniqueness: duplicate usernames exist when compared without case. Resolve duplicates before retrying this migration.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "users_username_lower_unique_idx"
  ON "users" (LOWER("username"));
