ALTER TABLE public.voxaf_access_keys
  ADD COLUMN IF NOT EXISTS device_hash text;

COMMENT ON COLUMN public.voxaf_access_keys.device_hash IS 'SHA-256 hash of the first browser installation allowed to use this key; owner can reset it.';

CREATE TABLE public.voxaf_admin_sessions (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz NOT NULL DEFAULT now()
);
GRANT ALL ON public.voxaf_admin_sessions TO service_role;
ALTER TABLE public.voxaf_admin_sessions ENABLE ROW LEVEL SECURITY;

CREATE TABLE public.voxaf_admin_pin_attempts (
  ip_hash text PRIMARY KEY,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  failure_count integer NOT NULL DEFAULT 0,
  blocked_until timestamptz
);
GRANT ALL ON public.voxaf_admin_pin_attempts TO service_role;
ALTER TABLE public.voxaf_admin_pin_attempts ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.record_voxaf_admin_pin_attempt(p_ip_hash text, p_succeeded boolean)
RETURNS TABLE(is_blocked boolean, failure_count integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_blocked_until timestamptz;
  v_failure_count integer;
BEGIN
  IF p_succeeded THEN
    DELETE FROM public.voxaf_admin_pin_attempts WHERE ip_hash = p_ip_hash;
    RETURN QUERY SELECT false, 0;
    RETURN;
  END IF;

  INSERT INTO public.voxaf_admin_pin_attempts AS attempts (ip_hash, window_started_at, failure_count, blocked_until)
  VALUES (p_ip_hash, now(), 1, NULL)
  ON CONFLICT (ip_hash) DO UPDATE SET
    failure_count = CASE
      WHEN attempts.window_started_at <= now() - interval '15 minutes' THEN 1
      ELSE attempts.failure_count + 1
    END,
    window_started_at = CASE
      WHEN attempts.window_started_at <= now() - interval '15 minutes' THEN now()
      ELSE attempts.window_started_at
    END,
    blocked_until = CASE
      WHEN (CASE
        WHEN attempts.window_started_at <= now() - interval '15 minutes' THEN 1
        ELSE attempts.failure_count + 1
      END) >= 5 THEN now() + interval '15 minutes'
      ELSE NULL
    END
  RETURNING attempts.blocked_until, attempts.failure_count
  INTO v_blocked_until, v_failure_count;

  RETURN QUERY SELECT COALESCE(v_blocked_until > now(), false), v_failure_count;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.record_voxaf_admin_pin_attempt(text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_voxaf_admin_pin_attempt(text, boolean) TO service_role;