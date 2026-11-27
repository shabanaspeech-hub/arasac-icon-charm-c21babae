CREATE TABLE public.voxaf_access_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  key_hash text NOT NULL UNIQUE,
  key_hint text NOT NULL,
  duration_days integer,
  status text NOT NULL DEFAULT 'active',
  activated_at timestamptz,
  expires_at timestamptz,
  paused_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  CONSTRAINT voxaf_access_keys_status_check CHECK (status IN ('active', 'paused', 'revoked')),
  CONSTRAINT voxaf_access_keys_duration_days_check CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 36500)
);

GRANT ALL ON public.voxaf_access_keys TO service_role;

ALTER TABLE public.voxaf_access_keys ENABLE ROW LEVEL SECURITY;