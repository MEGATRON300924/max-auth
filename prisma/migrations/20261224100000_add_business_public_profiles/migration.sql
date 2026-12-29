ALTER TABLE "businesses"
  ADD COLUMN "public_profile_enabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "public_profile_tagline" VARCHAR(180),
  ADD COLUMN "public_profile_mission" VARCHAR(1000),
  ADD COLUMN "public_profile_launch_date" DATE,
  ADD COLUMN "public_profile_services" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN "public_profile_social_links" JSONB,
  ADD COLUMN "public_profile_published_at" TIMESTAMP(3);

CREATE INDEX "businesses_public_profile_enabled_status_idx"
  ON "businesses"("public_profile_enabled", "status");
