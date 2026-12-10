-- FATTURE ESTERE v10.62.0 (10/12/2026)
-- 1. Solo documenti intestati a Ceraldi Group Srl: un documento leggibile intestato ad altri va tra le scartate,
--    con il motivo. Eccezione: se esiste un'autofattura che lo cita o dello stesso fornitore, decide l'utente
--    (da_chiarire = 'non_intestata'); se l'utente lo tiene, da_chiarire = 'tenuta' e la regola non lo tocca più.
-- 2. Doppioni da più mittenti: stesso PDF (pdf_hash) = stesso documento, sempre.
-- 3. Pagamenti in valuta: euro addebitati letti dalla ricevuta (importo_eur) e cambi ufficiali BCE (cambi_bce).
-- 4. Controllo dell'autofattura: una sola funzione (fatture_gmail_af_calcola) confronta l'autofattura con la
--    fattura estera (numero citato, data citata, imponibile = importo in valuta al cambio BCE del giorno o dei
--    giorni lavorativi prima). Il risultato sta in af_controllo, ricalcolato da un trigger a ogni modifica.
--    L'utente decide: confermata / da_correggere / collega un'altra (af_manuale: il database non la cambia più).

alter table public.fatture_gmail
  add column if not exists importo_eur numeric(12,2),
  add column if not exists intestatario text,
  add column if not exists da_chiarire text,
  add column if not exists af_esito text,
  add column if not exists af_esito_il timestamptz,
  add column if not exists af_manuale boolean not null default false,
  add column if not exists af_controllo jsonb;
