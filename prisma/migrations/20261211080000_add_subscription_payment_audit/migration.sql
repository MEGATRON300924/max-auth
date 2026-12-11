CREATE TABLE "subscription_payments" (
  "id" UUID NOT NULL,
  "subscriptionId" UUID NOT NULL,
  "provider" VARCHAR(24) NOT NULL DEFAULT 'PAYSTACK',
  "environment" VARCHAR(10) NOT NULL DEFAULT 'LIVE',
  "providerReference" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'SUCCESS',
  "paidAt" TIMESTAMP(3) NOT NULL,
  "periodStart" TIMESTAMP(3),
  "periodEnd" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "subscription_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "subscription_payments_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "subscription_payments_providerReference_key" ON "subscription_payments"("providerReference");
CREATE INDEX "subscription_payments_subscriptionId_paidAt_idx" ON "subscription_payments"("subscriptionId", "paidAt");
CREATE INDEX "subscription_payments_environment_createdAt_idx" ON "subscription_payments"("environment", "createdAt");

CREATE TABLE "paystack_webhook_events" (
  "id" UUID NOT NULL,
  "environment" VARCHAR(10) NOT NULL,
  "idempotencyKey" VARCHAR(64) NOT NULL,
  "eventType" VARCHAR(64) NOT NULL,
  "subscriptionCode" TEXT,
  "transactionReference" TEXT,
  "payload" JSONB NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'PROCESSING',
  "attempts" INTEGER NOT NULL DEFAULT 1,
  "processedAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "paystack_webhook_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "paystack_webhook_events_idempotencyKey_key" ON "paystack_webhook_events"("idempotencyKey");
CREATE INDEX "paystack_webhook_events_subscriptionCode_createdAt_idx" ON "paystack_webhook_events"("subscriptionCode", "createdAt");
CREATE INDEX "paystack_webhook_events_status_updatedAt_idx" ON "paystack_webhook_events"("status", "updatedAt");
