-- CONTROLLO DI QUADRATURA CON ARUBA (02/01/2027)
-- Ogni documento dell'elenco Aruba viene censito con il suo codice, anche prima di scaricarne il file.
-- Aruba dice quanti documenti ha per ogni anno: se i censiti sono di meno, lo script scorre tutto l'elenco.
-- Il conto si fa sui codici di Aruba, non sulle righe del registro: fatture da Gmail e inserite a mano
-- non sono su Aruba e non c'entrano; le autofatture trasmesse allo SDI invece ci sono e si contano.

alter table public.aruba_arrivo
  add column if not exists anno integer,
  add column if not exists posizioni integer[] not null default '{}',  -- un file puo' contenere piu' fatture: Aruba le conta una per una
  add column if not exists vista_lettura bigint,
  add column if not exists vista_il timestamptz,
  add column if not exists tolta_il timestamptz;                       -- non c'e' piu' nell'elenco di Aruba
alter table public.aruba_arrivo drop constraint if exists aruba_arrivo_stato_check;
alter table public.aruba_arrivo add constraint aruba_arrivo_stato_check
  check (stato in ('da_scaricare','in_arrivo','in_corso','importata','gia_presente','da_vedere','scartata'));
update public.aruba_arrivo set anno = extract(year from data_doc)::int where anno is null and data_doc is not null;
create index if not exists aruba_arrivo_anno_idx on public.aruba_arrivo (anno);

create table if not exists public.aruba_quadratura (
  anno integer primary key check (anno between 2019 and 2100),
  totale integer not null,
  verificata_il timestamptz not null default now(),
  completa_il timestamptz       -- ultima volta che l'elenco e' stato scorso da cima a fondo
);
alter table public.aruba_quadratura enable row level security;
revoke all on public.aruba_quadratura from anon, authenticated, public;
grant select on public.aruba_quadratura to authenticated;
drop policy if exists aruba_quadratura_legge on public.aruba_quadratura;
create policy aruba_quadratura_legge on public.aruba_quadratura for select to authenticated using (ceraldi_puo('fatture', false));

-- Nome del file SDI senza estensioni: e' unico per ogni file trasmesso. Vuoto se non ha quella forma.
-- Maiuscole e minuscole CONTANO: IT06628860964_hiFoo e IT06628860964_hiFoO sono due fatture diverse.
create or replace function public.aruba_nome_sdi(p text) returns text
language sql immutable set search_path = '' as $$
  select case when n ~ '^[A-Za-z]{2}[A-Za-z0-9]{2,28}_[A-Za-z0-9]{1,5}$' then n else '' end
  from (select regexp_replace(trim(coalesce(p, '')), '\.(xml|p7m).*$', '', 'i') n) x;
$$;

-- Il documento e' nel registro? Prima per file SDI, poi per P.IVA + numero + data. Solo se la riga ha il documento.
-- Il documento si confronta con '' e mai con length(): length() aprirebbe ogni XML del registro (misurato: 800 ms a ricerca).
create or replace function public.aruba_trova_registro(p_file text, p_piva text, p_numero text, p_data date) returns bigint
language plpgsql stable security definer set search_path = '' as $$
declare v_id bigint; n text := public.aruba_nome_sdi(p_file);
begin
  if n <> '' then
    select min(f.id) into v_id from public.fatture f where f.deleted_at is null
       and (f.fattura_allegata_name = n or left(f.fattura_allegata_name, length(n) + 1) = n || '.')
       and public.aruba_nome_sdi(f.fattura_allegata_name) = n and f.fattura_allegata <> '';
  end if;
  if v_id is null and coalesce(p_piva, '') <> '' and coalesce(p_numero, '') <> '' and p_data is not null then
    select min(f.id) into v_id from public.fatture f where f.data = p_data and f.deleted_at is null
       and regexp_replace(coalesce(f.piva, ''), '\D', '', 'g') = p_piva
       and lower(regexp_replace(f.numero, '[\s.]', '', 'g')) = lower(regexp_replace(p_numero, '[\s.]', '', 'g'))
       and f.fattura_allegata <> '';
  end if;
  return v_id;
end $$;

