-- 30/11/2026 — Notifiche doppie (centralina "notifica")
-- 1) notifiche_attesa.riserva: false = la riga serve solo a sapere se il telefono
--    conferma, il Telegram di riserva NON parte. Le righe esistenti restano true
--    (comportamento di prima).
alter table public.notifiche_attesa add column if not exists riserva boolean not null default true;

-- 2) Impronte degli avvisi appena mandati: lo stesso avviso alla stessa persona
--    entro pochi secondi è un doppione. Solo il server (chiave di servizio) la usa.
create table if not exists public.notifiche_impronte (
  impronta text primary key,
  creata_il timestamptz not null default now()
);
alter table public.notifiche_impronte enable row level security;
-- nessuna policy: anon e utenti non leggono né scrivono
revoke all on public.notifiche_impronte from anon, authenticated;

-- true = avviso nuovo (impronta registrata); false = doppione recente
create or replace function public.notifiche_impronta_nuova(p_impronta text, p_secondi integer default 60)
returns boolean
language plpgsql
security definer
set search_path to 'public'
as $$
begin
  if coalesce(p_impronta, '') = '' then return true; end if;
  delete from public.notifiche_impronte
    where impronta = p_impronta and creata_il < now() - make_interval(secs => greatest(coalesce(p_secondi, 60), 1));
  insert into public.notifiche_impronte (impronta) values (p_impronta) on conflict (impronta) do nothing;
  return found;
end $$;
revoke execute on function public.notifiche_impronta_nuova(text, integer) from public, anon, authenticated;
grant execute on function public.notifiche_impronta_nuova(text, integer) to service_role;

-- 3) Controllo ogni minuto: chiama il piano B solo se c'è una riserva scaduta
--    da mandare (prima contava anche le righe senza riserva) e pulisce le impronte.
create or replace function public.notifiche_attesa_controlla()
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'extensions'
as $function$
declare anon text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFhcXFwdHBwcm1mamxvbG9yZGFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU4NDQ3MDgsImV4cCI6MjA5MTQyMDcwOH0.kTnxsNY3tua_ya4LCB8-vkVdQ1QBPGtLL7Gfg121d1o';
begin
  delete from public.notifiche_attesa where creata_il < now() - interval '7 days';
  delete from public.notifiche_impronte where creata_il < now() - interval '1 hour';
  if not exists (select 1 from public.notifiche_attesa where confermata_il is null and telegram_il is null and riserva and scade_il < now()) then return; end if;
  perform net.http_post(url := 'https://qaqqptpprmfjlolordaq.supabase.co/functions/v1/notifica',
    headers := jsonb_build_object('Content-Type','application/json','apikey',anon,'Authorization','Bearer '||anon,
      'x-sistema-secret', (select valore from public.app_segreti where chiave = 'sistema_secret')),
    body := '{"azione":"piano_b"}'::jsonb, timeout_milliseconds := 30000);
end $function$;
