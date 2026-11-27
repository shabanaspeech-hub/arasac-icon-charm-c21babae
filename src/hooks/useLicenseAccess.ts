import { useCallback, useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';

const CACHE_KEY = 'voxaf-license-cache';
const OFFLINE_GRACE_MS = 24 * 60 * 60 * 1000;
const RECHECK_INTERVAL_MS = 15 * 60 * 1000;

type AccessState = 'checking' | 'locked' | 'granted';
type CachedAccess = { key: string; verifiedAt: string; expiresAt: string | null };
type ValidationResponse = {
  ok: boolean;
  status?: 'active' | 'paused' | 'revoked' | 'expired' | 'invalid';
  expiresAt?: string | null;
  remainingDays?: number | null;
  message?: string;
};

function readCache(): CachedAccess | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const candidate = parsed as Partial<CachedAccess>;
    if (typeof candidate.key !== 'string' || typeof candidate.verifiedAt !== 'string') return null;
    if (candidate.expiresAt !== null && typeof candidate.expiresAt !== 'string') return null;
    if (!Number.isFinite(Date.parse(candidate.verifiedAt))) return null;
    if (candidate.expiresAt && !Number.isFinite(Date.parse(candidate.expiresAt))) return null;
    return { key: candidate.key, verifiedAt: candidate.verifiedAt, expiresAt: candidate.expiresAt ?? null };
  } catch {
    return null;
  }
}

function clearCache() {
  try { localStorage.removeItem(CACHE_KEY); } catch { /* storage may be unavailable */ }
}

function isWithinOfflineGrace(cached: CachedAccess): boolean {
  const now = Date.now();
  const verifiedAt = Date.parse(cached.verifiedAt);
  const notExpired = cached.expiresAt === null || now < Date.parse(cached.expiresAt);
  return now >= verifiedAt && now - verifiedAt <= OFFLINE_GRACE_MS && notExpired;
}

export function useLicenseAccess() {
  const [state, setState] = useState<AccessState>('checking');
  const [message, setMessage] = useState('');
  const [remainingDays, setRemainingDays] = useState<number | null>(null);

  const verify = useCallback(async (rawKey: string, allowOffline: boolean) => {
    const key = rawKey.trim().toUpperCase();
    const cached = readCache();
    const { data, error } = await supabase.functions.invoke<ValidationResponse>('license-access', {
      body: { action: 'validate', key },
    });

    if (error) {
      if (allowOffline && cached?.key === key && isWithinOfflineGrace(cached)) {
        setState('granted');
        setMessage('');
        return true;
      }
      setState('locked');
      setMessage('Connect to the internet so VOXAFIA can check this key, then try again.');
      return false;
    }

    if (data?.ok) {
      const nextCache: CachedAccess = {
        key,
        verifiedAt: new Date().toISOString(),
        expiresAt: data.expiresAt ?? null,
      };
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(nextCache)); } catch { /* access still works for this session */ }
      setState('granted');
      setMessage('');
      setRemainingDays(data.remainingDays ?? null);
      return true;
    }

    clearCache();
    setRemainingDays(null);
    setState('locked');
    setMessage(data?.message || 'That key is not active. Check it or contact Spectra Speech.');
    return false;
  }, []);

  useEffect(() => {
    const cached = readCache();
    if (!cached) {
      setState('locked');
      return;
    }
    void verify(cached.key, true);
  }, [verify]);

  useEffect(() => {
    if (state !== 'granted') return;
    const recheck = () => {
      if (document.visibilityState === 'visible') {
        const cached = readCache();
        if (cached) void verify(cached.key, true);
      }
    };
    const interval = window.setInterval(recheck, RECHECK_INTERVAL_MS);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [state, verify]);

  const submitKey = useCallback(async (key: string) => {
    setState('checking');
    setMessage('');
    return verify(key, false);
  }, [verify]);

  return { state, message, remainingDays, submitKey };
}