// Runs before any test file is imported (see jest.config.js -> setupFiles).
// config/env.ts throws at import time if required vars are missing, and
// several security/service modules import env transitively — so these
// dummy values must be in place before Jest loads any test file.

process.env.NODE_ENV = process.env.NODE_ENV || "test";
process.env.DATABASE_URL =
  process.env.DATABASE_URL || "postgresql://test:test@localhost:5432/test";
process.env.JWT_ACCESS_SECRET =
  process.env.JWT_ACCESS_SECRET || "test_access_secret_test_access_secret";
process.env.JWT_REFRESH_SECRET =
  process.env.JWT_REFRESH_SECRET || "test_refresh_secret_test_refresh_secret";
process.env.MFA_ENCRYPTION_KEY =
  process.env.MFA_ENCRYPTION_KEY || "test_mfa_encryption_secret_distinct_from_refresh";
process.env.CSRF_SECRET = process.env.CSRF_SECRET || "test_csrf_secret_test_csrf_secret";

process.env.PAYSTACK_SECRET_KEY = process.env.PAYSTACK_SECRET_KEY || "test_paystack_secret_key_for_signature_tests";
process.env.PAYSTACK_WEBHOOK_SECRET = process.env.PAYSTACK_WEBHOOK_SECRET || "whsec_test_signing_secret_for_signature_tests";

process.env.SPOTIFY_CLIENT_ID = process.env.SPOTIFY_CLIENT_ID || "test-spotify-client";
process.env.SPOTIFY_CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET || "test-spotify-secret";
process.env.SPOTIFY_REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI || "https://auth.example.test/api/v1/connected-accounts/spotify/callback";
process.env.SPOTIFY_TOKEN_ENCRYPTION_KEY = process.env.SPOTIFY_TOKEN_ENCRYPTION_KEY || "test-spotify-encryption-key";
