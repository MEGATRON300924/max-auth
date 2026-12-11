const {
  applyDatabaseConnectionLimit,
  usernameMigrationCanBeRolledBack,
} = require("../scripts/prestart-recovery") as {
  applyDatabaseConnectionLimit: (env: NodeJS.ProcessEnv, limit?: number) => void;
  usernameMigrationCanBeRolledBack: (prisma: { $queryRaw: jest.Mock }) => Promise<boolean>;
};

describe("MAX Auth production migration recovery", () => {
  it("limits migration startup connections without increasing a stricter existing limit", () => {
    const env = { DATABASE_URL: "postgresql://user:pass@db.example:5432/maxauth?schema=public" };
    applyDatabaseConnectionLimit(env as NodeJS.ProcessEnv, 1);
    expect(new URL(env.DATABASE_URL).searchParams.get("connection_limit")).toBe("1");

    const stricter = { DATABASE_URL: "postgresql://user:pass@db.example:5432/maxauth?connection_limit=1" };
    applyDatabaseConnectionLimit(stricter as NodeJS.ProcessEnv, 2);
    expect(new URL(stricter.DATABASE_URL).searchParams.get("connection_limit")).toBe("1");
  });

  it("fails closed when the database URL is missing", () => {
    expect(() => applyDatabaseConnectionLimit({})).toThrow("DATABASE_URL is required");
  });

  it("allows rollback only when both legacy accounts are untouched and targets are free", async () => {
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{
        legacy_max_count: 2,
        target_name_count: 0,
        has_other_collisions: false,
        username_index_exists: false,
      }]),
    };
    await expect(usernameMigrationCanBeRolledBack(prisma as never)).resolves.toBe(true);
  });

  it.each([
    [{ legacy_max_count: 1, target_name_count: 0, has_other_collisions: false, username_index_exists: false }],
    [{ legacy_max_count: 2, target_name_count: 1, has_other_collisions: false, username_index_exists: false }],
    [{ legacy_max_count: 2, target_name_count: 0, has_other_collisions: true, username_index_exists: false }],
    [{ legacy_max_count: 2, target_name_count: 0, has_other_collisions: false, username_index_exists: true }],
  ])("refuses rollback when production is not in the expected state", async (row) => {
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([row]) };
    await expect(usernameMigrationCanBeRolledBack(prisma as never)).resolves.toBe(false);
  });
});
