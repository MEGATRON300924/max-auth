-- Keep newsletter subscribers completely separate from MAX Auth identities.
CREATE TABLE IF NOT EXISTS public.newsletter_subscribers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email VARCHAR(255) NOT NULL UNIQUE,
  user_type VARCHAR(32) NOT NULL DEFAULT 'Newsletter',
  source VARCHAR(100) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
  subscribed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  unsubscribed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT newsletter_subscribers_user_type_check CHECK (user_type = 'Newsletter'),
  CONSTRAINT newsletter_subscribers_status_check CHECK (status IN ('ACTIVE', 'UNSUBSCRIBED'))
);
CREATE INDEX IF NOT EXISTS newsletter_subscribers_status_subscribed_idx
  ON public.newsletter_subscribers(status, subscribed_at DESC);
CREATE INDEX IF NOT EXISTS newsletter_subscribers_source_subscribed_idx
  ON public.newsletter_subscribers(source, subscribed_at DESC);

ALTER TABLE public.admin_broadcast_recipients
  ALTER COLUMN user_id DROP NOT NULL;
ALTER TABLE public.admin_broadcast_recipients
  ADD COLUMN IF NOT EXISTS newsletter_subscriber_id UUID
  REFERENCES public.newsletter_subscribers(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS admin_broadcast_recipients_broadcast_newsletter_key
  ON public.admin_broadcast_recipients(broadcast_id, newsletter_subscriber_id);
CREATE INDEX IF NOT EXISTS admin_broadcast_recipients_newsletter_created_idx
  ON public.admin_broadcast_recipients(newsletter_subscriber_id, created_at);
ALTER TABLE public.admin_broadcast_recipients
  ADD CONSTRAINT admin_broadcast_recipients_exactly_one_target_check
  CHECK ((user_id IS NOT NULL AND newsletter_subscriber_id IS NULL)
      OR (user_id IS NULL AND newsletter_subscriber_id IS NOT NULL));

ALTER TABLE public.admin_broadcast_recipients
  ADD COLUMN IF NOT EXISTS unsubscribe_token_hash VARCHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS admin_broadcast_recipients_unsubscribe_token_hash_key
  ON public.admin_broadcast_recipients(unsubscribe_token_hash);

-- The new address table is never available to public Supabase Data API roles.
ALTER TABLE public.newsletter_subscribers ENABLE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.newsletter_subscribers FROM anon';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.newsletter_subscribers FROM authenticated';
  END IF;
END
$$;

ALTER TABLE public.admin_broadcasts
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS admin_broadcasts_idempotency_key_key
  ON public.admin_broadcasts(idempotency_key);
