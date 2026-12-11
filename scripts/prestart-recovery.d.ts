export function applyDatabaseConnectionLimit(
  env: NodeJS.ProcessEnv,
  limit?: number,
): void;

export function usernameMigrationCanBeRolledBack(prisma: {
  $queryRaw: (
    query: TemplateStringsArray,
    ...values: unknown[]
  ) => Promise<Array<Record<string, unknown>>>;
}): Promise<boolean>;
