import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders } from 'npm:@supabase/supabase-js@2/cors';
import { z } from 'npm:zod@3.25.76';

const requestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('validate'), key: z.string().trim().min(8).max(100) }),
  z.object({ action: z.literal('admin-list') }),
  z.object({ action: z.literal('admin-create'), durationDays: z.number().int().min(1).max(36500).nullable() }),
  z.object({ action: z.literal('admin-status'), id: z.string().uuid(), status: z.enum(['active', 'paused']) }),
  z.object({ action: z.literal('admin-extend'), id: z.string().uuid(), days: z.number().int().min(1).max(36500) }),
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
};

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function hashKey(key: string): Promise<string> {
  const bytes = new TextEncoder().encode(key.trim().toUpperCase());
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function createKeyCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  const groups = hex.match(/.{1,4}/g) ?? [];
  return `VOX-${groups.join('-')}`;
}

function failure(status: string, message: string) {
  return json({ ok: false, status, message });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ message: 'Method not allowed.' }, 405);

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return json({ message: 'Invalid request.' }, 400);
  }

  const parsed = requestSchema.safeParse(rawBody);
  if (!parsed.success) return json({ message: 'Please check the request and try again.' }, 400);

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !anonKey || !serviceRoleKey) return json({ message: 'Access checks are temporarily unavailable.' }, 503);

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const action = parsed.data.action;

  if (action.startsWith('admin-')) {
    const ownerEmail = Deno.env.get('VOXAFIA_OWNER_EMAIL')?.trim().toLowerCase();
    if (!ownerEmail) return json({ message: 'Owner access has not been configured yet.' }, 503);

    const authHeader = req.headers.get('Authorization');
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : '';
    if (!token) return json({ message: 'Sign in to manage access keys.' }, 401);

    const authClient = createClient(supabaseUrl, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data: claimsData, error: claimsError } = await authClient.auth.getClaims(token);
    const userEmail = typeof claimsData?.claims?.email === 'string' ? claimsData.claims.email.toLowerCase() : '';
    if (claimsError || !userEmail) return json({ message: 'Please sign in again to manage access keys.' }, 401);
    if (userEmail !== ownerEmail) return json({ message: 'This account is not allowed to manage VOXAFIA keys.' }, 403);
  }

  try {
    if (action === 'validate') {
      const keyHash = await hashKey(parsed.data.key);
      const { data: found, error } = await adminClient
        .from('voxaf_access_keys')
        .select('id,key_hash,key_hint,duration_days,status,activated_at,expires_at,paused_at,created_at,last_used_at')
        .eq('key_hash', keyHash)
        .maybeSingle();
      if (error) return json({ message: 'Access could not be checked right now.' }, 503);
      if (!found) return failure('invalid', 'That key was not found. Check it and try again.');

      let row = found as AccessKeyRow;
      if (row.status === 'paused') return failure('paused', 'This access key is paused. Please contact Spectra Speech.');
      if (row.status === 'revoked') return failure('revoked', 'This access key is no longer active. Please contact Spectra Speech.');

      if (!row.activated_at) {
        const now = new Date();
        const expiresAt = row.duration_days === null
          ? null
          : new Date(now.getTime() + row.duration_days * 24 * 60 * 60 * 1000).toISOString();
        const { data: activated, error: activateError } = await adminClient
          .from('voxaf_access_keys')
          .update({ activated_at: now.toISOString(), expires_at: expiresAt, last_used_at: now.toISOString() })
          .eq('id', row.id)
          .eq('status', 'active')
          .is('activated_at', null)
          .select('id,key_hash,key_hint,duration_days,status,activated_at,expires_at,paused_at,created_at,last_used_at')
          .maybeSingle();
        if (activateError) return json({ message: 'Access could not be checked right now.' }, 503);
        if (activated) row = activated as AccessKeyRow;
        else {
          const { data: refreshed, error: refreshError } = await adminClient
            .from('voxaf_access_keys')
            .select('id,key_hash,key_hint,duration_days,status,activated_at,expires_at,paused_at,created_at,last_used_at')
            .eq('id', row.id)
            .maybeSingle();
          if (refreshError || !refreshed) return json({ message: 'Access could not be checked right now.' }, 503);
          row = refreshed as AccessKeyRow;
        }
      }

      if (row.status === 'paused') return failure('paused', 'This access key is paused. Please contact Spectra Speech.');
      if (row.status === 'revoked') return failure('revoked', 'This access key is no longer active. Please contact Spectra Speech.');
      const now = new Date();
      if (row.expires_at && Date.parse(row.expires_at) <= now.getTime()) {
        return failure('expired', 'This access period has ended. Please contact Spectra Speech.');
      }

      await adminClient.from('voxaf_access_keys').update({ last_used_at: now.toISOString() }).eq('id', row.id);
      const remainingDays = row.expires_at
        ? Math.max(0, Math.ceil((Date.parse(row.expires_at) - now.getTime()) / (24 * 60 * 60 * 1000)))
        : null;
      return json({ ok: true, status: 'active', expiresAt: row.expires_at, remainingDays });
    }

    if (action === 'admin-list') {
      const { data, error } = await adminClient
        .from('voxaf_access_keys')
        .select('id,key_hint,duration_days,status,activated_at,expires_at,paused_at,created_at,last_used_at')
        .order('created_at', { ascending: false });
      if (error) return json({ message: 'Keys could not be loaded. Try again.' }, 503);
      return json({ keys: data ?? [] });
    }

    if (action === 'admin-create') {
      const code = createKeyCode();
      const { error } = await adminClient.from('voxaf_access_keys').insert({
        key_hash: await hashKey(code),
        key_hint: `VOX-${code.slice(4, 8)}-…`,
        duration_days: parsed.data.durationDays,
      });
      if (error) return json({ message: 'A key could not be created. Please try again.' }, 503);
      return json({ key: code });
    }

    if (action === 'admin-status') {
      const { data: row, error: fetchError } = await adminClient
        .from('voxaf_access_keys')
        .select('id,status,expires_at,paused_at')
        .eq('id', parsed.data.id)
        .maybeSingle();
      if (fetchError || !row) return json({ message: 'That key could not be found.' }, 404);
      if (row.status === 'revoked') return json({ message: 'That key can no longer be changed.' }, 400);

      const now = new Date();
      const updates: { status: 'active' | 'paused'; paused_at: string | null; expires_at?: string | null } = {
        status: parsed.data.status,
        paused_at: parsed.data.status === 'paused' ? row.paused_at ?? now.toISOString() : null,
      };
      if (parsed.data.status === 'active' && row.status === 'paused' && row.paused_at && row.expires_at) {
        const pausedFor = Math.max(0, now.getTime() - Date.parse(row.paused_at));
        updates.expires_at = new Date(Date.parse(row.expires_at) + pausedFor).toISOString();
      }
      const { error } = await adminClient.from('voxaf_access_keys').update(updates).eq('id', row.id);
      if (error) return json({ message: 'The key status could not be changed.' }, 503);
      return json({ ok: true });
    }

    if (action === 'admin-extend') {
      const { data: row, error: fetchError } = await adminClient
        .from('voxaf_access_keys')
        .select('id,status,duration_days,activated_at,expires_at')
        .eq('id', parsed.data.id)
        .maybeSingle();
      if (fetchError || !row) return json({ message: 'That key could not be found.' }, 404);
      if (row.status === 'revoked' || row.duration_days === null) {
        return json({ message: 'Unlimited keys do not need extra days.' }, 400);
      }

      const extension = parsed.data.days;
      const updates: { duration_days?: number; expires_at?: string } = {};
      if (row.expires_at && row.activated_at) {
        const baseTime = Math.max(Date.now(), Date.parse(row.expires_at));
        updates.expires_at = new Date(baseTime + extension * 24 * 60 * 60 * 1000).toISOString();
      } else {
        updates.duration_days = row.duration_days + extension;
      }
      const { error } = await adminClient.from('voxaf_access_keys').update(updates).eq('id', row.id);
      if (error) return json({ message: 'The access period could not be extended.' }, 503);
      return json({ ok: true });
    }

    return json({ message: 'Unknown request.' }, 400);
  } catch {
    return json({ message: 'Access could not be checked right now.' }, 503);
  }
});