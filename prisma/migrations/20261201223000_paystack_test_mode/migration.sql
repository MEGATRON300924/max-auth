-- Separate Paystack test transactions and subscriptions from live billing.
ALTER TABLE "billing_payments" ADD COLUMN "environment" VARCHAR(10) NOT NULL DEFAULT 'LIVE';
ALTER TABLE "subscriptions" ADD COLUMN "environment" VARCHAR(10) NOT NULL DEFAULT 'LIVE';

CREATE TABLE "system_settings" (
  "key" VARCHAR(100) NOT NULL,
  "value" JSONB NOT NULL,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "system_settings_pkey" PRIMARY KEY ("key")
);
