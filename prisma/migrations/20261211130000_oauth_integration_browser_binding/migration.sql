ALTER TABLE public.oauth_integration_states
  ADD COLUMN IF NOT EXISTS browser_binding_hash VARCHAR(64);
