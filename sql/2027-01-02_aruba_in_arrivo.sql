-- Fatture da Aruba in arrivo: migrazioni gia' applicate al database, in ordine.

-- ═══ 20270102111704 aruba_in_arrivo

-- Fatture scaricate da Aruba in attesa di entrare nel registro.
-- Lo script (chiave propria, intestazione x-aruba-chiave) passa SOLO dalle funzioni aruba_*:
-- non ha accesso alle tabelle e non riceve mai dati del registro.

create table public.aruba_letture (
  id bigint generated always as identity primary key,
  iniziata_il timestamptz not null default now(),
  finita_il timestamptz,
  dispositivo text not null default '',
  forzata boolean not null default false,
  esito text not null default 'in_corso' check (esito in ('in_corso','riuscita','errore','accesso')),
  trovate integer,
  nuove integer not null default 0,
  messaggio text
);
create index aruba_letture_iniziata_idx on public.aruba_letture (iniziata_il desc);

create table public.aruba_arrivo (
  id bigint generated always as identity primary key,
  aruba_id text not null unique check (aruba_id ~ '^[A-Za-z0-9_-]{6,80}$'),
  lettura_id bigint references public.aruba_letture(id) on delete set null,
  fornitore text not null default '',
  piva_fornitore text not null default '',
  numero text not null default '',
  data_doc date,
  data_ricezione date,
  tipo_documento text not null default '',
  importo numeric,
  nome_file text not null default '',
  xml text,
  stato text not null default 'in_arrivo'
    check (stato in ('in_arrivo','in_corso','importata','gia_presente','da_vedere','scartata')),
  motivo text,
  fattura_id bigint,
  preso_il timestamptz,
  gestita_il timestamptz,
  depositato_il timestamptz not null default now()
);
create index aruba_arrivo_stato_idx on public.aruba_arrivo (stato, data_ricezione desc);

alter table public.aruba_letture enable row level security;
alter table public.aruba_arrivo enable row level security;
revoke all on public.aruba_letture, public.aruba_arrivo from anon, authenticated, public;
grant select on public.aruba_letture to authenticated;
grant select on public.aruba_arrivo to authenticated;
grant update (stato, motivo, fattura_id, preso_il, gestita_il) on public.aruba_arrivo to authenticated;

create policy aruba_letture_legge on public.aruba_letture for select to authenticated using (ceraldi_puo('fatture', false));
create policy aruba_arrivo_legge on public.aruba_arrivo for select to authenticated using (ceraldi_puo('fatture', false));
create policy aruba_arrivo_gestisce on public.aruba_arrivo for update to authenticated
  using (ceraldi_puo('fatture', true)) with check (ceraldi_puo('fatture', true));

-- Chiave dello script: generata qui, mai scritta nel codice.
insert into public.app_segreti (chiave, valore, nota)
values ('aruba_chiave', encode(extensions.gen_random_bytes(32), 'hex'), 'Script Scriptable Aruba: puo'' solo depositare fatture in arrivo')
on conflict (chiave) do nothing;

create function public.aruba_chiave_ok() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.app_segreti
                 where chiave = 'aruba_chiave' and length(valore) >= 32
                   and valore = coalesce(nullif(current_setting('request.headers', true), '')::json->>'x-aruba-chiave', '-'));
$$;

