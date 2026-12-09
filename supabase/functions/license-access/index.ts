import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3.25.76';
import { decideDeviceBinding } from './device-binding.ts';

const sessionTokenSchema = z.string().min(32).max(128);
const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('validate'), key: z.string().trim().min(8).max(100), installationId: z.string().trim().min(16).max(200) }),
  z.object({ action: z.literal('owner-login'), pin: z.string().min(1).max(128) }),
  z.object({ action: z.literal('owner-check'), sessionToken: sessionTokenSchema }),
  z.object({ action: z.literal('owner-logout'), sessionToken: sessionTokenSchema }),
  z.object({ action: z.literal('admin-list'), sessionToken: sessionTokenSchema }),
  z.object({ action: z.literal('admin-create'), sessionToken: sessionTokenSchema, durationDays: z.number().int().min(1).max(36500).nullable() }),
  z.object({ action: z.literal('admin-status'), sessionToken: sessionTokenSchema, id: z.string().uuid(), status: z.enum(['active', 'paused']) }),
  z.object({ action: z.literal('admin-extend'), sessionToken: sessionTokenSchema, id: z.string().uuid(), days: z.number().int().min(1).max(36500) }),
  z.object({ action: z.literal('admin-reset-device'), sessionToken: sessionTokenSchema, id: z.string().uuid() }),
]);

type AccessKeyRow = {
  id: string;
  key_hash: string;
  key_hint: string;
  duration_days: number | null;
  status: 'active' | 'paused' | 'revoked';
  activated_at: string | null;
  expires_at: string | null;
  paused_at: string | null;
  created_at: string;
  last_used_at: string | null;
  device_hash: string | null;
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function hashText(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) difference |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return difference === 0;
}

function createKeyCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `VOX-${(hex.match(/.{1,4}/g) ?? []).join('-')}`;
}

function createSessionToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function getClientIp(req: Request): string {
  const forwarded = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return req.headers.get('cf-connecting-ip')?.trim() || forwarded || 'unknown';
}

async function findValidAdminSession(admin: ReturnType<typeof createClient>, token: string) {
  const tokenHash = await hashText(token);
  const now = new Date().toISOString();
  const { data, error } = await admin
    .from('voxaf_admin_sessions')
    .select('token_hash,expires_at')
    .eq('token_hash', tokenHash)
    .gt('expires_at', now)
    .maybeSingle();
  if (error || !data) return null;
  await admin.from('voxaf_admin_sessions').update({ last_used_at: now }).eq('token_hash', tokenHash);
  return data as { token_hash: string; expires_at: string };
}