-- Documenti collegati a una riga che non c'e' piu' (eliminata o unita a un'altra): si ricollegano, altrimenti tornano visibili.
create or replace function public.aruba_ricollega() returns void
language plpgsql volatile security definer set search_path = '' as $$
declare r record; v_id bigint;
begin
  for r in select a.id, a.nome_file, a.piva_fornitore, a.numero, a.data_doc, a.xml is not null ha_xml from public.aruba_arrivo a
            where a.stato in ('importata','gia_presente')
              and not exists (select 1 from public.fatture f where f.id = a.fattura_id and f.deleted_at is null) loop
    v_id := public.aruba_trova_registro(r.nome_file, r.piva_fornitore, r.numero, r.data_doc);
    update public.aruba_arrivo set fattura_id = v_id,
        stato = case when v_id is not null then 'gia_presente' when r.ha_xml then 'da_vedere' else 'da_scaricare' end,
        motivo = case when v_id is null then 'Era nel registro, poi la fattura è stata tolta. Tocca Riprova solo se la vuoi di nuovo' end
     where id = r.id;
  end loop;
end $$;

-- Script: consegna una pagina dell'elenco. Risponde quanti documenti di quell'anno risultano censiti.
create function public.aruba_censisci(p_lettura bigint, p_anno integer, p_totale integer, p_righe jsonb) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare r record;
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  if not exists (select 1 from public.aruba_letture where id = p_lettura and esito = 'in_corso'
                 and iniziata_il > now() - interval '30 minutes') then raise exception 'lettura non aperta'; end if;
  if p_totale is null or p_totale < 0 or jsonb_typeof(p_righe) <> 'array' or jsonb_array_length(p_righe) > 200 then raise exception 'elenco non valido'; end if;

  -- Il registro si guarda una volta sola per pagina, non una volta per fattura.
  for r in with reg as materialized (
             select public.aruba_nome_sdi(f.fattura_allegata_name) n, min(f.id) fid from public.fatture f
              where f.deleted_at is null and f.fattura_allegata_name ~ '_' and f.fattura_allegata <> '' group by 1)
           select p.*, reg.fid from (select x->>'id' id, array_agg(distinct coalesce((x->>'pos')::int, 0)) pos, min(x->>'file') nomefile, min(x->>'numero') numero,
                  min(x->>'fornitore') fornitore, min(nullif(x->>'data', ''))::date data_doc, min(nullif(x->>'ricezione', ''))::date ricezione,
                  min(x->>'tipo') tipo, sum(nullif(x->>'importo', '')::numeric) importo
             from jsonb_array_elements(p_righe) x where coalesce(x->>'id', '') <> '' group by 1) p
           left join reg on reg.n = public.aruba_nome_sdi(p.nomefile) and reg.n <> '' loop
    update public.aruba_arrivo a set anno = p_anno, tolta_il = null, vista_lettura = p_lettura, vista_il = now(),
        posizioni = (select array_agg(distinct z) from unnest(a.posizioni || r.pos) z)
     where a.aruba_id = r.id;
    if not found then
      insert into public.aruba_arrivo (aruba_id, lettura_id, fornitore, numero, data_doc, data_ricezione, tipo_documento, importo, nome_file,
          stato, fattura_id, gestita_il, anno, posizioni, vista_lettura, vista_il)
      values (r.id, p_lettura, left(coalesce(r.fornitore, ''), 200), left(coalesce(r.numero, ''), 80), r.data_doc, r.ricezione,
          case when r.tipo ~ '^TD\d\d$' then r.tipo else '' end, r.importo, left(coalesce(r.nomefile, ''), 200),
          case when r.fid is null then 'da_scaricare' else 'gia_presente' end, r.fid, case when r.fid is not null then now() end,
          p_anno, r.pos, p_lettura, now());
    end if;
  end loop;

  insert into public.aruba_quadratura (anno, totale) values (p_anno, p_totale)
  on conflict (anno) do update set totale = excluded.totale, verificata_il = now();
  return (select coalesce(sum(greatest(cardinality(posizioni), 1)), 0) from public.aruba_arrivo where anno = p_anno and tolta_il is null);
end $$;

