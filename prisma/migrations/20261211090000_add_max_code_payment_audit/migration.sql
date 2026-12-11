CREATE TABLE "max_code_payments" (
  "id" UUID NOT NULL,
  "maxCodeSubscriptionId" UUID NOT NULL,
  "providerReference" TEXT NOT NULL,
  "amountMinor" INTEGER NOT NULL,
  "currency" VARCHAR(3) NOT NULL,
  "status" VARCHAR(16) NOT NULL DEFAULT 'SUCCESS',
  "paidAt" TIMESTAMP(3) NOT NULL,
  "periodStart" TIMESTAMP(3),
  "periodEnd" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "max_code_payments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "max_code_payments_maxCodeSubscriptionId_fkey" FOREIGN KEY ("maxCodeSubscriptionId") REFERENCES "max_code_subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "max_code_payments_providerReference_key" ON "max_code_payments"("providerReference");
CREATE INDEX "max_code_payments_maxCodeSubscriptionId_paidAt_idx" ON "max_code_payments"("maxCodeSubscriptionId", "paidAt");
