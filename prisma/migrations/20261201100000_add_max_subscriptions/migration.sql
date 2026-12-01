-- Add MAX consumer subscription tiers and billing records.
ALTER TYPE "SubscriptionTier" ADD VALUE IF NOT EXISTS 'STUDENT';
ALTER TYPE "SubscriptionTier" ADD VALUE IF NOT EXISTS 'ULTRA';
ALTER TYPE "SubscriptionTier" ADD VALUE IF NOT EXISTS 'ONE';

CREATE TABLE IF NOT EXISTS "subscriptions" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "tier" "SubscriptionTier" NOT NULL,
  "billingInterval" TEXT NOT NULL DEFAULT 'monthly',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "provider" TEXT NOT NULL DEFAULT 'PAYSTACK',
  "providerCustomerCode" TEXT,
  "providerSubscriptionCode" TEXT,
  "currentPeriodStart" TIMESTAMP(3),
  "currentPeriodEnd" TIMESTAMP(3),
  "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "subscriptions_providerSubscriptionCode_key" ON "subscriptions"("providerSubscriptionCode");
CREATE INDEX IF NOT EXISTS "subscriptions_userId_status_idx" ON "subscriptions"("userId", "status");
CREATE INDEX IF NOT EXISTS "subscriptions_status_currentPeriodEnd_idx" ON "subscriptions"("status", "currentPeriodEnd");

CREATE TABLE IF NOT EXISTS "billing_payments" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "provider" TEXT NOT NULL DEFAULT 'PAYSTACK',
  "providerReference" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'NGN',
  "tier" "SubscriptionTier" NOT NULL,
  "billingInterval" TEXT NOT NULL DEFAULT 'monthly',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "checkoutUrl" TEXT,
  "paidAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "billing_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "billing_payments_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "billing_payments_providerReference_key" ON "billing_payments"("providerReference");
CREATE INDEX IF NOT EXISTS "billing_payments_userId_createdAt_idx" ON "billing_payments"("userId", "createdAt");
CREATE INDEX IF NOT EXISTS "billing_payments_status_createdAt_idx" ON "billing_payments"("status", "createdAt");