-- Script: ha scorso l'elenco dell'anno da cima a fondo. Vale solo se ha visto davvero tutti i documenti dichiarati da Aruba.
create function public.aruba_scansione_fine(p_lettura bigint, p_anno integer) returns integer
language plpgsql volatile security definer set search_path = '' as $$
declare v_visti int; v_totale int;
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  select totale into v_totale from public.aruba_quadratura where anno = p_anno;
  select coalesce(sum(greatest(cardinality(posizioni), 1)), 0) into v_visti from public.aruba_arrivo where anno = p_anno and vista_lettura = p_lettura;
  if v_visti >= v_totale then
    update public.aruba_arrivo set tolta_il = now() where anno = p_anno and tolta_il is null and vista_lettura is distinct from p_lettura;
    update public.aruba_quadratura set completa_il = now() where anno = p_anno;
  end if;
  return greatest(0, v_totale - v_visti);
end $$;

-- Script: quali file scaricare, dal piu' recente.
create function public.aruba_da_scaricare(p_lettura bigint, p_massimo integer default 150) returns table (aruba_id text, anno integer, numero text, fornitore text, ricezione date, importo numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  return query select a.aruba_id, a.anno, a.numero, a.fornitore, a.data_ricezione, a.importo from public.aruba_arrivo a
    where a.stato = 'da_scaricare' and a.tolta_il is null order by a.data_ricezione desc nulls last, a.id desc limit least(greatest(p_massimo, 1), 500);
end $$;

-- Gli script gia' installati: un documento censito ma non ancora scaricato per loro manca ancora.
create or replace function public.aruba_mancanti(p_ids text[]) returns text[]
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  if coalesce(array_length(p_ids, 1), 0) > 500 then raise exception 'troppi codici'; end if;
  return coalesce((select array_agg(distinct x) from unnest(p_ids) x
    where not exists (select 1 from public.aruba_arrivo a where a.aruba_id = x and a.stato <> 'da_scaricare')), '{}');
end $$;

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

  -- Gia' nel registro CON il suo documento, oppure eliminata da qualcuno.
  v_fatt := public.aruba_trova_registro(p_doc->>'nome', v_piva, v_num, v_data);
  if v_fatt is null and v_piva <> '' and v_num <> '' and v_data is not null then
    select min(f.id) into v_tolta from public.fatture f
     where f.deleted_at is not null and f.data = v_data and regexp_replace(coalesce(f.piva, ''), '\D', '', 'g') = v_piva
       and lower(regexp_replace(f.numero, '[\s.]', '', 'g')) = lower(regexp_replace(v_num, '[\s.]', '', 'g'));
  end if;

  insert into public.aruba_arrivo as a (aruba_id, lettura_id, fornitore, piva_fornitore, numero, data_doc, data_ricezione,
      tipo_documento, importo, nome_file, xml, stato, motivo, fattura_id, gestita_il, anno)
  values (p_doc->>'id', p_lettura, left(coalesce(p_doc->>'fornitore', ''), 200), v_piva, left(v_num, 80), v_data,
      nullif(p_doc->>'ricezione', '')::date, left(coalesce(p_doc->>'tipo', ''), 10), nullif(p_doc->>'importo', '')::numeric,
      left(coalesce(p_doc->>'nome', ''), 200), case when v_fatt is null then v_xml end,
      case when v_fatt is not null then 'gia_presente' when v_tolta is not null then 'da_vedere' else 'in_arrivo' end,
      case when v_fatt is null and v_tolta is not null then 'Era nel registro ed è stata eliminata. Tocca Riprova solo se la vuoi di nuovo' end,
      v_fatt, case when v_fatt is not null then now() end, extract(year from v_data)::int)
  on conflict (aruba_id) do update set lettura_id = excluded.lettura_id, fornitore = coalesce(nullif(excluded.fornitore, ''), a.fornitore),
      piva_fornitore = excluded.piva_fornitore, numero = excluded.numero, data_doc = excluded.data_doc,
      data_ricezione = coalesce(excluded.data_ricezione, a.data_ricezione), tipo_documento = excluded.tipo_documento,
      importo = coalesce(excluded.importo, a.importo), nome_file = coalesce(nullif(excluded.nome_file, ''), a.nome_file), xml = excluded.xml,
      -- a.motivo: era nel registro ed e' stata tolta, quindi non rientra da sola
      stato = case when excluded.stato = 'in_arrivo' and a.motivo is not null then 'da_vedere' else excluded.stato end,
      motivo = coalesce(excluded.motivo, case when excluded.stato = 'in_arrivo' then a.motivo end),
      fattura_id = excluded.fattura_id, depositato_il = now()
    where a.stato = 'da_scaricare'
  returning id into v_id;

  if v_id is null then return 'gia_depositata'; end if;
  if v_fatt is not null then return 'gia_presente'; end if;
  update public.aruba_letture set nuove = nuove + 1 where id = p_lettura;
  return 'depositata';
end $$;

create or replace function public.aruba_inizia(p_dispositivo text, p_forza boolean default false, p_script text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb; v_id bigint; v_dal date; v_anno int := extract(year from now() at time zone 'Europe/Rome')::int;
begin
  if not public.aruba_chiave_ok() then raise exception 'chiave non valida' using errcode = '42501'; end if;
  perform pg_advisory_xact_lock(hashtext('aruba_inizia'));
  v := public.aruba_regola(p_forza);
  if not (v->>'parti')::boolean then
    return jsonb_build_object('parti', false, 'motivo', v->>'motivo');
  end if;
  insert into public.aruba_letture (dispositivo, forzata, script)
  values (left(coalesce(p_dispositivo, ''), 60), coalesce(p_forza, false), nullif(left(trim(p_script), 80), '')) returning id into v_id;

  perform public.aruba_ricollega();
  -- Dopo 30 giorni, se il registro ha il suo documento, la copia qui non serve piu'.
  update public.aruba_arrivo a set xml = null
   where a.xml is not null and a.stato in ('importata','gia_presente') and a.gestita_il < now() - interval '30 days'
     and exists (select 1 from public.fatture f where f.id = a.fattura_id and f.fattura_allegata <> '');

  -- "dal" serve solo agli script gia' installati. "anni": quest'anno e il precedente, con una scansione
  -- completa almeno ogni 7 giorni anche quando i numeri tornano.
  v_dal := least((now() - interval '30 days')::date,
                 coalesce(((v->>'ultima_riuscita')::timestamptz - interval '10 days')::date, 'infinity'::date));
  return jsonb_build_object('parti', true, 'lettura', v_id, 'dal', v_dal, 'anni',
    (select jsonb_agg(jsonb_build_object('anno', y, 'completa', coalesce(q.completa_il < now() - interval '7 days', true)) order by y desc)
       from generate_series(v_anno - 1, v_anno) y left join public.aruba_quadratura q on q.anno = y));
end $$;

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
    select count(*), max(greatest(depositato_il, vista_il)) into v_controllate, v_mossa from public.aruba_arrivo
     where lettura_id = v_ultima.id or vista_lettura = v_ultima.id;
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

-- Il conto, anno per anno: dove si trova ogni documento che Aruba dice di avere.
create or replace function public.aruba_conto() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('anno', q.anno, 'aruba', q.totale, 'controllate', c.tutte, 'mancano', greatest(0, q.totale - c.tutte),
      'nel_registro', c.registro, 'in_arrivo', c.arrivo, 'da_vedere', c.vedere, 'scartate', c.scartate, 'da_scaricare', c.scaricare,
      'tolte', c.tolte, 'verificata_il', q.verificata_il, 'completa_il', q.completa_il) order by q.anno desc), '[]')
  from public.aruba_quadratura q cross join lateral (
    select coalesce(sum(n), 0) tutte, coalesce(sum(n) filter (where st = 'registro'), 0) registro, coalesce(sum(n) filter (where st in ('in_arrivo','in_corso')), 0) arrivo,
           coalesce(sum(n) filter (where st = 'da_vedere'), 0) vedere, coalesce(sum(n) filter (where st = 'scartata'), 0) scartate,
           coalesce(sum(n) filter (where st = 'da_scaricare'), 0) scaricare, coalesce(sum(n) filter (where st = 'tolta'), 0) tolte
      from (select greatest(cardinality(a.posizioni), 1) n,
                   case when a.stato not in ('importata','gia_presente') then a.stato when f.id is not null then 'registro' else 'tolta' end st
              from public.aruba_arrivo a left join public.fatture f on f.id = a.fattura_id and f.deleted_at is null
             where a.anno = q.anno and a.tolta_il is null) z) c
  where q.anno >= extract(year from now() at time zone 'Europe/Rome')::int - 1;