do $$ begin
  alter table public.fatture_gmail add constraint fatture_gmail_af_esito_check check (af_esito is null or af_esito in ('confermata', 'da_correggere'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.fatture_gmail add constraint fatture_gmail_da_chiarire_check check (da_chiarire is null or da_chiarire in ('non_intestata', 'tenuta'));
exception when duplicate_object then null; end $$;

-- cambi ufficiali BCE: 1 EUR = tasso <valuta>. Li scrive solo la funzione fatture-gmail (service role).
create table if not exists public.cambi_bce (
  valuta text not null check (valuta ~ '^[A-Z]{3}$'),
  data date not null,
  tasso numeric(14,6) not null check (tasso > 0),
  caricato_il timestamptz not null default now(),
  primary key (valuta, data)
);
alter table public.cambi_bce enable row level security;
drop policy if exists cambi_bce_legge on public.cambi_bce;
create policy cambi_bce_legge on public.cambi_bce for select using (public.ceraldi_puo('fatture', false));

-- ── il controllo: una funzione sola ──
create or replace function public.fatture_gmail_af_calcola(g public.fatture_gmail)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare
  v text := upper(coalesce(nullif(g.valuta, ''), 'EUR'));
  att numeric; tas numeric; tdata date;
  a record; imp numeric; rif text; drif date; ng text;
  num_ok boolean; dat_ok boolean; imp_ok boolean; c record; ok_tas numeric; ok_data date; base date; stato text;
begin
  if coalesce(g.categoria, '') <> 'estera' or coalesce(g.importo, 0) <= 0 then return null; end if;
  -- quanto vale in euro al cambio ufficiale (BCE del giorno della fattura, o l'ultimo giorno lavorativo prima)
  if v = 'EUR' then att := g.importo;
  elsif g.data_doc is not null then
    select x.data, x.tasso into tdata, tas from public.cambi_bce x
     where x.valuta = v and x.data <= g.data_doc and x.data >= g.data_doc - 10 order by x.data desc limit 1;
    if tas > 0 then att := round(g.importo / tas, 2); end if;
  end if;
  if g.autofattura_id is null then
    return jsonb_build_object('stato', case when att is null then 'senza_cambio' else 'manca' end,
      'valuta', v, 'importo', g.importo, 'atteso', att, 'cambio', tas, 'cambio_data', tdata);
  end if;
  select f.id, f.numero, f.data, f.totale_imponibile, f.importo, f.fattura_allegata, f.deleted_at into a
    from public.fatture f where f.id = g.autofattura_id;
  if a.id is null or a.deleted_at is not null then
    return jsonb_build_object('stato', 'sparita', 'valuta', v, 'importo', g.importo, 'atteso', att, 'cambio', tas, 'cambio_data', tdata);
  end if;
  imp := coalesce(a.totale_imponibile, a.importo);
  rif := coalesce(public.fatt_xml_collegata(a.fattura_allegata), '');
  begin
    drif := substring(a.fattura_allegata from '<DatiFattureCollegate>.*?<Data>([0-9]{4}-[0-9]{2}-[0-9]{2})</Data>')::date;
  exception when others then drif := null; end;
  ng := public.fatt_norm_num(g.numero);
  num_ok := case when rif = '' or ng = '' then null
                 when rif = ng then true
                 when least(length(rif), length(ng)) >= 6 and (left(rif, length(ng)) = ng or left(ng, length(rif)) = rif) then true
                 else false end;
  dat_ok := case when drif is null or g.data_doc is null then null else drif = g.data_doc end;
  if v = 'EUR' then imp_ok := abs(imp - g.importo) <= 0.02;
  else
    base := coalesce(g.data_doc, drif);
    if base is not null then
      for c in select x.data, x.tasso from public.cambi_bce x
                where x.valuta = v and x.data <= base and x.data >= base - 10 order by x.data desc limit 4 loop
        if abs(imp - round(g.importo / c.tasso, 2)) <= 0.02 then ok_tas := c.tasso; ok_data := c.data; exit; end if;
      end loop;
    end if;
    imp_ok := case when ok_tas is not null then true when att is null then null else false end;
  end if;
  stato := case when num_ok is false or dat_ok is false or imp_ok is false then 'diversa'
                when imp_ok is null then 'senza_cambio' else 'ok' end;
  return jsonb_build_object('stato', stato, 'valuta', v, 'importo', g.importo, 'atteso', att, 'cambio', tas, 'cambio_data', tdata,
    'af_numero', a.numero, 'imponibile', imp,
    'cambio_usato', case when v <> 'EUR' and imp > 0 then round(g.importo / imp, 4) end,
    'cambio_ok', ok_tas, 'cambio_ok_data', ok_data, 'importo_ok', imp_ok,
    'rif', nullif(rif, ''), 'numero_ok', num_ok, 'data_rif', drif, 'data_ok', dat_ok);
end $$;

create or replace function public.fatture_gmail_controllo_trg()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  -- un'altra autofattura: la decisione presa su quella di prima non vale più
  if tg_op = 'UPDATE' and new.autofattura_id is distinct from old.autofattura_id then
    new.af_esito := null; new.af_esito_il := null;
  end if;
  new.af_controllo := public.fatture_gmail_af_calcola(new);
  return new;
end $$;
drop trigger if exists trg_fatture_gmail_controllo on public.fatture_gmail;
create trigger trg_fatture_gmail_controllo before insert or update on public.fatture_gmail
  for each row execute function public.fatture_gmail_controllo_trg();

-- cambiando autofattura, la vecchia non porta più il costo della fattura estera
create or replace function public.fatture_gmail_collega_af_trg()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if old.autofattura_id is not null and old.autofattura_id is distinct from new.autofattura_id
     and coalesce(old.fattura_id, new.fattura_id) is not null then
    -- NB: se l'XML dell'autofattura cita la fattura, il trigger di fatture la ricollega: il documento dice così
    update public.fatture set fattura_collegata_id = null
     where id = old.autofattura_id and fattura_collegata_id = coalesce(old.fattura_id, new.fattura_id) and deleted_at is null;
  end if;
  if new.fattura_id is not null and new.autofattura_id is not null
     and (new.fattura_id is distinct from old.fattura_id or new.autofattura_id is distinct from old.autofattura_id) then
    update public.fatture set fattura_collegata_id = new.fattura_id
     where id = new.autofattura_id and fattura_collegata_id is null and deleted_at is null;
  end if;
  return null;
end $$;

-- ricalcolo (dopo aver caricato i cambi BCE)
create or replace function public.fatture_gmail_af_ricalcola(p_ids bigint[] default null)
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare n int;
begin
  if not (coalesce(auth.role(), '') = 'service_role' or public.ceraldi_puo('fatture', false)) then
    raise exception 'non autorizzato';
  end if;
  update public.fatture_gmail g set af_controllo = public.fatture_gmail_af_calcola(g)
   where g.categoria = 'estera' and (p_ids is null or g.id = any(p_ids));
  get diagnostics n = row_count;
  return n;
end $$;

-- autofatture che possono essere di questo documento, ognuna con lo stesso controllo
create or replace function public.fatture_gmail_af_candidati(p_id bigint, p_tutte boolean default false)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare g public.fatture_gmail; gx public.fatture_gmail; f record; k jsonb; out jsonb := '[]'::jsonb;
        nome text; piva text; altra bigint; stesso boolean;
begin
  if not public.ceraldi_puo('fatture', false) then raise exception 'non autorizzato'; end if;
  select * into g from public.fatture_gmail where id = p_id;
  if g.id is null then return out; end if;
  nome := lower(regexp_replace(coalesce(g.fornitore, ''), '[^a-zA-Z0-9]', '', 'g'));
  piva := public.fatt_norm_piva(g.piva_fornitore);
  for f in select a.id, a.numero, a.data, a.fornitore, a.piva, a.tipo_documento, coalesce(a.totale_imponibile, a.importo) imp
             from public.fatture a
            where a.deleted_at is null and public.fatt_e_autofattura(a.tipo_documento)
              and (g.data_doc is null or a.data between g.data_doc - 45 and g.data_doc + 800)
            order by a.data desc limit 400 loop
    stesso := (piva <> '' and piva <> '99999999999' and public.fatt_norm_piva(f.piva) = piva)
           or (nome <> '' and lower(regexp_replace(coalesce(f.fornitore, ''), '[^a-zA-Z0-9]', '', 'g')) = nome);
    gx := g; gx.autofattura_id := f.id;
    k := public.fatture_gmail_af_calcola(gx);
    if not coalesce(p_tutte or stesso or f.id = g.autofattura_id or (k->>'numero_ok') = 'true' or (k->>'importo_ok') = 'true', false) then continue; end if;
    altra := null;
    select x.id into altra from public.fatture_gmail x where x.autofattura_id = f.id and x.id <> g.id and x.doppione_di is null limit 1;
    out := out || jsonb_build_array(jsonb_build_object('id', f.id, 'numero', f.numero, 'data', f.data, 'fornitore', f.fornitore,
      'tipo', f.tipo_documento, 'imponibile', f.imp, 'stesso_fornitore', stesso, 'controllo', k,
      'collegata_a', altra, 'attuale', coalesce(f.id = g.autofattura_id, false)));
    if jsonb_array_length(out) >= 60 then exit; end if;
  end loop;
  return out;
end $$;

-- scelta dell'utente: l'app scrive autofattura_id (e af_manuale = true) con una modifica normale, così «Annulla»
-- la può disfare. I controlli li fa il database: un'autofattura vera del registro (trigger qui sotto) e una sola
-- fattura estera per autofattura (indice unico).
create unique index if not exists fatture_gmail_af_unica on public.fatture_gmail (autofattura_id)
  where autofattura_id is not null and doppione_di is null;
create or replace function public.fatture_gmail_controllo_trg()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if new.autofattura_id is not null and (tg_op = 'INSERT' or new.autofattura_id is distinct from old.autofattura_id)
     and not exists (select 1 from public.fatture f where f.id = new.autofattura_id and f.deleted_at is null and public.fatt_e_autofattura(f.tipo_documento)) then
    raise exception 'Non è un''autofattura del registro';
  end if;
  if tg_op = 'UPDATE' and new.autofattura_id is distinct from old.autofattura_id then
    new.af_esito := null; new.af_esito_il := null;
  end if;
  new.af_controllo := public.fatture_gmail_af_calcola(new);
  return new;
end $$;

revoke all on function public.fatture_gmail_af_calcola(public.fatture_gmail) from public, anon, authenticated;
revoke all on function public.fatture_gmail_af_ricalcola(bigint[]) from public, anon;
revoke all on function public.fatture_gmail_af_candidati(bigint, boolean) from public, anon;
grant execute on function public.fatture_gmail_af_ricalcola(bigint[]) to authenticated, service_role;
grant execute on function public.fatture_gmail_af_candidati(bigint, boolean) to authenticated, service_role;
grant execute on function public.fatture_gmail_af_calcola(public.fatture_gmail) to service_role;

-- ── collegamenti automatici ──
create or replace function public.fatture_gmail_ricollega(p_solo_id bigint default null::bigint)
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare g record; fid bigint; n int; afid bigint; afdata date; aftd text; dop_id bigint; dop_data timestamptz; cambiati int := 0;
        piva_ceraldi constant text := '04523831214';
begin
  for g in select * from public.fatture_gmail
            where (stato in ('da_leggere', 'attesa_sdi') or (categoria = 'estera' and autofattura_id is null and stato in ('importata', 'gia_in_registro')))
              and (p_solo_id is null or id = p_solo_id)
            order by coalesce(email_data, ricevuto_il), id loop
    -- 1. doppione: stesso PDF (anche da un altro mittente), oppure stessa fattura (numero, data, importo, valuta)
    if g.stato = 'da_leggere' and g.doppione_di is null then
      dop_id := null;
      select h.id, h.email_data into dop_id, dop_data from public.fatture_gmail h
       where h.id <> g.id and h.doppione_di is null and h.stato not in ('scartata', 'ignorata')
         and (h.pdf_hash = g.pdf_hash
              or ((public.fatt_norm_piva(g.piva_fornitore) <> '' or length(public.fatt_norm_num(g.numero)) >= 6)
                  and g.importo is not null and g.data_doc is not null
                  and public.fatt_norm_piva(h.piva_fornitore) = public.fatt_norm_piva(g.piva_fornitore)
                  and h.importo = g.importo and coalesce(h.valuta, 'EUR') = coalesce(g.valuta, 'EUR') and h.data_doc = g.data_doc
                  and public.fatt_norm_num(h.numero) = public.fatt_norm_num(g.numero)))
         and (coalesce(h.email_data, h.ricevuto_il), h.id) < (coalesce(g.email_data, g.ricevuto_il), g.id)
       order by coalesce(h.email_data, h.ricevuto_il), h.id limit 1;
      if dop_id is not null then
        update public.fatture_gmail set stato = 'scartata', doppione_di = dop_id, gestita_il = now(),
               motivo = 'doppione: la stessa fattura è arrivata anche il ' || to_char(coalesce(dop_data, now()), 'DD/MM/YYYY') || ' · ' || coalesce(motivo, '')
         where id = g.id;
        -- la ricevuta passa alla fattura quello che sa del pagamento
        update public.fatture_gmail set pagata_il = coalesce(pagata_il, g.pagata_il),
               pagamento_rilevato = coalesce(pagamento_rilevato, g.pagamento_rilevato),
               importo_eur = coalesce(importo_eur, g.importo_eur)
         where id = dop_id;
        cambiati := cambiati + 1;
        continue;
      end if;
    end if;
    -- 2. già nel registro / fattura italiana dal SdI
    fid := g.fattura_id;
    if fid is null and g.stato in ('da_leggere', 'attesa_sdi') then
      if public.fatt_norm_num(g.numero) <> '' and public.fatt_norm_piva(g.piva_fornitore) <> '' then
        select f.id into fid from public.fatture f
         where f.deleted_at is null and not public.fatt_e_autofattura(f.tipo_documento)
           and public.fatt_norm_piva(f.piva) = public.fatt_norm_piva(g.piva_fornitore)
           and (public.fatt_norm_num(f.numero) = public.fatt_norm_num(g.numero) or public.fatt_norm_num(f.fatt_num) = public.fatt_norm_num(g.numero))
         limit 1;
      end if;
      if fid is null and length(public.fatt_norm_num(g.numero)) >= 6 and g.data_doc is not null then
        select count(*), min(f.id) into n, fid from public.fatture f
         where f.deleted_at is null and not public.fatt_e_autofattura(f.tipo_documento)
           and (public.fatt_norm_num(f.numero) = public.fatt_norm_num(g.numero) or public.fatt_norm_num(f.fatt_num) = public.fatt_norm_num(g.numero))
           and abs(f.data - g.data_doc) <= 3;
        if n <> 1 then fid := null; end if;
      end if;
      if fid is null and public.fatt_norm_piva(g.piva_fornitore) <> '' and coalesce(g.importo, 0) > 0 and coalesce(g.valuta, 'EUR') = 'EUR' then
        select count(*), min(f.id) into n, fid from public.fatture f
         where f.deleted_at is null and not public.fatt_e_autofattura(f.tipo_documento) and coalesce(f.tipo, 'fattura') = 'fattura'
           and public.fatt_norm_piva(f.piva) = public.fatt_norm_piva(g.piva_fornitore)
           and abs(abs(f.importo) - g.importo) < 0.005
           and (g.data_doc is null or abs(f.data - g.data_doc) <= 60);
        if n <> 1 then fid := null; end if;
      end if;
      if fid is null and g.data_doc is not null and coalesce(g.importo, 0) > 0 and coalesce(g.valuta, 'EUR') = 'EUR' then
        select count(*), min(f.id) into n, fid from public.fatture f
         where f.data = g.data_doc and f.deleted_at is null and f.tipo = 'fattura' and not public.fatt_e_autofattura(f.tipo_documento)
           and abs(abs(f.importo) - g.importo) < 0.005;
        if n <> 1 then fid := null; end if;
      end if;
      if fid is not null then
        update public.fatture_gmail set stato = 'gia_in_registro', fattura_id = fid, gestita_il = now(),
               motivo = coalesce(motivo, '') || ' · già nel registro (collegata da sola)'
         where id = g.id;
        g.fattura_id := fid;
        cambiati := cambiati + 1;
      elsif g.stato = 'da_leggere' and coalesce(g.categoria, '') <> 'estera' and coalesce(g.intestata_ceraldi, true)
            and public.fatt_norm_piva(g.piva_fornitore) ~ '^[0-9]{11}$' and public.fatt_norm_piva(g.piva_fornitore) <> piva_ceraldi
            and (public.fatt_norm_num(g.numero) <> '' or coalesce(g.importo, 0) > 0) then
        update public.fatture_gmail set stato = 'attesa_sdi',
               motivo = coalesce(motivo, '') || ' · fornitore italiano: la fattura arriva dal SdI, non si importa a mano'
         where id = g.id;
        g.stato := 'attesa_sdi';
        cambiati := cambiati + 1;
      end if;
    end if;
    -- 3. autofattura già nel registro (mai se l'hai scelta tu: af_manuale)
    if g.categoria = 'estera' and g.autofattura_id is null and not g.af_manuale then
      afid := null; aftd := null;
      select a.id, a.data, a.tipo_documento into afid, afdata, aftd from public.fatture a
       where a.deleted_at is null and public.fatt_e_autofattura(a.tipo_documento)
         and not exists (select 1 from public.fatture_gmail x where x.autofattura_id = a.id and x.id <> g.id and x.doppione_di is null)
         and ((g.fattura_id is not null and a.fattura_collegata_id = g.fattura_id)
           or (public.fatt_norm_num(g.numero) <> '' and public.fatt_xml_collegata(a.fattura_allegata) <> ''
               and (public.fatt_xml_collegata(a.fattura_allegata) = public.fatt_norm_num(g.numero)
                    or (least(length(public.fatt_norm_num(g.numero)), length(public.fatt_xml_collegata(a.fattura_allegata))) >= 6
                        and (left(public.fatt_norm_num(g.numero), length(public.fatt_xml_collegata(a.fattura_allegata))) = public.fatt_xml_collegata(a.fattura_allegata)
                          or left(public.fatt_xml_collegata(a.fattura_allegata), length(public.fatt_norm_num(g.numero))) = public.fatt_norm_num(g.numero))))))
       order by a.data limit 1;
      if afid is null and public.fatt_norm_piva(g.piva_fornitore) <> '' and coalesce(g.importo, 0) > 0 and coalesce(g.valuta, 'EUR') = 'EUR' then
        select count(*), min(a.id) into n, afid from public.fatture a
         where a.deleted_at is null and public.fatt_e_autofattura(a.tipo_documento)
           and public.fatt_norm_piva(a.piva) = public.fatt_norm_piva(g.piva_fornitore)
           and abs(coalesce(a.totale_imponibile, a.importo) - g.importo) < 0.005
           and not exists (select 1 from public.fatture_gmail x where x.autofattura_id = a.id and x.id <> g.id and x.doppione_di is null);
        if n <> 1 then afid := null; else select a.data, a.tipo_documento into afdata, aftd from public.fatture a where a.id = afid; end if;
      end if;
      if afid is not null then
        update public.fatture_gmail set autofattura_id = afid, autofattura_inviata_il = coalesce(autofattura_inviata_il, afdata),
               operazione_estera = case when operazione_estera = 'da_definire' and aftd in ('TD17', 'TD18', 'TD19') then lower(aftd) else operazione_estera end
         where id = g.id;
        g.autofattura_id := afid;
        cambiati := cambiati + 1;
      end if;
    end if;
    if g.fattura_id is not null and g.autofattura_id is not null then
      update public.fatture set fattura_collegata_id = g.fattura_id
       where id = g.autofattura_id and fattura_collegata_id is null and deleted_at is null;
    end if;
    -- 4. non intestata a Ceraldi Group Srl (e il PDF si legge): fuori, salvo che esista un'autofattura (decidi tu)
    if g.stato = 'da_leggere' and g.fattura_id is null and g.intestata_ceraldi is false
       and length(regexp_replace(coalesce(g.testo, ''), '\s', '', 'g')) >= 80
       and coalesce(g.da_chiarire, '') <> 'tenuta' then
      if g.autofattura_id is not null or exists (
           select 1 from public.fatture a
            where a.deleted_at is null and public.fatt_e_autofattura(a.tipo_documento)
              and ((length(public.fatt_norm_num(g.numero)) >= 6 and public.fatt_xml_collegata(a.fattura_allegata) <> ''
                    and (left(public.fatt_norm_num(g.numero), length(public.fatt_xml_collegata(a.fattura_allegata))) = public.fatt_xml_collegata(a.fattura_allegata)
                      or left(public.fatt_xml_collegata(a.fattura_allegata), length(public.fatt_norm_num(g.numero))) = public.fatt_norm_num(g.numero)))
                or (coalesce(g.fornitore, '') <> '' and lower(regexp_replace(coalesce(a.fornitore, ''), '[^a-zA-Z0-9]', '', 'g')) = lower(regexp_replace(g.fornitore, '[^a-zA-Z0-9]', '', 'g')))
                or (public.fatt_norm_piva(g.piva_fornitore) not in ('', '99999999999') and public.fatt_norm_piva(a.piva) = public.fatt_norm_piva(g.piva_fornitore)))) then
        if g.da_chiarire is null then
          update public.fatture_gmail set da_chiarire = 'non_intestata' where id = g.id;
          cambiati := cambiati + 1;
        end if;
      else
        update public.fatture_gmail set stato = 'scartata', gestita_il = now(),
               motivo = 'non intestata a Ceraldi Group Srl' || coalesce(' (intestata a ' || nullif(g.intestatario, '') || ')', '') || ' · ' || coalesce(motivo, '')
         where id = g.id;
        cambiati := cambiati + 1;
      end if;
    end if;
  end loop;
  return cambiati;
end $function$;
