ALTER TABLE "oauth_integration_states"
ADD COLUMN "requested_scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