$$;

create or replace function public.aruba_stato() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.ceraldi_puo('fatture', false) then raise exception 'non autorizzato' using errcode = '42501'; end if;
  return public.aruba_regola(false) || jsonb_build_object(
    'forzabile', (public.aruba_regola(true)->>'parti')::boolean,
    'in_arrivo', (select count(*) from public.aruba_arrivo where stato in ('in_arrivo','in_corso')),
    'da_vedere', (select count(*) from public.aruba_arrivo where stato = 'da_vedere'),
    'da_scaricare', (select count(*) from public.aruba_arrivo where stato = 'da_scaricare' and tolta_il is null),
    'conto', public.aruba_conto(),
    'da_sole', coalesce((select data::jsonb->>'auto' = 'true' from public.ceraldi_stato_condiviso where id = 'aruba_import'), false));
end $$;

-- Ogni mattina: avvisa se da due giorni non c'e' una lettura completa, o se restano documenti non scaricati.
create or replace function public.aruba_sentinella(p_prova boolean default false) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v_ok timestamptz; v_giorni int; v_mancano int; v_titolo text; v_testo text;
  anon text := 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFhcXFwdHBwcm1mamxvbG9yZGFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU4NDQ3MDgsImV4cCI6MjA5MTQyMDcwOH0.kTnxsNY3tua_ya4LCB8-vkVdQ1QBPGtLL7Gfg121d1o';  -- chiave pubblica
