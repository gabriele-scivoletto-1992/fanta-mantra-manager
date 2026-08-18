# ⚽ Fanta Mantra Manager

Gestione del tuo Fantacalcio Mantra: carica il listone (XLSX), aggiorna i giocatori in
Supabase e gestisci aste, contratti, clausole e fanta squadre.

## File

| File          | Descrizione                                                        |
| ------------- | ------------------------------------------------------------------ |
| `schema.sql`  | Script SQL da eseguire nel SQL Editor di Supabase (crea tabelle, RLS, trigger, RPC) |
| `index.html`  | Struttura della pagina (3 tab: Giocatori, Fanta Squadre, Impostazioni) |
| `styles.css`  | Stile dell'app                                                      |
| `app.js`      | Logica: parsing xlsx, upsert, gestione dati manuali, filtri         |

## Setup

1. Crea un progetto su [supabase.com](https://supabase.com) (gratuito).
2. Apri **SQL Editor** → *New query* → incolla il contenuto di `schema.sql` → **Run**.
   Crea le tabelle `fanta_teams` e `players`, le policy RLS, il trigger `updated_at`
   e (opzionale) la funzione `upsert_players`.
3. Copia i file `index.html`, `styles.css`, `app.js` in una cartella e aprilo nel browser
   (basta il doppio click, oppure servi la cartella con `python3 -m http.server`).
   ⚠️ Le librerie (Supabase JS e SheetJS) vengono caricate da CDN: serve internet.
4. Vai su **Impostazioni**, incolla **Supabase URL** e **anon key**
   (Dashboard → Settings → API) e premi *Salva e connetti*.

## Uso

### Upload del listone
- Vai su **Giocatori** → trascina il file `.xlsx` nell'area di upload (o sfoglia).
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
- **Costo asta** (€, pagato all'asta)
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

## Configurazione statica (opzionale)

Se preferisci non usare localStorage, definisci prima di `app.js`:

```html
<script>
  window.FANTA_CONFIG = {
    supabaseUrl: 'https://xxxx.supabase.co',
    supabaseAnonKey: 'eyJ...'
  };
</script>
```

## Sicurezza

Le policy RLS incluse in `schema.sql` permettono a chiunque possegga la **anon key**
di leggere e scrivere (comodo per un'app client-only). In produzione:
- limitale all'utente autenticato, oppure
- usa il **service role** lato server (mai nel browser).

## Note tecniche

- L'upsert usa l'API REST di PostgREST (`INSERT ... ON CONFLICT (id) DO UPDATE`),
  che aggiorna solo le colonne inviate nel payload: i campi manuali restano intatti.
- È inclusa anche la funzione SQL `upsert_players(jsonb)` come alternativa via RPC:
  `supabase.rpc('upsert_players', { p_players: rows })`.
