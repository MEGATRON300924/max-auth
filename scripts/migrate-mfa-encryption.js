const { prisma } = require("../dist/database/prisma");
const { mfaService } = require("../dist/services/mfa.service");

async function main() {
  const result = await mfaService.migrateEncryptionKey();
  process.stdout.write(
    `MFA encryption migration complete: scanned=${result.scanned}, migrated=${result.migrated}, remainingLegacy=${result.remainingLegacy}\n`,
  );
  if (result.remainingLegacy !== 0) {
    throw new Error(`MFA migration incomplete: ${result.remainingLegacy} legacy record(s) remain`);
  }
}

main()
  .catch((error) => {
    process.stderr.write(
      `MFA encryption migration failed: ${error instanceof Error ? error.message : "Unknown error"}\n`,
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