begin
  if not exists (select 1 from public.aruba_letture) then return 'mai usata'; end if;
  select max(finita_il) into v_ok from public.aruba_letture where esito = 'riuscita';
  select coalesce(sum((x->>'mancano')::int + (x->>'da_scaricare')::int), 0) into v_mancano from jsonb_array_elements(public.aruba_conto()) x;
  v_giorni := floor(extract(epoch from now() - coalesce(v_ok, (select min(iniziata_il) from public.aruba_letture))) / 86400);
  if v_giorni >= 2 then
    v_titolo := '📬 Fatture Aruba non lette da ' || v_giorni || ' giorni';
    v_testo := 'Apri Fatture dall''iPhone collegato: la lettura riprende da sola.';
  elsif v_mancano > 0 and exists (select 1 from public.aruba_letture where esito <> 'in_corso' and finita_il < now() - interval '12 hours') then
    v_titolo := '📬 ' || case when v_mancano = 1 then '1 fattura su Aruba non è ancora arrivata' else v_mancano || ' fatture su Aruba non sono ancora arrivate' end;
    v_testo := 'Apri il Registro: vedi quali sono e tocca «Leggi adesso».';
  else return 'ok'; end if;
  -- Lo stesso avviso al massimo ogni due giorni.
  if exists (select 1 from public.notifiche where app = 'fatture' and tipo = 'aruba' and creata_il > now() - interval '47 hours') then return 'gia avvisato'; end if;
  if p_prova then return v_titolo || ' | ' || v_testo; end if;
  perform net.http_post(url := 'https://qaqqptpprmfjlolordaq.supabase.co/functions/v1/notifica',
    headers := jsonb_build_object('Content-Type', 'application/json', 'apikey', anon, 'Authorization', 'Bearer ' || anon, 'x-sistema-secret', (select valore from public.app_segreti where chiave = 'sistema_secret')),
    body := jsonb_build_object('app', 'fatture', 'tipo', 'aruba', 'titolo', v_titolo, 'testo', v_testo,
      'link', 'https://valerioceraldi-hub.github.io/Ceraldi/Primanota.html#registro'), timeout_milliseconds := 30000);
  return 'avviso inviato: ' || v_titolo;
end $$;

revoke all on function public.aruba_nome_sdi(text), public.aruba_trova_registro(text, text, text, date), public.aruba_ricollega(),
  public.aruba_censisci(bigint, integer, integer, jsonb), public.aruba_scansione_fine(bigint, integer), public.aruba_da_scaricare(bigint, integer),
  public.aruba_conto(), public.aruba_sentinella(boolean) from public, anon, authenticated;
grant execute on function public.aruba_censisci(bigint, integer, integer, jsonb), public.aruba_scansione_fine(bigint, integer),
  public.aruba_da_scaricare(bigint, integer) to anon;

-- Avviso: ogni mattina alle 7:20 UTC (8:20 in inverno, 9:20 d'estate).
do $$ begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.schedule('aruba_sentinella', '20 7 * * *', 'select public.aruba_sentinella()');
  end if;
end $$;