-- Unica regola su quando si puo' leggere Aruba, uguale per tutti i dispositivi.
-- Da sola: al massimo 2 letture riuscite al giorno, distanti almeno 5 ore.
-- Dopo un problema di accesso non riparte da sola: serve una lettura chiesta a mano.
-- In ogni caso mai piu' di 6 tentativi al giorno.
create function public.aruba_regola(p_forza boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_oggi timestamptz := date_trunc('day', now() at time zone 'Europe/Rome') at time zone 'Europe/Rome';
  v_tentativi int; v_riuscite int; v_ultima public.aruba_letture; v_ok timestamptz; v_no text;
begin
  select count(*), count(*) filter (where esito = 'riuscita') into v_tentativi, v_riuscite
    from public.aruba_letture where iniziata_il >= v_oggi;
  select * into v_ultima from public.aruba_letture order by iniziata_il desc, id desc limit 1;
  select max(finita_il) into v_ok from public.aruba_letture where esito = 'riuscita';

  if v_ultima.esito = 'in_corso' and v_ultima.iniziata_il > now() - interval '5 minutes' then v_no := 'in_corso';
  elsif v_tentativi >= 6 then v_no := 'troppi_tentativi';
  elsif not coalesce(p_forza, false) then
    if v_ultima.esito = 'accesso' then v_no := 'accesso';
    elsif v_riuscite >= 2 then v_no := 'fatte_oggi';
    elsif v_ok > now() - interval '5 hours' then v_no := 'recente';
    elsif v_ultima.esito in ('errore','in_corso') and v_ultima.iniziata_il > now() - interval '1 hour' then v_no := 'errore_recente';
    end if;
  end if;
  return jsonb_build_object('parti', v_no is null, 'motivo', v_no, 'ultima_riuscita', v_ok,
    'riuscite_oggi', v_riuscite, 'ultimo_esito', v_ultima.esito, 'ultimo_messaggio', v_ultima.messaggio);
end $$;

-- Per l'app: serve una lettura adesso?
create function public.aruba_stato() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ceraldi_puo('fatture', false) then raise exception 'non autorizzato' using errcode = '42501'; end if;
  return public.aruba_regola(false) || jsonb_build_object(
    'forzabile', (public.aruba_regola(true)->>'parti')::boolean,
    'in_arrivo', (select count(*) from public.aruba_arrivo where stato in ('in_arrivo','in_corso')),
    'da_vedere', (select count(*) from public.aruba_arrivo where stato = 'da_vedere'));
end $$;

-- Solo admin: chiave da copiare nello script la prima volta.
create function public.aruba_chiave_leggi() returns text
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ceraldi_is_admin() or not public.ceraldi_puo('fatture', true) then
    raise exception 'non autorizzato' using errcode = '42501'; end if;
  return (select valore from public.app_segreti where chiave = 'aruba_chiave');
end $$;

-- Script: chiede il permesso di partire.
create function public.aruba_inizia(p_dispositivo text, p_forza boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb; v_id bigint;
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('aruba_inizia'));
  v := public.aruba_regola(p_forza);
  if not (v->>'parti')::boolean then
    return jsonb_build_object('parti', false, 'motivo', v->>'motivo');
  end if;
  insert into public.aruba_letture (dispositivo, forzata)
  values (left(coalesce(p_dispositivo, ''), 60), coalesce(p_forza, false)) returning id into v_id;
  return jsonb_build_object('parti', true, 'lettura', v_id);
end $$;

-- Script: di questi codici Aruba, quali non sono mai stati depositati?
create function public.aruba_mancanti(p_ids text[]) returns text[]
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 500 then raise exception 'troppi codici'; end if;
  return coalesce((select array_agg(distinct x) from unnest(p_ids) x
    where not exists (select 1 from public.aruba_arrivo a where a.aruba_id = x)), '{}');
end $$;

-- Script: deposita un XML. Non tocca mai il registro.
create function public.aruba_deposita(p_lettura bigint, p_doc jsonb) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_xml text := p_doc->>'xml'; v_piva text := regexp_replace(coalesce(p_doc->>'piva', ''), '\D', '', 'g');
  v_num text := trim(coalesce(p_doc->>'numero', '')); v_data date := nullif(p_doc->>'data', '')::date;
  v_fatt bigint; v_id bigint;
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  if not exists (select 1 from public.aruba_letture where id = p_lettura and esito = 'in_corso'
                 and iniziata_il > now() - interval '30 minutes') then raise exception 'lettura non aperta'; end if;
  if v_xml is null or length(v_xml) > 8000000 or position('FatturaElettronica' in left(v_xml, 3000)) = 0 then
    raise exception 'file non valido'; end if;

  -- Gia' nel registro CON il suo XML: stessa P.IVA, stesso numero, stessa data.
  if v_piva <> '' and v_num <> '' and v_data is not null then
    select f.id into v_fatt from public.fatture f
     where f.deleted_at is null and f.data = v_data
       and regexp_replace(coalesce(f.piva, ''), '\D', '', 'g') = v_piva
       and lower(regexp_replace(f.numero, '[\s.]', '', 'g')) = lower(regexp_replace(v_num, '[\s.]', '', 'g'))
       and length(coalesce(f.fattura_allegata, '')) > 0
     order by f.id limit 1;
  end if;

  insert into public.aruba_arrivo (aruba_id, lettura_id, fornitore, piva_fornitore, numero, data_doc, data_ricezione,
      tipo_documento, importo, nome_file, xml, stato, fattura_id, gestita_il)
  values (p_doc->>'id', p_lettura, left(coalesce(p_doc->>'fornitore', ''), 200), v_piva, left(v_num, 80), v_data,
      nullif(p_doc->>'ricezione', '')::date, left(coalesce(p_doc->>'tipo', ''), 10), nullif(p_doc->>'importo', '')::numeric,
      left(coalesce(p_doc->>'nome', ''), 200), case when v_fatt is null then v_xml end,
      case when v_fatt is null then 'in_arrivo' else 'gia_presente' end, v_fatt, case when v_fatt is not null then now() end)
  on conflict (aruba_id) do nothing returning id into v_id;

  if v_id is null then return 'gia_depositata'; end if;
  if v_fatt is not null then return 'gia_presente'; end if;
  update public.aruba_letture set nuove = nuove + 1 where id = p_lettura;
  return 'depositata';
end $$;

-- Script: chiude la lettura e dice com'e' andata.
create function public.aruba_fine(p_lettura bigint, p_esito text, p_trovate integer default null, p_messaggio text default null) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  if p_esito not in ('riuscita','errore','accesso') then raise exception 'esito non valido'; end if;
  update public.aruba_letture set finita_il = now(), esito = p_esito, trovate = p_trovate, messaggio = left(p_messaggio, 300)
   where id = p_lettura and esito = 'in_corso';
end $$;

-- App: prende in carico le fatture. Chi arriva secondo non riceve nulla, quindi
-- due dispositivi aperti insieme non possono importare la stessa.
create function public.aruba_prendi(p_ids bigint[] default null) returns setof public.aruba_arrivo
language sql volatile security invoker set search_path = '' as $$
  update public.aruba_arrivo set stato = 'in_corso', preso_il = now()
   where (p_ids is null or id = any(p_ids)) and xml is not null
     and (stato = 'in_arrivo' or (stato = 'da_vedere' and p_ids is not null)
          or (stato = 'in_corso' and preso_il < now() - interval '10 minutes'))
  returning *;
$$;

-- Quando la fattura e' davvero nel registro con il suo documento, la copia qui non serve piu'.
create function public.aruba_arrivo_pulisci() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.stato in ('importata','gia_presente','scartata','da_vedere') then new.gestita_il := coalesce(new.gestita_il, now()); end if;
  if new.stato in ('importata','gia_presente') and new.fattura_id is not null and exists (
      select 1 from public.fatture where id = new.fattura_id and length(coalesce(fattura_allegata, '')) > 0) then
    new.xml := null;
  end if;
  return new;
end $$;
create trigger aruba_arrivo_pulisci_trg before update on public.aruba_arrivo
  for each row execute function public.aruba_arrivo_pulisci();

revoke all on function public.aruba_chiave_ok(), public.aruba_regola(boolean), public.aruba_stato(), public.aruba_chiave_leggi(),
  public.aruba_inizia(text, boolean), public.aruba_mancanti(text[]), public.aruba_deposita(bigint, jsonb),
  public.aruba_fine(bigint, text, integer, text), public.aruba_prendi(bigint[]), public.aruba_arrivo_pulisci()
  from public, anon, authenticated;
grant execute on function public.aruba_stato(), public.aruba_chiave_leggi(), public.aruba_prendi(bigint[]) to authenticated;
grant execute on function public.aruba_inizia(text, boolean), public.aruba_mancanti(text[]), public.aruba_deposita(bigint, jsonb),
  public.aruba_fine(bigint, text, integer, text) to anon;


-- ═══ 20270102112054 aruba_in_arrivo_finestra_e_recupero

-- La copia dell'XML non si toglie subito: se l'importazione viene annullata serve ancora.
create or replace function public.aruba_arrivo_pulisci() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.stato in ('importata','gia_presente','scartata') then new.gestita_il := now();
  elsif new.stato in ('in_arrivo','da_vedere') then new.gestita_il := null; end if;
  return new;
end $$;

create or replace function public.aruba_inizia(p_dispositivo text, p_forza boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb; v_id bigint; v_dal date;
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('aruba_inizia'));
  v := public.aruba_regola(p_forza);
  if not (v->>'parti')::boolean then
    return jsonb_build_object('parti', false, 'motivo', v->>'motivo');
  end if;
  insert into public.aruba_letture (dispositivo, forzata)
  values (left(coalesce(p_dispositivo, ''), 60), coalesce(p_forza, false)) returning id into v_id;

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

create or replace function public.aruba_stato() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ceraldi_puo('fatture', false) then raise exception 'non autorizzato' using errcode = '42501'; end if;
  return public.aruba_regola(false) || jsonb_build_object(
    'forzabile', (public.aruba_regola(true)->>'parti')::boolean,
    'in_arrivo', (select count(*) from public.aruba_arrivo where stato in ('in_arrivo','in_corso')),
    'da_vedere', (select count(*) from public.aruba_arrivo where stato = 'da_vedere'),
    'da_sole', coalesce((select data::jsonb->>'auto' = 'true' from public.ceraldi_stato_condiviso where id = 'aruba_import'), false));
end $$;


-- ═══ 20270102113400 aruba_regola_tetto_avvii_automatici

-- Da sola: al massimo 2 letture riuscite e comunque mai piu' di 3 avvii automatici al giorno,
-- contando tutti i dispositivi. Dopo un problema di accesso serve una lettura chiesta a mano.
create or replace function public.aruba_regola(p_forza boolean) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_oggi timestamptz := date_trunc('day', now() at time zone 'Europe/Rome') at time zone 'Europe/Rome';
  v_tentativi int; v_auto int; v_riuscite int; v_ultima public.aruba_letture; v_ok timestamptz; v_no text;
begin
  select count(*), count(*) filter (where not forzata), count(*) filter (where esito = 'riuscita')
    into v_tentativi, v_auto, v_riuscite from public.aruba_letture where iniziata_il >= v_oggi;
  select * into v_ultima from public.aruba_letture order by iniziata_il desc, id desc limit 1;
  select max(finita_il) into v_ok from public.aruba_letture where esito = 'riuscita';

  if v_ultima.esito = 'in_corso' and v_ultima.iniziata_il > now() - interval '5 minutes' then v_no := 'in_corso';
  elsif v_tentativi >= 6 then v_no := 'troppi_tentativi';
  elsif not coalesce(p_forza, false) then
    if v_ultima.esito = 'accesso' then v_no := 'accesso';
    elsif v_riuscite >= 2 or v_auto >= 3 then v_no := 'fatte_oggi';
    elsif v_ok > now() - interval '5 hours' then v_no := 'recente';
    elsif v_ultima.esito in ('errore','in_corso') and v_ultima.iniziata_il > now() - interval '1 hour' then v_no := 'errore_recente';
    end if;
  end if;
  return jsonb_build_object('parti', v_no is null, 'motivo', v_no, 'ultima_riuscita', v_ok,
    'riuscite_oggi', v_riuscite, 'ultimo_esito', v_ultima.esito, 'ultimo_messaggio', v_ultima.messaggio);
end $$;


-- ═══ 20270102113454 aruba_deposita_riconosce_eliminate

create or replace function public.aruba_deposita(p_lettura bigint, p_doc jsonb) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_xml text := p_doc->>'xml'; v_piva text := regexp_replace(coalesce(p_doc->>'piva', ''), '\D', '', 'g');
  v_num text := trim(coalesce(p_doc->>'numero', '')); v_data date := nullif(p_doc->>'data', '')::date;
  v_fatt bigint; v_tolta bigint; v_id bigint;
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  if not exists (select 1 from public.aruba_letture where id = p_lettura and esito = 'in_corso'
                 and iniziata_il > now() - interval '30 minutes') then raise exception 'lettura non aperta'; end if;
  if v_xml is null or length(v_xml) > 8000000 or position('FatturaElettronica' in left(v_xml, 3000)) = 0 then
    raise exception 'file non valido'; end if;

  -- Stessa P.IVA, stesso numero, stessa data: gia' nel registro CON il suo XML, oppure eliminata da qualcuno.
  if v_piva <> '' and v_num <> '' and v_data is not null then
    select min(f.id) filter (where f.deleted_at is null and length(coalesce(f.fattura_allegata, '')) > 0),
           min(f.id) filter (where f.deleted_at is not null)
      into v_fatt, v_tolta from public.fatture f
     where f.data = v_data
       and regexp_replace(coalesce(f.piva, ''), '\D', '', 'g') = v_piva
       and lower(regexp_replace(f.numero, '[\s.]', '', 'g')) = lower(regexp_replace(v_num, '[\s.]', '', 'g'));
  end if;

  insert into public.aruba_arrivo (aruba_id, lettura_id, fornitore, piva_fornitore, numero, data_doc, data_ricezione,
      tipo_documento, importo, nome_file, xml, stato, motivo, fattura_id, gestita_il)
  values (p_doc->>'id', p_lettura, left(coalesce(p_doc->>'fornitore', ''), 200), v_piva, left(v_num, 80), v_data,
      nullif(p_doc->>'ricezione', '')::date, left(coalesce(p_doc->>'tipo', ''), 10), nullif(p_doc->>'importo', '')::numeric,
      left(coalesce(p_doc->>'nome', ''), 200), case when v_fatt is null then v_xml end,
      case when v_fatt is not null then 'gia_presente' when v_tolta is not null then 'da_vedere' else 'in_arrivo' end,
      case when v_fatt is null and v_tolta is not null then 'Era nel registro ed è stata eliminata. Tocca Riprova solo se la vuoi di nuovo' end,
      v_fatt, case when v_fatt is not null then now() end)
  on conflict (aruba_id) do nothing returning id into v_id;

  if v_id is null then return 'gia_depositata'; end if;
  if v_fatt is not null then return 'gia_presente'; end if;
  update public.aruba_letture set nuove = nuove + 1 where id = p_lettura;
  return 'depositata';
end $$;
