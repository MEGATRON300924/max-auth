import { prisma } from "../src/database/prisma";
import { mfaService } from "../src/services/mfa.service";

async function main() {
  const result = await mfaService.migrateEncryptionKey();
  console.log(`MFA encryption migration complete: scanned=${result.scanned}, migrated=${result.migrated}`);
}

main()
  .catch((error) => {
    console.error("MFA encryption migration failed:", error instanceof Error ? error.message : "Unknown error");
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