async function validateLicense(admin: ReturnType<typeof createClient>, key: string, installationId: string) {
  const keyHash = await hashText(key.trim().toUpperCase());
  const { data: found, error } = await admin
    .from('voxaf_access_keys')
    .select('id,key_hash,key_hint,duration_days,status,activated_at,expires_at,paused_at,created_at,last_used_at,device_hash')
    .eq('key_hash', keyHash)
    .maybeSingle();
  if (error) return json({ ok: false, message: 'Access could not be checked right now. Please try again.' }, 503);
  if (!found) return json({ ok: false, status: 'invalid', message: 'That key was not found. Check it and try again.' });

  let row = found as AccessKeyRow;
  if (row.status === 'paused') return json({ ok: false, status: 'paused', message: 'This access key is paused. Please contact Spectra Speech.' });
  if (row.status === 'revoked') return json({ ok: false, status: 'revoked', message: 'This access key is no longer active. Please contact Spectra Speech.' });

  const now = new Date();
  if (row.expires_at && Date.parse(row.expires_at) <= now.getTime()) {
    return json({ ok: false, status: 'expired', message: 'This access period has ended. Please contact Spectra Speech.' });
  }

  const candidateHash = await hashText(installationId);
  const decision = decideDeviceBinding(row.device_hash, candidateHash);
  if (decision === 'reject') {
    return json({
      ok: false,
      status: 'device_mismatch',
      message: 'This key is already active on another device. Contact Spectra Speech to reset it for a replacement device.',
    });
  }

  if (decision === 'bind') {
    const activatedAt = row.activated_at ?? now.toISOString();
    const expiresAt = row.expires_at ?? (row.duration_days === null
      ? null
      : new Date(now.getTime() + row.duration_days * 24 * 60 * 60 * 1000).toISOString());
    const { data: bound, error: bindError } = await admin
      .from('voxaf_access_keys')
      .update({ device_hash: candidateHash, activated_at: activatedAt, expires_at: expiresAt, last_used_at: now.toISOString() })
      .eq('id', row.id)
      .eq('status', 'active')
      .is('device_hash', null)
      .select('id,key_hash,key_hint,duration_days,status,activated_at,expires_at,paused_at,created_at,last_used_at,device_hash')
      .maybeSingle();
    if (bindError) return json({ ok: false, message: 'Access could not be checked right now. Please try again.' }, 503);
    if (bound) {
      row = bound as AccessKeyRow;
    } else {
      const { data: refreshed, error: refreshError } = await admin
        .from('voxaf_access_keys')
        .select('id,key_hash,key_hint,duration_days,status,activated_at,expires_at,paused_at,created_at,last_used_at,device_hash')
        .eq('id', row.id)
        .maybeSingle();
      if (refreshError || !refreshed) return json({ ok: false, message: 'Access could not be checked right now. Please try again.' }, 503);
      row = refreshed as AccessKeyRow;
      if (decideDeviceBinding(row.device_hash, candidateHash) === 'reject') {
        return json({
          ok: false,
          status: 'device_mismatch',
          message: 'This key is already active on another device. Contact Spectra Speech to reset it for a replacement device.',
        });
      }
    }
  }

  if (row.status !== 'active') return json({ ok: false, status: row.status, message: 'This access key is not active. Please contact Spectra Speech.' });
  if (row.expires_at && Date.parse(row.expires_at) <= Date.now()) {
    return json({ ok: false, status: 'expired', message: 'This access period has ended. Please contact Spectra Speech.' });
  }

  const checkedAt = new Date();
  const { error: lastUsedError } = await admin
    .from('voxaf_access_keys')
    .update({ last_used_at: checkedAt.toISOString() })
    .eq('id', row.id)
    .eq('device_hash', candidateHash)
    .eq('status', 'active');
  if (lastUsedError) return json({ ok: false, message: 'Access could not be checked right now. Please try again.' }, 503);

  const remainingDays = row.expires_at
    ? Math.max(0, Math.ceil((Date.parse(row.expires_at) - checkedAt.getTime()) / (24 * 60 * 60 * 1000)))
    : null;
  return json({ ok: true, status: 'active', expiresAt: row.expires_at, remainingDays });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ ok: false, message: 'Method not allowed.' }, 405);

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return json({ ok: false, message: 'Invalid request.' }, 400);
  }
  const parsed = requestSchema.safeParse(rawBody);
  if (!parsed.success) return json({ ok: false, message: 'Please check the request and try again.' }, 400);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) return json({ ok: false, message: 'Access checks are temporarily unavailable.' }, 503);
  const admin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const action = parsed.data.action;

  try {
    if (action === 'validate') return await validateLicense(admin, parsed.data.key, parsed.data.installationId);

    if (action === 'owner-login') {
      const ownerPin = Deno.env.get('VOXAFIA_OWNER_PIN');
      if (!ownerPin) return json({ ok: false, message: 'Owner access has not been configured yet.' }, 503);

      const ipHash = await hashText(await hashText(getClientIp(req)));
      const { data: attempt, error: attemptError } = await admin
        .from('voxaf_admin_pin_attempts')
        .select('blocked_until')
        .eq('ip_hash', ipHash)
        .maybeSingle();
      if (attemptError) return json({ ok: false, message: 'Owner access is temporarily unavailable.' }, 503);
      if (attempt?.blocked_until && Date.parse(attempt.blocked_until) > Date.now()) {
        return json({ ok: false, locked: true, message: 'Too many attempts. Please wait a little before trying again.' });
      }

      const pinMatches = constantTimeEqual(parsed.data.pin, ownerPin);
      const { data: attempts, error: rateError } = await admin.rpc('record_voxaf_admin_pin_attempt', {
        p_ip_hash: ipHash,
        p_succeeded: pinMatches,
      });
      if (rateError) return json({ ok: false, message: 'Owner access is temporarily unavailable.' }, 503);
      if (!pinMatches) {
        const result = Array.isArray(attempts) ? attempts[0] : null;
        return json({
          ok: false,
          locked: Boolean(result?.is_blocked),
          message: result?.is_blocked
            ? 'Too many attempts. Please wait a little before trying again.'
            : 'That owner PIN was not correct. Please try again.',
        });
      }

      const token = createSessionToken();
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const { error: sessionError } = await admin.from('voxaf_admin_sessions').insert({
        token_hash: await hashText(token),
        expires_at: expiresAt,
      });
      if (sessionError) return json({ ok: false, message: 'Owner access could not be started. Please try again.' }, 503);
      return json({ ok: true, sessionToken: token, expiresAt });
    }

    const sessionToken = parsed.data.sessionToken;
    const session = await findValidAdminSession(admin, sessionToken);
    if (!session) {
      return json({ ok: false, status: 'owner_session_expired', message: 'Your owner session has expired. Enter the owner PIN again.' });
    }

    if (action === 'owner-check') return json({ ok: true, expiresAt: session.expires_at });
    if (action === 'owner-logout') {
      await admin.from('voxaf_admin_sessions').delete().eq('token_hash', session.token_hash);
      return json({ ok: true });
    }

    if (action === 'admin-list') {
      const { data, error } = await admin
        .from('voxaf_access_keys')
        .select('id,key_hint,duration_days,status,activated_at,expires_at,paused_at,created_at,last_used_at,device_hash')
        .order('created_at', { ascending: false });
      if (error) return json({ ok: false, message: 'Keys could not be loaded. Please try again.' }, 503);
      const keys = (data ?? []).map(({ device_hash, ...row }) => ({ ...row, device_bound: Boolean(device_hash) }));
      return json({ ok: true, keys });
    }

    if (action === 'admin-create') {
      const code = createKeyCode();
      const { error } = await admin.from('voxaf_access_keys').insert({
        key_hash: await hashText(code),
        key_hint: `VOX-${code.slice(4, 8)}-…`,
        duration_days: parsed.data.durationDays,
      });
      if (error) return json({ ok: false, message: 'A key could not be created. Please try again.' }, 503);
      return json({ ok: true, key: code });
    }

    if (action === 'admin-status') {
      const { data: row, error: fetchError } = await admin
        .from('voxaf_access_keys')
        .select('id,status,expires_at,paused_at')
        .eq('id', parsed.data.id)
        .maybeSingle();
      if (fetchError || !row) return json({ ok: false, message: 'That key could not be found.' });
      if (row.status === 'revoked') return json({ ok: false, message: 'That key can no longer be changed.' });

      const now = new Date();
      const updates: { status: 'active' | 'paused'; paused_at: string | null; expires_at?: string | null } = {
        status: parsed.data.status,
        paused_at: parsed.data.status === 'paused' ? row.paused_at ?? now.toISOString() : null,
      };
      if (parsed.data.status === 'active' && row.status === 'paused' && row.paused_at && row.expires_at) {
        const pausedFor = Math.max(0, now.getTime() - Date.parse(row.paused_at));
        updates.expires_at = new Date(Date.parse(row.expires_at) + pausedFor).toISOString();
      }
      const { error } = await admin.from('voxaf_access_keys').update(updates).eq('id', row.id);
      if (error) return json({ ok: false, message: 'The key status could not be changed.' }, 503);
      return json({ ok: true });
    }

    if (action === 'admin-extend') {
      const { data: row, error: fetchError } = await admin
        .from('voxaf_access_keys')
        .select('id,status,duration_days,activated_at,expires_at')
        .eq('id', parsed.data.id)
        .maybeSingle();
      if (fetchError || !row) return json({ ok: false, message: 'That key could not be found.' });
      if (row.status === 'revoked' || row.duration_days === null) {
        return json({ ok: false, message: 'Unlimited keys do not need extra days.' });
      }

      const updates: { duration_days?: number; expires_at?: string } = {};
      if (row.expires_at && row.activated_at) {
        const baseTime = Math.max(Date.now(), Date.parse(row.expires_at));
        updates.expires_at = new Date(baseTime + parsed.data.days * 24 * 60 * 60 * 1000).toISOString();
      } else {
        updates.duration_days = row.duration_days + parsed.data.days;
      }
      const { error } = await admin.from('voxaf_access_keys').update(updates).eq('id', row.id);
      if (error) return json({ ok: false, message: 'The access period could not be extended.' }, 503);
      return json({ ok: true });
    }

    if (action === 'admin-reset-device') {
      const { data, error } = await admin
        .from('voxaf_access_keys')
        .update({ device_hash: null })
        .eq('id', parsed.data.id)
        .select('id')
        .maybeSingle();
      if (error || !data) return json({ ok: false, message: 'That key could not be found or reset.' }, 503);
      return json({ ok: true });
    }

    return json({ ok: false, message: 'Unknown request.' }, 400);
  } catch {
    return json({ ok: false, message: 'Access could not be checked right now. Please try again.' }, 503);
  }
});