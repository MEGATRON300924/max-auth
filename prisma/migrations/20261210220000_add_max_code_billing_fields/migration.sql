-- Extend Max Code subscriptions with provider checkout and recurring billing metadata.
ALTER TABLE "max_code_subscriptions"
  ADD COLUMN IF NOT EXISTS "providerReference" TEXT,
  ADD COLUMN IF NOT EXISTS "providerPlanCode" TEXT,
  ADD COLUMN IF NOT EXISTS "providerEmailToken" TEXT,
  ADD COLUMN IF NOT EXISTS "amountMinor" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "currency" VARCHAR(3) NOT NULL DEFAULT 'NGN',
  ADD COLUMN IF NOT EXISTS "checkoutUrl" TEXT,
  ADD COLUMN IF NOT EXISTS "billingInterval" VARCHAR(16) NOT NULL DEFAULT 'monthly';

CREATE UNIQUE INDEX IF NOT EXISTS "max_code_subscriptions_providerReference_key"
  ON "max_code_subscriptions"("providerReference");
