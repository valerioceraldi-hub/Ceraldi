-- 29/12/2026 — PROVA «avviso mostrato direttamente dall'iPhone» + REGISTRO della prova.
-- Chi è in prova (una riga per persona e app). Solo il server legge e scrive.
create table if not exists public.notifiche_prove (
  utente uuid not null,
  app text not null default 'presenze',
  codice uuid not null default gen_random_uuid(),   -- lo conosce solo il telefono della persona: serve a scrivere nel registro
  attiva boolean not null default true,
  pronta_iscrizione bigint,                          -- iscrizione che ha confermato di avere sw.js nuovo: solo lei riceve il formato nuovo
  pronta_il timestamptz,
  creata_il timestamptz not null default now(),
  primary key (utente, app)
);
create unique index if not exists notifiche_prove_codice on public.notifiche_prove (codice);
alter table public.notifiche_prove enable row level security;
drop policy if exists notifiche_prove_nessuno on public.notifiche_prove;
create policy notifiche_prove_nessuno on public.notifiche_prove for all using (false) with check (false);
revoke all on public.notifiche_prove from anon, authenticated;

-- Registro: una riga per ogni fatto. Ora del server. Si aggiunge soltanto: niente modifiche né cancellazioni.
create table if not exists public.notifiche_diario (
  id bigint generated always as identity primary key,
  ora timestamptz not null default now(),
  utente uuid not null,
  iscrizione_id bigint,
  mis uuid,
  attesa_id uuid,
  evento text not null,
  dati jsonb
);
create index if not exists notifiche_diario_mis on public.notifiche_diario (mis);
create index if not exists notifiche_diario_utente on public.notifiche_diario (utente, ora);
alter table public.notifiche_diario enable row level security;
drop policy if exists notifiche_diario_nessuno on public.notifiche_diario;
create policy notifiche_diario_nessuno on public.notifiche_diario for all using (false) with check (false);
revoke all on public.notifiche_diario from anon, authenticated;

create or replace function public.notifiche_diario_immutabile() returns trigger language plpgsql set search_path to 'public' as $$
begin raise exception 'notifiche_diario: si aggiunge soltanto'; end $$;
drop trigger if exists notifiche_diario_immutabile on public.notifiche_diario;
create trigger notifiche_diario_immutabile before update or delete on public.notifiche_diario
  for each row execute function public.notifiche_diario_immutabile();
drop trigger if exists notifiche_diario_no_truncate on public.notifiche_diario;
create trigger notifiche_diario_no_truncate before truncate on public.notifiche_diario
  for each statement execute function public.notifiche_diario_immutabile();

-- L'app chiede «sono in prova?»: risponde solo per chi è entrato.
create or replace function public.notifiche_prova_mia() returns uuid language sql stable security definer set search_path to 'public' as $$
  select codice from public.notifiche_prove where utente = auth.uid() and app = 'presenze' and attiva $$;
revoke all on function public.notifiche_prova_mia() from public, anon;
grant execute on function public.notifiche_prova_mia() to authenticated;

-- Esito di ogni push. «vista» = prova certa (toccata, oppure trovata nel centro notifiche).
create or replace view public.notifiche_prova_esiti with (security_invoker = true) as
select s.utente, s.ora as spedita_il, s.mis, s.dati->>'formato' as formato, s.dati->>'titolo' as titolo,
  (s.dati->>'risposta')::int as risposta_apple, s.dati->>'apns_id' as apns_id,
  round(extract(epoch from x.svegliata - s.ora)) as servizio_dopo_s,
  round(extract(epoch from x.vista - s.ora)) as vista_dopo_s,
  round(extract(epoch from x.pagina - s.ora)) as pagina_nascosta_dopo_s,
  round(extract(epoch from t.tg - s.ora)) as telegram_dopo_s,
  round(extract(epoch from s.ora - p.prec) / 60) as minuti_dalla_precedente,
  c.assente as controllata_e_assente,
  case when x.vista is not null then 'VISTA (certo)'
       when x.svegliata is not null and x.svegliata - s.ora <= interval '3 minutes' then 'servizio avviato in tempo'
       when x.svegliata is not null then 'servizio avviato in ritardo'
       when c.assente then 'non trovata all''apertura'
       else 'nessuna risposta' end as esito
from public.notifiche_diario s
left join lateral (select min(d.ora) filter (where d.evento in ('svegliata','mostrata')) svegliata,
                          min(d.ora) filter (where d.evento in ('in_elenco','toccata')) vista,
                          (select min(q.ora) from public.notifiche_diario q where q.utente = s.utente and q.evento = 'pagina_avviata'
                             and q.dati->>'nascosta' = 'true' and q.ora between s.ora and s.ora + interval '30 seconds') pagina
                     from public.notifiche_diario d where d.mis = s.mis) x on true
left join lateral (select min(d.ora) tg from public.notifiche_diario d where d.evento = 'telegram' and d.attesa_id = s.attesa_id and d.utente = s.utente) t on true
left join lateral (select max(d.ora) prec from public.notifiche_diario d where d.evento = 'spedita' and d.utente = s.utente and d.ora < s.ora - interval '1 second') p on true
left join lateral (select exists (select 1 from public.notifiche_diario d where d.evento = 'assente' and d.mis = s.mis) assente) c on true
where s.evento = 'spedita';
revoke all on public.notifiche_prova_esiti from anon, authenticated;

grant select, insert, update on public.notifiche_prove to service_role;
grant select, insert on public.notifiche_diario to service_role;
grant select on public.notifiche_prova_esiti to service_role;

-- In prova: solo Valerio, solo Presenze.
insert into public.notifiche_prove (utente) values ('4220d7ce-a752-41cd-be4a-e09b2194ab2e') on conflict do nothing;
