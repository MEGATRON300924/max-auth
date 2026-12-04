ALTER TABLE "partner_integration_applications" ADD COLUMN "oauth_client_id" UUID;
CREATE UNIQUE INDEX "partner_integration_applications_oauth_client_id_key" ON "partner_integration_applications"("oauth_client_id");
ALTER TABLE "partner_integration_applications" ADD CONSTRAINT "partner_integration_applications_oauth_client_id_fkey" FOREIGN KEY ("oauth_client_id") REFERENCES "oauth_clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;
