export type DeviceBindingDecision = 'bind' | 'allow' | 'reject';

export function decideDeviceBinding(existingHash: string | null, candidateHash: string): DeviceBindingDecision {
  if (!existingHash) return 'bind';
  return existingHash === candidateHash ? 'allow' : 'reject';
}