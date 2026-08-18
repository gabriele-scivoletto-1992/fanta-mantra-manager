-- ============================================================
--  Fanta Mantra Manager — Schema per Supabase
--  Esegui l'INTERO script nel SQL Editor del tuo progetto
--  (Supabase Dashboard → SQL Editor → New query → Run).
-- ============================================================

-- ------------------------------------------------------------
-- 1) Fanta Squadre
-- ------------------------------------------------------------
create table if not exists public.fanta_teams (
  id         bigint generated always as identity primary key,
  nome       text not null unique,
  created_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 2) Giocatori
--    id = colonna "Id" del listone (es. 5841).
--    È la chiave usata dall'upsert: se un Id esiste già,
--    le colonne del listone vengono aggiornate, mentre le
--    info manuali (squadra fanta, costo asta, contratti…)
--    restano intatte.
-- ------------------------------------------------------------
create table if not exists public.players (
  id                    integer primary key,        -- Id listone
  ruolo                 text,                       -- R      (P / D / C / A)
  ruolo_mantra          text,                       -- RM     (Por, Dc, Dd, Ds, E, C, W, A, ...)
  nome                  text not null,
  squadra               text,
  quotazione_attuale_m  real,                       -- Qt.A M
  quotazione_iniziale_m real,                       -- Qt.I M
  differenza_m          real,                       -- Diff.M
  fvm_m                 integer,                    -- FVM M

  -- ---- Info gestite manualmente dall'app ----
  fanta_team_id         bigint references public.fanta_teams(id) on delete set null,
  costo_asta            numeric(8,2),               -- prezzo pagato all'asta (numero, non €)
  tipo_contratto        text check (tipo_contratto in ('2ANNI','U21','3ANNI','ESTERO','ACQ')),
  legge_balde           integer,
  clausola              boolean not null default false,
  nuovo_contratto       text check (nuovo_contratto in ('2ANNI','U21','3ANNI','ESTERO','ACQ','NOCONF')),

  updated_at            timestamptz not null default now()
);

create index if not exists idx_players_nome         on public.players (nome);
create index if not exists idx_players_squadra      on public.players (squadra);
create index if not exists idx_players_ruolo_mantra on public.players (ruolo_mantra);
create index if not exists idx_players_fanta_team   on public.players (fanta_team_id);

-- ------------------------------------------------------------
-- 3) Row Level Security
--    LETTURA: chiunque (anche senza login) può vedere i giocatori.
--    SCRITTURA: solo utenti AUTENTICATI (l'admin) possono
--    inserire/aggiornare/eliminare. L'app si collega con la anon key
--    e, dopo il login admin, Supabase Auth allega automaticamente il
--    token dell'utente: auth.role() = 'authenticated' vale solo per l'admin.
--
--    Crea l'utente admin da:
--      Supabase Dashboard → Authentication → Users → Add user
--    (email + password, attiva anche "Auto confirm user").
--
--    Nota: lo script è idempotente (drop + create): puoi rieseguirlo
--    anche se avevi già le policy precedenti della v1.
-- ------------------------------------------------------------
alter table public.players     enable row level security;
alter table public.fanta_teams enable row level security;

-- Rimuove eventuali policy precedenti (anche quelle "open" della v1)
drop policy if exists "players_select_all"     on public.players;
drop policy if exists "players_insert_all"     on public.players;
drop policy if exists "players_update_all"     on public.players;
drop policy if exists "players_delete_all"     on public.players;
drop policy if exists "fanta_teams_select_all" on public.fanta_teams;
drop policy if exists "fanta_teams_insert_all" on public.fanta_teams;
drop policy if exists "fanta_teams_update_all" on public.fanta_teams;
drop policy if exists "fanta_teams_delete_all" on public.fanta_teams;

-- Lettura pubblica (giocatori visibili a tutti)
create policy "players_select_all" on public.players for select using (true);
create policy "fanta_teams_select_all" on public.fanta_teams for select using (true);

-- Scrittura riservata agli utenti autenticati (admin)
create policy "players_insert_admin" on public.players
  for insert with check (auth.role() = 'authenticated');
create policy "players_update_admin" on public.players
  for update using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');
create policy "players_delete_admin" on public.players
  for delete using (auth.role() = 'authenticated');

create policy "fanta_teams_insert_admin" on public.fanta_teams
  for insert with check (auth.role() = 'authenticated');
create policy "fanta_teams_update_admin" on public.fanta_teams
  for update using (auth.role() = 'authenticated') with check (auth.role() = 'authenticated');
create policy "fanta_teams_delete_admin" on public.fanta_teams
  for delete using (auth.role() = 'authenticated');

-- ------------------------------------------------------------
-- 4) Aggiornamento automatico di updated_at
-- ------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_players_updated_at on public.players;
create trigger trg_players_updated_at
before update on public.players
for each row execute function public.set_updated_at();

-- ------------------------------------------------------------
-- 5) (Opzionale) Upsert esplicito via RPC
--    L'app usa di default l'upsert REST di PostgREST
--    (INSERT ... ON CONFLICT (id) DO UPDATE).
--    Se preferisci una funzione, chiamala con:
--      supabase.rpc('upsert_players', { p_players: rows })
-- ------------------------------------------------------------
create or replace function public.upsert_players(p_players jsonb)
returns integer
language plpgsql
as $$
declare
  p jsonb;
  n integer := 0;
begin
  for p in select * from jsonb_array_elements(p_players)
  loop
    insert into public.players
      (id, ruolo, ruolo_mantra, nome, squadra,
       quotazione_attuale_m, quotazione_iniziale_m, differenza_m, fvm_m)
    values
      ((p->>'id')::integer,
       p->>'ruolo',
       p->>'ruolo_mantra',
       p->>'nome',
       p->>'squadra',
       nullif(p->>'quotazione_attuale_m','')::real,
       nullif(p->>'quotazione_iniziale_m','')::real,
       nullif(p->>'differenza_m','')::real,
       nullif(p->>'fvm_m','')::integer)
    on conflict (id) do update set
      ruolo                 = excluded.ruolo,
      ruolo_mantra          = excluded.ruolo_mantra,
      nome                  = excluded.nome,
      squadra               = excluded.squadra,
      quotazione_attuale_m  = excluded.quotazione_attuale_m,
      quotazione_iniziale_m = excluded.quotazione_iniziale_m,
      differenza_m          = excluded.differenza_m,
      fvm_m                 = excluded.fvm_m;
    n := n + 1;
  end loop;
  return n;
end $$;
