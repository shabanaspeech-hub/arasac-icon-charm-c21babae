import { describe, expect, it } from 'vitest';
import { decideDeviceBinding } from '../../supabase/functions/license-access/device-binding';
import { isWithinOfflineGrace, remainingLicenseDays } from '@/lib/licenseAccessRules';

describe('license access rules', () => {
  const now = Date.parse('2026-12-09T12:00:00.000Z');

  it('binds an unused key to its first installation', () => {
    expect(decideDeviceBinding(null, 'device-a-hash')).toBe('bind');
  });

  it('allows the same installation to reuse its key', () => {
    expect(decideDeviceBinding('device-a-hash', 'device-a-hash')).toBe('allow');
  });

  it('rejects a second installation until the owner resets the binding', () => {
    expect(decideDeviceBinding('device-a-hash', 'device-b-hash')).toBe('reject');
  });

  it('allows cached access within the 24-hour offline grace only before license expiry', () => {
    expect(isWithinOfflineGrace({ key: 'VOX-KEY', verifiedAt: new Date(now - 23 * 60 * 60 * 1000).toISOString(), expiresAt: null }, now)).toBe(true);
    expect(isWithinOfflineGrace({ key: 'VOX-KEY', verifiedAt: new Date(now - 25 * 60 * 60 * 1000).toISOString(), expiresAt: null }, now)).toBe(false);
    expect(isWithinOfflineGrace({ key: 'VOX-KEY', verifiedAt: new Date(now - 60 * 60 * 1000).toISOString(), expiresAt: new Date(now).toISOString() }, now)).toBe(false);
  });

  it('reports whole remaining days and keeps unlimited access as null', () => {
    expect(remainingLicenseDays(new Date(now + 25 * 60 * 60 * 1000).toISOString(), now)).toBe(2);
    expect(remainingLicenseDays(null, now)).toBeNull();
  });
});