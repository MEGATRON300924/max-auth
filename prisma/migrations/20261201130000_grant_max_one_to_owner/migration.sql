-- Permanently assign MAX One to the primary MAX ecosystem owner.
-- The API also enforces this owner entitlement so billing records cannot downgrade it.
UPDATE "users"
SET "subscriptionTier" = 'ONE',
    "updatedAt" = CURRENT_TIMESTAMP
WHERE LOWER("username") = 'zionopaaje';
