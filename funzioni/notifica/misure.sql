-- 01/12/2026 — Misura della consegna delle notifiche push (sola raccolta dati).
-- Una riga per ogni push spedita a ogni iscrizione. Mai il testo del messaggio.
-- La scrive e la legge solo il server (Edge Function `notifica`, service_role).
-- Le righe si cancellano da sole dopo 7 giorni.
-- Da applicare PRIMA di pubblicare la funzione e sw.js.

create table if not exists public.notifiche_misure (
  id             uuid primary key,
  inviata_il     timestamptz not null default now(),
  utente         uuid not null,
  iscrizione_id  bigint not null,            -- push_iscrizioni.id usata
  app            text not null,              -- app della notifica
  app_iscrizione text,                       -- app dell'iscrizione usata
  attesa_id      uuid,                       -- notifiche_attesa.id, se c'è il Telegram di riserva
  validita_s     integer not null,           -- secondi di validità della push
  risposta       integer,                    -- risposta di Apple/Google (201 = accettata)
  ricevuta_il    timestamptz,                -- il telefono ha ricevuto la push
  mostrata       boolean,                    -- il telefono è riuscito a mostrarla
  esito_il       timestamptz,
  errore         text,
  permesso       text,
  sw             text                        -- versione di sw.js sul telefono
);
create index if not exists notifiche_misure_quando on public.notifiche_misure (inviata_il);

alter table public.notifiche_misure enable row level security;
revoke all on public.notifiche_misure from anon, authenticated;
grant select, insert, update, delete on public.notifiche_misure to service_role;
drop policy if exists notifiche_misure_nessun_accesso on public.notifiche_misure;
create policy notifiche_misure_nessun_accesso on public.notifiche_misure
  for all to anon, authenticated using (false) with check (false);

select cron.schedule('notifiche_misure_pulizia', '25 3 * * *',
  $$ delete from public.notifiche_misure where inviata_il < now() - interval '7 days' $$);

-- LETTURA (dopo qualche giorno). Si contano solo le iscrizioni che hanno già
-- risposto almeno una volta (cioè con sw.js nuovo), a partire da quella volta:
-- le altre sono elencate come «mai risposto» (sw.js vecchio o iscrizione morta).
--
-- with prima as (select iscrizione_id, min(inviata_il) da from public.notifiche_misure
--                 where ricevuta_il is not null group by 1)
-- select m.utente, m.iscrizione_id, m.app,
--   case when m.ricevuta_il is null and coalesce(m.risposta, 0) not between 200 and 299
--             then '0 non accettata da Apple/Google (o risposta non annotata)'
--        when p.da is null then '1 mai risposto'
--        when m.ricevuta_il is null and m.inviata_il > now() - make_interval(secs => m.validita_s) then '2 in attesa'
--        when m.ricevuta_il is null then '3 mai arrivata'
--        when m.mostrata is false then '4 arrivata, non mostrata'
--        when m.ricevuta_il - m.inviata_il > interval '30 seconds' then '5 arrivata in ritardo'
--        when m.mostrata is null then '6 arrivata, esito sconosciuto'
--        else '7 arrivata subito' end as esito,
--   count(*)
-- from public.notifiche_misure m left join prima p on p.iscrizione_id = m.iscrizione_id
-- where p.da is null or m.inviata_il >= p.da
-- group by 1,2,3,4 order by 1,2,3,4;
