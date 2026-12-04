CREATE TYPE "PartnerIntegrationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED');

CREATE TABLE "partner_integration_applications" (
  "id" UUID NOT NULL,
  "business_id" UUID NOT NULL,
  "requested_by_id" UUID NOT NULL,
  "reviewed_by_id" UUID,
  "integration_name" VARCHAR(120) NOT NULL,
  "website_url" VARCHAR(2048) NOT NULL,
  "callback_url" VARCHAR(2048),
  "description" VARCHAR(2000) NOT NULL,
  "requested_scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "approved_scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "status" "PartnerIntegrationStatus" NOT NULL DEFAULT 'PENDING',
  "review_note" VARCHAR(1000),
  "reviewed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "partner_integration_applications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "partner_integration_credentials" (
  "id" UUID NOT NULL,
  "application_id" UUID NOT NULL,
  "label" VARCHAR(80) NOT NULL,
  "client_id" VARCHAR(100) NOT NULL,
  "secret_hash" TEXT NOT NULL,
  "last_used_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3),
  "revoked_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "partner_integration_credentials_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "partner_integration_applications_business_id_key" ON "partner_integration_applications"("business_id");
CREATE INDEX "partner_integration_applications_status_created_at_idx" ON "partner_integration_applications"("status", "created_at");
CREATE INDEX "partner_integration_applications_requested_by_id_created_at_idx" ON "partner_integration_applications"("requested_by_id", "created_at");
CREATE UNIQUE INDEX "partner_integration_credentials_client_id_key" ON "partner_integration_credentials"("client_id");
CREATE INDEX "partner_integration_credentials_application_id_revoked_at_idx" ON "partner_integration_credentials"("application_id", "revoked_at");

ALTER TABLE "partner_integration_applications" ADD CONSTRAINT "partner_integration_applications_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "partner_integration_applications" ADD CONSTRAINT "partner_integration_applications_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "partner_integration_applications" ADD CONSTRAINT "partner_integration_applications_reviewed_by_id_fkey" FOREIGN KEY ("reviewed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "partner_integration_credentials" ADD CONSTRAINT "partner_integration_credentials_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "partner_integration_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
