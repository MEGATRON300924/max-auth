CREATE TABLE "max_home_family_shares" (
  "id" UUID NOT NULL,
  "ownerUserId" UUID NOT NULL,
  "memberUserId" UUID NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'ACTIVE',
  "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revokedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "max_home_family_shares_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "max_home_family_shares_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "max_home_family_shares_memberUserId_fkey" FOREIGN KEY ("memberUserId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "max_home_family_shares_memberUserId_key" ON "max_home_family_shares"("memberUserId");
CREATE INDEX "max_home_family_shares_ownerUserId_status_idx" ON "max_home_family_shares"("ownerUserId", "status");
