# VOXAFIA Access Keys

## Build
- Add a welcoming access-key gate before the AAC app, with active/remaining-days, expired, paused, invalid, and connection states.
- Secure therapist key management with an owner PIN kept in encrypted project secrets and short-lived server-verified admin sessions.
- Let the owner create 7-day, 30-day, and unlimited keys; list and copy new keys; pause/resume access; extend access; and reset a bound device.
- Bind each key to the first browser installation that activates it; reject use from another installation and explain how to request a reset.
- Keep license checks and all management actions server-authoritative; remove editable browser storage as an access source.

## Technical details
- Add a nullable device hash to existing access keys and private admin-session / PIN-attempt records with service-role-only access.
- Update the existing license Edge Function, access hook, and app entry point; add focused tests for first-device, same-device, and second-device decisions.
- Payment automation is not included in this change: the store project is not accessible from VOXAFIA, so keys will be generated here for manual delivery until that project is shared.
