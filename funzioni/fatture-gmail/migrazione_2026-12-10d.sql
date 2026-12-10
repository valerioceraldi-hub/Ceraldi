-- FATTURE DA GMAIL v10.63.0 (10/12/2026): un fornitore italiano non è mai «da registrare» (arriva dal SdI):
-- collegata al registro se c'è, altrimenti «in attesa dal SdI»; se è più vecchia dell'inizio del registro, in archivio.
create or replace function public.fatture_gmail_ricollega(p_solo_id bigint default null::bigint)
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp' as $function$
declare g record; fid bigint; n int; afid bigint; afdata date; aftd text; dop_id bigint; dop_data timestamptz; cambiati int := 0;
        piva_ceraldi constant text := '04523831214'; inizio date;
begin
  -- il registro comincia dalla prima fattura caricata: le italiane più vecchie non arriveranno mai dal SdI qui
  select min(data) into inizio from public.fatture where deleted_at is null;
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
      elsif coalesce(g.categoria, '') <> 'estera' and coalesce(g.intestata_ceraldi, true)
            and (g.categoria = 'italiana'   -- letta come italiana (P.IVA italiana, SdI, DPR 633/72, CONAI…)
                 or (public.fatt_norm_piva(g.piva_fornitore) ~ '^[0-9]{11}$' and public.fatt_norm_piva(g.piva_fornitore) <> piva_ceraldi)) then
        -- v10.63: fornitore italiano = arriva dal SdI, mai da registrare (anche senza numero o importo letti)
        if g.data_doc is not null and inizio is not null and g.data_doc < inizio then
          update public.fatture_gmail set stato = 'scartata', gestita_il = now(),
                 motivo = 'fattura italiana del ' || to_char(g.data_doc, 'DD/MM/YYYY') || ', prima dell''inizio del registro (' || to_char(inizio, 'DD/MM/YYYY') || ') · ' || coalesce(motivo, '')
           where id = g.id;
          g.stato := 'scartata';
          cambiati := cambiati + 1;
        elsif g.stato = 'da_leggere' then
          update public.fatture_gmail set stato = 'attesa_sdi',
                 motivo = coalesce(motivo, '') || ' · fornitore italiano: la fattura arriva dal SdI, non si importa a mano'
           where id = g.id;
          g.stato := 'attesa_sdi';
          cambiati := cambiati + 1;
        end if;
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
