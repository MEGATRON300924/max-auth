import { prisma } from "../database/prisma";

/**
 * Resolve the protected founder account once to its immutable database ID.
 * Case-insensitive username lookup is safe because the database enforces a
 * unique LOWER(username) index. Authorization checks compare IDs, never names.
 */
export async function getPrimaryOwnerUserId(): Promise<string | null> {
  const owner = await prisma.user.findFirst({
    where: { username: { equals: "zionopaaje", mode: "insensitive" } },
    select: { id: true },
  });
  return owner?.id ?? null;
}
