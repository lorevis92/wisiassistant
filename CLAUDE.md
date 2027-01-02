# Regole per Claude

- Rispondimi sempre in italiano.
- Non suggerirmi mai `npx supabase db push`: le migrazioni le incollo nel SQL Editor di Supabase. Indica il file della migrazione da incollare.
- Nei comandi per pubblicare le funzioni usa sempre `--no-verify-jwt` per `chat`, `telegram-webhook`, `whatsapp-webhook`, `generate-report`, `portal` e `guide`. Esempio:
  ```
  npx supabase functions deploy chat telegram-webhook whatsapp-webhook generate-report portal guide --no-verify-jwt
  ```
