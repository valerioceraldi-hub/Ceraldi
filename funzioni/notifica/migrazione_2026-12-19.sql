-- 19/12/2026 — UN TELEFONO, UNA APP.
-- Aprendo Presenze dentro l'app Fatture dell'iPhone, l'iscrizione alle notifiche di Fatture diventava
-- di Presenze: avvisi doppi da una parte e persi dall'altra. Ora l'app di un'iscrizione si decide una volta
-- e non cambia da sola, da qualunque strada arrivi la scrittura (trigger). La cambia solo la persona,
-- toccando «Attiva notifiche» (push_scegli_app).
create table if not exists public.push_app_telefono (
  endpoint text primary key,
  app text not null,
  scelta_il timestamptz not null default now()
);
alter table public.push_app_telefono enable row level security;
revoke all on public.push_app_telefono from anon, authenticated;

-- app vera di ogni iscrizione: la prima con cui ha ricevuto avvisi, altrimenti quella scritta oggi
insert into public.push_app_telefono (endpoint, app)
select s.endpoint, coalesce((select m.app_iscrizione from public.notifiche_misure m where m.iscrizione_id = s.id order by m.inviata_il limit 1), s.app, 'fatture')
  from public.push_iscrizioni s
on conflict (endpoint) do nothing;

create or replace function public.push_app_fissa() returns trigger
 language plpgsql security definer set search_path to 'public' as $function$
begin
  insert into public.push_app_telefono (endpoint, app) values (new.endpoint, coalesce(new.app, 'fatture')) on conflict (endpoint) do nothing;
  select app into new.app from public.push_app_telefono where endpoint = new.endpoint;
  return new;
end $function$;
revoke all on function public.push_app_fissa() from public, anon, authenticated;
create or replace trigger push_app_fissa before insert or update on public.push_iscrizioni
  for each row execute function public.push_app_fissa();

-- scelta esplicita della persona, solo su un telefono suo
create or replace function public.push_scegli_app(p_endpoint text, p_app text) returns boolean
 language plpgsql security definer set search_path to 'public' as $function$
begin
  if auth.uid() is null or p_app not in ('fatture','presenze','ordini','richieste') then return false; end if;
  if not exists (select 1 from public.push_iscrizioni where endpoint = p_endpoint and utente = auth.uid()) then return false; end if;
  update public.push_app_telefono set app = p_app, scelta_il = now() where endpoint = p_endpoint;
  update public.push_iscrizioni set app = p_app where endpoint = p_endpoint and utente = auth.uid();
  return true;
end $function$;
-- rinnovo: l'iscrizione nuova eredita l'app di quella vecchia
create or replace function public.push_eredita(p_vecchio text, p_nuovo text) returns boolean
 language plpgsql security definer set search_path to 'public' as $function$
begin
  if auth.uid() is null or not exists (select 1 from public.push_iscrizioni where endpoint = p_vecchio and utente = auth.uid()) then return false; end if;
  insert into public.push_app_telefono (endpoint, app) select p_nuovo, app from public.push_app_telefono where endpoint = p_vecchio
  on conflict (endpoint) do nothing;
  return true;
end $function$;
revoke all on function public.push_scegli_app(text, text) from public, anon;
revoke all on function public.push_eredita(text, text) from public, anon;
grant execute on function public.push_scegli_app(text, text) to authenticated;
grant execute on function public.push_eredita(text, text) to authenticated;

-- riallinea le iscrizioni finite all'app sbagliata
update public.push_iscrizioni s set app = t.app from public.push_app_telefono t where t.endpoint = s.endpoint and s.app is distinct from t.app;
