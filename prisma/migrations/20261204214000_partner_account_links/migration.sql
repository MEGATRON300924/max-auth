CREATE TABLE "partner_account_links" (
  "id" UUID NOT NULL,
  "application_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "partner_customer_id" VARCHAR(180) NOT NULL,
  "external_account_id" VARCHAR(180),
  "consented_scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "consented_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "partner_account_links_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "partner_account_links_application_id_partner_customer_id_key" ON "partner_account_links"("application_id", "partner_customer_id");
CREATE INDEX "partner_account_links_application_id_user_id_revoked_at_idx" ON "partner_account_links"("application_id", "user_id", "revoked_at");
CREATE INDEX "partner_account_links_user_id_revoked_at_idx" ON "partner_account_links"("user_id", "revoked_at");
ALTER TABLE "partner_account_links" ADD CONSTRAINT "partner_account_links_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "partner_integration_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "partner_account_links" ADD CONSTRAINT "partner_account_links_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
