-- Ceraldi Fatture v10.56.0 (04/12/2026): «un passo indietro per ogni azione».
-- Registro delle azioni fatte da ogni utente, con i valori di prima e di dopo
-- delle sole colonne toccate. Ogni utente vede e annulla solo le proprie azioni.
-- Nessuna policy DELETE: dal client non si cancella.
create table if not exists public.azioni_registro (
  id uuid primary key,
  app text not null default 'fatture',
  utente uuid not null default auth.uid(),
  quando timestamptz not null default now(),
  nome text not null default '',
  riassunto text not null default '',
  operazioni jsonb not null default '[]'::jsonb,
  incompleta boolean not null default false,
  annulla uuid,
  annullata_il timestamptz,
  annullata_con uuid
);
create index if not exists azioni_registro_utente_quando on public.azioni_registro (utente, app, quando desc);
alter table public.azioni_registro enable row level security;
create policy azioni_registro_legge on public.azioni_registro for select
  using (utente = auth.uid() and ceraldi_puo(app, false));
create policy azioni_registro_crea on public.azioni_registro for insert
  with check (utente = auth.uid() and ceraldi_puo(app, true));
create policy azioni_registro_aggiorna on public.azioni_registro for update
  using (utente = auth.uid() and ceraldi_puo(app, true))
  with check (utente = auth.uid() and ceraldi_puo(app, true));
