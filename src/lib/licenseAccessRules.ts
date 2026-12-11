export interface CachedLicenseAccess {
  key: string;
  verifiedAt: string;
  expiresAt: string | null;
}

export const OFFLINE_GRACE_MS = 24 * 60 * 60 * 1000;

export function isWithinOfflineGrace(cached: CachedLicenseAccess, now = Date.now()): boolean {
  const verifiedAt = Date.parse(cached.verifiedAt);
  const notExpired = cached.expiresAt === null || now < Date.parse(cached.expiresAt);
  return Number.isFinite(verifiedAt) && now >= verifiedAt && now - verifiedAt <= OFFLINE_GRACE_MS && notExpired;
}

export function remainingLicenseDays(expiresAt: string | null, now = Date.now()): number | null {
  return expiresAt ? Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / (24 * 60 * 60 * 1000))) : null;
}