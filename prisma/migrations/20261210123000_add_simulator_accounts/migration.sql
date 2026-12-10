CREATE TABLE "simulator_accounts" (
  "id" UUID NOT NULL,
  "username" VARCHAR(32) NOT NULL,
  "full_name" VARCHAR(128) NOT NULL,
  "display_name" VARCHAR(64),
  "plan_tier" "SubscriptionTier" NOT NULL DEFAULT 'FREE',
  "configuration" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "created_by_id" UUID NOT NULL,
  "expires_at" TIMESTAMP(3),
  "deleted_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "simulator_accounts_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "simulator_accounts_username_key" ON "simulator_accounts"("username");
CREATE INDEX "simulator_accounts_created_by_id_created_at_idx" ON "simulator_accounts"("created_by_id", "created_at");
CREATE INDEX "simulator_accounts_expires_at_idx" ON "simulator_accounts"("expires_at");
ALTER TABLE "simulator_accounts" ADD CONSTRAINT "simulator_accounts_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
