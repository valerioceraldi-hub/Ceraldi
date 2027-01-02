-- Nome vero dello script in Scriptable e avanzamento della lettura.
alter table public.aruba_letture add column if not exists script text;

drop function public.aruba_inizia(text, boolean);
create function public.aruba_inizia(p_dispositivo text, p_forza boolean default false, p_script text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb; v_id bigint; v_dal date;
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('aruba_inizia'));
  v := public.aruba_regola(p_forza);
  if not (v->>'parti')::boolean then
    return jsonb_build_object('parti', false, 'motivo', v->>'motivo');
  end if;
  insert into public.aruba_letture (dispositivo, forzata, script)
  values (left(coalesce(p_dispositivo, ''), 60), coalesce(p_forza, false), nullif(left(trim(p_script), 80), '')) returning id into v_id;

  -- Importate e poi tolte del tutto dal registro: tornano visibili.
  update public.aruba_arrivo a set stato = 'da_vedere', fattura_id = null,
      motivo = 'Era stata importata, poi la fattura è stata tolta dal registro'
   where a.stato = 'importata' and a.xml is not null and a.fattura_id is not null
     and not exists (select 1 from public.fatture f where f.id = a.fattura_id);
  -- Dopo 30 giorni, se il registro ha il suo documento, la copia qui non serve piu'.
  update public.aruba_arrivo a set xml = null
   where a.xml is not null and a.stato in ('importata','gia_presente') and a.gestita_il < now() - interval '30 days'
     and exists (select 1 from public.fatture f where f.id = a.fattura_id and length(coalesce(f.fattura_allegata, '')) > 0);

  -- Si rilegge sempre l'ultimo mese; se le letture sono ferme da piu' tempo, da 10 giorni prima dell'ultima riuscita.
  v_dal := least((now() - interval '30 days')::date,
                 coalesce(((v->>'ultima_riuscita')::timestamptz - interval '10 days')::date, 'infinity'::date));
  return jsonb_build_object('parti', true, 'lettura', v_id, 'dal', v_dal);
end $$;
revoke all on function public.aruba_inizia(text, boolean, text) from public, anon, authenticated;
grant execute on function public.aruba_inizia(text, boolean, text) to anon;

-- "In corso" finche' arrivano fatture, anche se la lettura dura piu' di 5 minuti.
create or replace function public.aruba_regola(p_forza boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_oggi timestamptz := date_trunc('day', now() at time zone 'Europe/Rome') at time zone 'Europe/Rome';
  v_tentativi int; v_auto int; v_riuscite int; v_ultima public.aruba_letture; v_ok timestamptz; v_no text;
  v_controllate int := 0; v_mossa timestamptz;
begin
  select count(*), count(*) filter (where not forzata), count(*) filter (where esito = 'riuscita')
    into v_tentativi, v_auto, v_riuscite from public.aruba_letture where iniziata_il >= v_oggi;
  select * into v_ultima from public.aruba_letture order by iniziata_il desc, id desc limit 1;
  select max(finita_il) into v_ok from public.aruba_letture where esito = 'riuscita';
  if v_ultima.esito = 'in_corso' then
    select count(*), max(depositato_il) into v_controllate, v_mossa from public.aruba_arrivo where lettura_id = v_ultima.id;
  end if;

  if v_ultima.esito = 'in_corso' and (v_ultima.iniziata_il > now() - interval '5 minutes' or v_mossa > now() - interval '90 seconds') then v_no := 'in_corso';
  elsif v_tentativi >= 6 then v_no := 'troppi_tentativi';
  elsif not coalesce(p_forza, false) then
    if v_ultima.esito = 'accesso' then v_no := 'accesso';
    elsif v_riuscite >= 2 or v_auto >= 3 then v_no := 'fatte_oggi';
    elsif v_ok > now() - interval '5 hours' then v_no := 'recente';
    elsif v_ultima.esito in ('errore','in_corso') and v_ultima.iniziata_il > now() - interval '1 hour' then v_no := 'errore_recente';
    end if;
  end if;
  return jsonb_build_object('parti', v_no is null, 'motivo', v_no, 'ultima_riuscita', v_ok,
    'riuscite_oggi', v_riuscite, 'ultimo_esito', v_ultima.esito, 'ultimo_messaggio', v_ultima.messaggio, 'controllate', v_controllate,
    'script', (select script from public.aruba_letture where script is not null order by iniziata_il desc, id desc limit 1));
end $$;
create index if not exists aruba_arrivo_lettura_idx on public.aruba_arrivo (lettura_id);

-- La versione dello script gia' installata non comunica il nome: su questo iPhone si chiama ARUBA (schermata del 02/01/2027).
update public.aruba_letture set script = 'ARUBA' where id = 9 and script is null;
