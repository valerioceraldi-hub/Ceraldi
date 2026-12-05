-- 05/12/2026 — Misura della consegna delle push + riconoscimento delle iscrizioni
-- «morte» (Apple/Google le accettano, il telefono non le riceve più).
-- Da applicare PRIMA di pubblicare la funzione `notifica` e sw.js.
-- Dopo 30/11 (migrazione_2026-11-30.sql). Non tocca dati esistenti: aggiunge una
-- tabella, una colonna, due funzioni e un lavoro pianificato.

-- ── 1. Misura: una riga per ogni push spedita a ogni iscrizione (mai il testo) ──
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
create index if not exists notifiche_misure_iscr on public.notifiche_misure (iscrizione_id, inviata_il);

alter table public.notifiche_misure enable row level security;
revoke all on public.notifiche_misure from anon, authenticated;
grant select, insert, update, delete on public.notifiche_misure to service_role;
drop policy if exists notifiche_misure_nessun_accesso on public.notifiche_misure;
create policy notifiche_misure_nessun_accesso on public.notifiche_misure
  for all to anon, authenticated using (false) with check (false);

-- Le righe servono per 14 giorni (la finestra con cui si giudica un telefono).
select cron.schedule('notifiche_misure_pulizia', '25 3 * * *',
  $$ delete from public.notifiche_misure where inviata_il < now() - interval '14 days' $$);

-- ── 2. Iscrizioni sospette ──
alter table public.push_iscrizioni add column if not exists sospetta_dal timestamptz;

-- Una iscrizione è SOSPETTA se, negli ultimi 14 giorni, almeno 3 push le sono state
-- accettate da Apple/Google (e sono già scadute, quindi non possono più arrivare)
-- e il telefono non ne ha mai segnalata una come ricevuta. Il segno si toglie da
-- solo appena arriva una ricevuta. Dopo 30 giorni di sospetto senza che il telefono
-- si sia più fatto vivo l'iscrizione si disattiva (se l'app viene riaperta si riattiva).
create or replace function public.push_valuta_sospette() returns integer
language plpgsql security definer set search_path = public as $$
declare n integer := 0; k integer;
begin
  with m as (
    select iscrizione_id,
           count(*) filter (where risposta between 200 and 299
                              and inviata_il + make_interval(secs => validita_s + 300) < now()) as scadute,
           count(*) filter (where ricevuta_il is not null) as ricevute
      from public.notifiche_misure
     where inviata_il > now() - interval '14 days'
     group by iscrizione_id)
  update public.push_iscrizioni p set sospetta_dal = now()
    from m
   where m.iscrizione_id = p.id and p.attiva and p.sospetta_dal is null
     and m.scadute >= 3 and m.ricevute = 0;
  get diagnostics k = row_count; n := n + k;

  update public.push_iscrizioni p set sospetta_dal = null
   where p.sospetta_dal is not null
     and exists (select 1 from public.notifiche_misure x
                  where x.iscrizione_id = p.id and x.ricevuta_il is not null and x.ricevuta_il > p.sospetta_dal);

  update public.push_iscrizioni set attiva = false
   where attiva and sospetta_dal is not null and sospetta_dal < now() - interval '30 days';
  return n;
end $$;
revoke all on function public.push_valuta_sospette() from public, anon, authenticated;
grant execute on function public.push_valuta_sospette() to service_role;

select cron.schedule('push_valuta_sospette', '17 * * * *', $$ select public.push_valuta_sospette() $$);

-- L'app chiede, dall'endpoint del proprio telefono, se la sua iscrizione è sospetta.
-- Risponde solo per le iscrizioni dell'utente che chiede.
create or replace function public.push_da_rinnovare(p_endpoint text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select sospetta_dal is not null from public.push_iscrizioni
                    where endpoint = p_endpoint and utente = auth.uid() limit 1), false)
$$;
revoke all on function public.push_da_rinnovare(text) from public, anon;
grant execute on function public.push_da_rinnovare(text) to authenticated;

-- ── LETTURA (a mano) ──
-- select p.utente, p.app, p.dispositivo, p.sospetta_dal, p.ultimo_ok,
--        count(m.*) as push, count(m.ricevuta_il) as ricevute, count(*) filter (where m.mostrata) as mostrate
--   from push_iscrizioni p left join notifiche_misure m on m.iscrizione_id = p.id
--  where p.attiva group by 1,2,3,4,5 order by 4 nulls last, 1;
