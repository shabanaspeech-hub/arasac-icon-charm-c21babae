# Architecture rules

- Keep license validation and owner-only key management in a server-verified Cloud Edge Function; browser storage may cache access but must never be the source of truth, because local data is user-editable.
- Bind a license to a server-stored hash of a browser-installation ID, not an IP or claimed hardware ID; browsers expose no reliable hardware identity, so owner reset is the recovery path.
- Authorize key management with short-lived server-issued sessions after PIN validation; browser storage may carry the session token but the Edge Function must verify it on every management action.
- Treat owner no-key access as a separate server-verified privilege requiring a short-lived PIN session, never a client-side flag, because browser state is editable.