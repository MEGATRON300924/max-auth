-- Max Code product entitlements and monthly usage accounting.
CREATE TABLE IF NOT EXISTS "max_code_subscriptions" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "purchaseSource" VARCHAR(24) NOT NULL,
  "status" VARCHAR(24) NOT NULL DEFAULT 'PENDING',
  "provider" VARCHAR(24) NOT NULL,
  "environment" VARCHAR(10) NOT NULL DEFAULT 'LIVE',
  "providerCustomerCode" TEXT,
  "providerSubscriptionCode" TEXT,
  "currentPeriodStart" TIMESTAMP(3),
  "currentPeriodEnd" TIMESTAMP(3),
  "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "max_code_subscriptions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "max_code_subscriptions_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "max_code_subscriptions_providerSubscriptionCode_key" ON "max_code_subscriptions"("providerSubscriptionCode");
CREATE INDEX IF NOT EXISTS "max_code_subscriptions_userId_status_environment_idx" ON "max_code_subscriptions"("userId", "status", "environment");
CREATE INDEX IF NOT EXISTS "max_code_subscriptions_status_currentPeriodEnd_idx" ON "max_code_subscriptions"("status", "currentPeriodEnd");

CREATE TABLE IF NOT EXISTS "max_code_usage_periods" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "periodStart" TIMESTAMP(3) NOT NULL,
  "periodEnd" TIMESTAMP(3) NOT NULL,
  "purchaseSource" VARCHAR(24) NOT NULL,
  "allowance" INTEGER NOT NULL,
  "usedRequests" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "max_code_usage_periods_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "max_code_usage_periods_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "max_code_usage_periods_allowance_check" CHECK ("allowance" > 0),
  CONSTRAINT "max_code_usage_periods_used_check" CHECK ("usedRequests" >= 0 AND "usedRequests" <= "allowance")
);
CREATE UNIQUE INDEX IF NOT EXISTS "max_code_usage_periods_userId_periodStart_key" ON "max_code_usage_periods"("userId", "periodStart");
CREATE INDEX IF NOT EXISTS "max_code_usage_periods_userId_periodEnd_idx" ON "max_code_usage_periods"("userId", "periodEnd");

CREATE TABLE IF NOT EXISTS "max_code_usage_events" (
  "id" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "periodId" UUID NOT NULL,
  "idempotencyKey" VARCHAR(160) NOT NULL,
  "status" VARCHAR(20) NOT NULL DEFAULT 'CONSUMED',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "max_code_usage_events_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "max_code_usage_events_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "max_code_usage_events_periodId_fkey" FOREIGN KEY ("periodId") REFERENCES "max_code_usage_periods"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "max_code_usage_events_userId_idempotencyKey_key" ON "max_code_usage_events"("userId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "max_code_usage_events_periodId_status_idx" ON "max_code_usage_events"("periodId", "status");
