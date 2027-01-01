# Template email di WiSiAgent (Supabase Auth)

**Cosa incollare e dove: `LEGGIMI.md`** (modello, file, oggetto con le lingue).

Template HTML per le email di autenticazione di Supabase, nello stesso stile e con gli stessi testi delle email
inviate dalle funzioni (invito al team, report, avvisi, prenotazioni): tabelle e stili in linea, pulsante rosso, il
link ripetuto come testo. Logo da `https://www.wisiagent.com/brand/wisiagent-email.png`, contatto mail@wisiagent.com.

Ogni file contiene l'email in italiano, inglese, tedesco, francese e spagnolo; Supabase manda solo quella della
lingua dell'account (`{{ .Data.lang }}`, salvata dall'app), l'italiano a chi non ne ha una.

Note:
- **Progetto condiviso.** I template di Supabase valgono per tutto il progetto, quindi anche per le altre app che
  usano lo stesso progetto: i loro utenti riceverebbero email firmate WiSiAgent.
- `invito.html` è il template "Invite user" usato quando inviti nel team una persona che non ha ancora un account:
  esce nella lingua scelta da chi invita (la funzione `send-invite` la salva nei dati dell'account).
- Il codice di **Reauthentication** serve quando il progetto chiede di confermare l'identità per cambiare password.

## Rigenerarli

I testi sono in `supabase/functions/_shared/mail-texts.ts`, il layout in `supabase/functions/_shared/email.ts`:

```
node scripts/build-email-templates.mjs
```

Dopo una modifica rigenera i file e incollali di nuovo in Supabase (file e oggetti).
