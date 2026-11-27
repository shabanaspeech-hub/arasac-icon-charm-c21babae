# Architecture rules

- Keep license validation and owner-only key management in a server-verified Cloud Edge Function; browser storage may cache access but must never be the source of truth, because local data is user-editable.