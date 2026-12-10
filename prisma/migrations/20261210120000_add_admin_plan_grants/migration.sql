CREATE TABLE "admin_plan_grants" (
  "id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "granted_by_id" UUID,
  "tier" "SubscriptionTier" NOT NULL,
  "reason" VARCHAR(500),
  "starts_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "expires_at" TIMESTAMP(3),
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "admin_plan_grants_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "admin_plan_grants_user_id_revoked_at_expires_at_idx" ON "admin_plan_grants"("user_id", "revoked_at", "expires_at");
CREATE INDEX "admin_plan_grants_granted_by_id_created_at_idx" ON "admin_plan_grants"("granted_by_id", "created_at");
ALTER TABLE "admin_plan_grants" ADD CONSTRAINT "admin_plan_grants_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admin_plan_grants" ADD CONSTRAINT "admin_plan_grants_granted_by_id_fkey" FOREIGN KEY ("granted_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
