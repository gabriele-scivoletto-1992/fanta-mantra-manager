# ⚽ Fanta Mantra Manager

Gestione del tuo Fantacalcio Mantra: carica il listone (XLSX), aggiorna i giocatori in
Supabase e gestisci aste, contratti, clausole e fanta squadre.

## File

| File          | Descrizione                                                        |
| ------------- | ------------------------------------------------------------------ |
| `schema.sql`  | Script SQL da eseguire nel SQL Editor di Supabase (crea tabelle, RLS, trigger, RPC) |
| `index.html`  | Struttura della pagina (3 tab: Giocatori, Fanta Squadre, Supabase) |
| `styles.css`  | Stile dell'app                                                      |
| `app.js`      | Logica: parsing xlsx, upsert, gestione dati manuali, filtri         |
| `vendor/`     | Librerie JS vendicate localmente (Supabase JS + SheetJS), con fallback CDN |

## Setup

1. Crea un progetto su [supabase.com](https://supabase.com) (gratuito).
2. Apri **SQL Editor** → *New query* → incolla il contenuto di `schema.sql` → **Run**.
   Crea le tabelle `fanta_teams` e `players`, le policy RLS, il trigger `updated_at`
   e (opzionale) la funzione `upsert_players`.
3. Copia i file `index.html`, `styles.css`, `app.js` **e la cartella `vendor/`**
   in una cartella e aprilo nel browser (basta il doppio click, oppure servi la
   cartella con `python3 -m http.server`). Le librerie JS sono vendicate in
   `vendor/`: se il file locale manca, l'app ripiega sul CDN (serve internet).
4. Le credenziali Supabase sono già configurate **staticamente** in `index.html`
   (`window.FANTA_CONFIG`): l'app parte già connessa al progetto, senza dover
   inserire nulla.
5. Imposta l'**Email admin** (tab Supabase → Impostazioni): è l'unico account che
   può accedere alla gestione. Se la lasci vuota, il **primo accesso** imposta
   automaticamente l'admin.

## Uso

### Upload del listone
- Vai su **Supabase** → trascina il file `.xlsx` nell'area di upload (o sfoglia).
- Viene mostrata un'anteprima con le righe lette; poi premi **Carica in Supabase (upsert)**.
- Le colonne elaborate: `Id`, `R`, `RM`, `Nome`, `Squadra`, `Qt.A M`, `Qt.I M`,
  `Diff.M`, `FVM M` (il parser è tollerante a spazi/maiuscole).
- Il parser usa il foglio **`Tutti`** se presente (altrimenti il primo foglio) e
  **cerca automaticamente la riga di intestazione**: il listone ufficiale ha una
  riga di titolo ("Quotazioni Fantacalcio Stagione …") sopra le intestazioni.
- **Upsert su `Id`**: se un giocatore esiste già, le colonne del listone vengono
  aggiornate; le informazioni manuali (fanta squadra, costo asta, contratti…)
  **non vengono sovrascritte**.

### Dati manuali (per giocatore)
Dalla tabella **Giocatori** puoi impostare:
- **Fanta squadra** (dropdown, popolato dalla tab *Fanta Squadre*)
- **Costo asta** (numero, pagato all'asta)
- **Contratto**: `2ANNI`, `U21`, `3ANNI`, `ESTERO`, `ACQ`
- **Legge Balde** (numero)
- **Clausola** (sì/no)
- **Nuovo contratto**: `2ANNI`, `U21`, `3ANNI`, `ESTERO`, `ACQ`, `NOCONF`

Le modifiche si salvano col bottone **Salva** della riga oppure in blocco con
**Salva modifiche (N)**. Filtri: ricerca per nome/squadra, ruolo, squadra reale,
fanta squadra, tipo contratto, "solo liberi".

### Fanta Squadre
Tab dedicata per creare, rinominare ed eliminare le squadre. L'eliminazione non
cancella i giocatori: restano senza fanta squadra (`on delete set null`).

## Login admin

Senza login si vede **solo la tab Giocatori** (in sola lettura). Per gestire
listone, fanta squadre e dati serve l'accesso come **admin**:

1. Crea l'utente in Supabase:
   Dashboard → **Authentication** → **Users** → **Add user**
   (email + password, attiva *Auto confirm user*).
2. Apri l'app e in alto a destra premi **🔐 Admin** → inserisci le stesse
   email e password.
3. **Primo accesso**: se l'*Email admin* non è ancora impostata, il primo
   account che accede diventa automaticamente l'admin (la sua email viene
   salvata nelle impostazioni). Da quel momento **solo quell'email** può
   accedere alla gestione.

Se il login fallisce, controlla:
- **Email confermata**: se in Supabase è attiva *Confirm email*, l'utente deve
  aver confermato l'email (Dashboard → Authentication → Users → invia di nuovo
  la conferma) oppure crealo con *Auto confirm user* attivo.
- **Provider Email attivo**: Authentication → Providers → Email → enabled.
- L'email inserita coincide esattamente con l'*Email admin* nelle impostazioni.

## Accesso dal telefono

Per usare l'app dal telefono (es. iPhone/Chrome):

1. **Servi la cartella sulla rete locale** (computer e telefono sulla stessa Wi-Fi):
   ```bash
   python3 -m http.server 8000 --bind 0.0.0.0
   ```
   Poi apri sul telefono `http://<IP-del-computer>:8000` (trovi l'IP con
   `ipconfig`/`ifconfig`/`ip a`).
   - Su iPhone: se richiesto, **consenti l'accesso alla rete locale**
     (Impostazioni → Privacy → Rete locale) e consenti la porta nel firewall.
2. **Oppure pubblica i file su un host statico** (Netlify Drop, GitHub Pages,
   Vercel…) e apri l'URL https dal telefono: è il metodo più affidabile.

Se la pagina si apre ma dice *"Non connesso"*, controlla il messaggio nella tab
**Supabase → 🔌 Connessione**: indica la causa esatta (CDN bloccato, rete,
CORS…). Le librerie in `vendor/` evitano già i problemi di CDN bloccati dal telefono.

## Credenziali statiche

Le credenziali Supabase sono definite direttamente in `index.html`, prima di
`app.js`, e sono sempre attive all'avvio (hanno la precedenza su qualunque
configurazione salvata in precedenza):

```html
<script>
  window.FANTA_CONFIG = {
    supabaseUrl: 'https://xxxx.supabase.co',
    supabaseAnonKey: 'eyJ...',
    adminEmail: 'admin@example.com'   // opzionale: impostabile anche dall'app
  };
</script>
```

L'**email admin** può essere cambiata anche dall'app (tab Supabase → Impostazioni).
Se non è impostata, il **primo accesso** la imposta automaticamente.
⚠️ In `FANTA_CONFIG` va solo la **anon key**, mai la service role key.

## Sicurezza

Le policy RLS in `schema.sql` (idempotenti, rieseguibili) consentono:
- **lettura** a chiunque (giocatori visibili senza login);
- **scrittura** (insert/update/delete) solo agli utenti **autenticati**:
  chi possiede la anon key può leggere ma non modificare nulla.

Per altri scenari, ad esempio un backend con **service role**, puoi adattare
le policy di conseguenza (mai esporre la service key nel browser).

## Note tecniche

- L'upsert usa l'API REST di PostgREST (`INSERT ... ON CONFLICT (id) DO UPDATE`),
  che aggiorna solo le colonne inviate nel payload: i campi manuali restano intatti.
- È inclusa anche la funzione SQL `upsert_players(jsonb)` come alternativa via RPC:
  `supabase.rpc('upsert_players', { p_players: rows })`.
