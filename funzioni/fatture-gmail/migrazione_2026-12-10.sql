-- ═══════════════════════════════════════════════════════════════════════════
-- FATTURE ESTERE E AUTOFATTURE — v10.61.0 (10/12/2026)
-- Tutti i collegamenti si fanno su riferimenti verificabili (P.IVA, numero,
-- importi al centesimo), mai sui soli nomi.
-- ═══════════════════════════════════════════════════════════════════════════

-- 1. Estratto Nexi: importo nella valuta originale (es. 12,25 USD). Serve per
--    collegare in modo sicuro una fattura in dollari al suo addebito in euro.
alter table public.movimenti_carta
  add column if not exists importo_valuta numeric(14,2),
  add column if not exists valuta text;

-- 2. Fatture da Gmail: doppione (la stessa fattura arrivata due volte, es. un tuo
--    inoltro) e pagamento scritto nel documento (SumUp: «detratto dai tuoi versamenti»).
alter table public.fatture_gmail
  add column if not exists doppione_di bigint,
  add column if not exists pagamento_rilevato text,
  add column if not exists pagata_il date,          -- data di pagamento scritta nel documento («PAID May 1, 2026»)
  add column if not exists corretta_il timestamptz; -- dati corretti a mano: «Rileggi» non li tocca più

-- 3. Pagamento scritto nel documento (regola fissa sul testo del PDF)
create or replace function public.fatt_pagamento_rilevato(t text)
returns text language sql immutable as $$
  select case when coalesce(t, '') ~* '(detratt[oa] dai tuoi versamenti|deducted from your payouts|trattenut[oa] dai (tuoi )?(versamenti|pagamenti|accrediti))'
              then 'trattenuta_sumup' end
$$;

create or replace function public.fatture_gmail_prima_trg()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  if new.pagamento_rilevato is null then new.pagamento_rilevato := public.fatt_pagamento_rilevato(new.testo); end if;
  return new;
end $$;
drop trigger if exists trg_fatture_gmail_prima on public.fatture_gmail;
create trigger trg_fatture_gmail_prima before insert on public.fatture_gmail
  for each row execute function public.fatture_gmail_prima_trg();

-- 4. Ricollegamento al registro (riscritto)
create or replace function public.fatture_gmail_ricollega(p_solo_id bigint default null)
returns integer language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare g record; fid bigint; n int; afid bigint; afdata date; aftd text; dop_id bigint; dop_data timestamptz; cambiati int := 0;
        piva_ceraldi constant text := '04523831214';
begin
  for g in select * from public.fatture_gmail
            where (stato in ('da_leggere', 'attesa_sdi') or (categoria = 'estera' and autofattura_id is null and stato in ('importata', 'gia_in_registro')))
              and (p_solo_id is null or id = p_solo_id)
            order by coalesce(email_data, ricevuto_il), id loop

    -- a) DOPPIONE: la stessa fattura (stessa P.IVA, stesso importo e valuta, stessa data, stesso numero)
    --    già arrivata prima con un'altra e-mail. Si tiene la prima.
    if g.stato = 'da_leggere' and g.doppione_di is null and public.fatt_norm_piva(g.piva_fornitore) <> ''
       and g.importo is not null and g.data_doc is not null then
      dop_id := null;
      select h.id, h.email_data into dop_id, dop_data from public.fatture_gmail h
       where h.id <> g.id and h.doppione_di is null and h.stato not in ('scartata', 'ignorata')
         and public.fatt_norm_piva(h.piva_fornitore) = public.fatt_norm_piva(g.piva_fornitore)
         and h.importo = g.importo and coalesce(h.valuta, 'EUR') = coalesce(g.valuta, 'EUR') and h.data_doc = g.data_doc
         and public.fatt_norm_num(h.numero) = public.fatt_norm_num(g.numero)
         and (coalesce(h.email_data, h.ricevuto_il), h.id) < (coalesce(g.email_data, g.ricevuto_il), g.id)
       order by coalesce(h.email_data, h.ricevuto_il), h.id limit 1;
      if dop_id is not null then
        update public.fatture_gmail set stato = 'scartata', doppione_di = dop_id, gestita_il = now(),
               motivo = 'doppione: la stessa fattura è arrivata anche il ' || to_char(coalesce(dop_data, now()), 'DD/MM/YYYY') || ' · ' || coalesce(motivo, '')
         where id = g.id;
        cambiati := cambiati + 1;
        continue;
      end if;
    end if;

    fid := g.fattura_id;
    if fid is null and g.stato in ('da_leggere', 'attesa_sdi') then
      -- b) già nel registro: P.IVA + numero
      if public.fatt_norm_num(g.numero) <> '' and public.fatt_norm_piva(g.piva_fornitore) <> '' then
        select f.id into fid from public.fatture f
         where f.deleted_at is null and not public.fatt_e_autofattura(f.tipo_documento)
           and public.fatt_norm_piva(f.piva) = public.fatt_norm_piva(g.piva_fornitore)
           and (public.fatt_norm_num(f.numero) = public.fatt_norm_num(g.numero) or public.fatt_norm_num(f.fatt_num) = public.fatt_norm_num(g.numero))
         limit 1;
      end if;
      -- b2) già nel registro: stesso numero (almeno 6 caratteri) e data a ±3 giorni, una sola fattura
      --     (es. IKEA: il PDF riporta un'altra P.IVA del gruppo, ma numero e data sono gli stessi dell'XML)
      if fid is null and length(public.fatt_norm_num(g.numero)) >= 6 and g.data_doc is not null then
        select count(*), min(f.id) into n, fid from public.fatture f
         where f.deleted_at is null and not public.fatt_e_autofattura(f.tipo_documento)
           and (public.fatt_norm_num(f.numero) = public.fatt_norm_num(g.numero) or public.fatt_norm_num(f.fatt_num) = public.fatt_norm_num(g.numero))
           and abs(f.data - g.data_doc) <= 3;
        if n <> 1 then fid := null; end if;
      end if;
      -- c) già nel registro: P.IVA + importo al centesimo, entro 60 giorni, una sola fattura
      if fid is null and public.fatt_norm_piva(g.piva_fornitore) <> '' and coalesce(g.importo, 0) > 0 and coalesce(g.valuta, 'EUR') = 'EUR' then
        select count(*), min(f.id) into n, fid from public.fatture f
         where f.deleted_at is null and not public.fatt_e_autofattura(f.tipo_documento) and coalesce(f.tipo, 'fattura') = 'fattura'
           and public.fatt_norm_piva(f.piva) = public.fatt_norm_piva(g.piva_fornitore)
           and abs(abs(f.importo) - g.importo) < 0.005
           and (g.data_doc is null or abs(f.data - g.data_doc) <= 60);
        if n <> 1 then fid := null; end if;
      end if;
      -- d) già nel registro: stessa data + importo al centesimo, una sola fattura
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
        -- e) fornitore italiano, documento intestato alla società, con numero o importo: arriva dal SdI.
        --    (un documento NON intestato alla società, es. una bolletta personale, resta da decidere a te)
        update public.fatture_gmail set stato = 'attesa_sdi',
               motivo = coalesce(motivo, '') || ' · fornitore italiano: la fattura arriva dal SdI, non si importa a mano'
         where id = g.id;
        cambiati := cambiati + 1;
      end if;
    end if;

    -- f) AUTOFATTURA della fattura estera: dalla fattura collegata, dal numero nell'XML (IdDocumento),
    --    oppure stessa P.IVA del fornitore + imponibile = importo in euro (una sola autofattura libera)
    if g.categoria = 'estera' and g.autofattura_id is null then
      afid := null; aftd := null;
      select a.id, a.data, a.tipo_documento into afid, afdata, aftd from public.fatture a
       where a.deleted_at is null and public.fatt_e_autofattura(a.tipo_documento)
         and ((g.fattura_id is not null and a.fattura_collegata_id = g.fattura_id)
           or (public.fatt_norm_num(g.numero) <> '' and public.fatt_xml_collegata(a.fattura_allegata) <> ''
               and left(public.fatt_norm_num(g.numero), length(public.fatt_xml_collegata(a.fattura_allegata))) = public.fatt_xml_collegata(a.fattura_allegata)))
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

    -- g) fattura estera nel registro + autofattura: l'autofattura punta alla fattura estera (il costo lo porta lei)
    if g.fattura_id is not null and g.autofattura_id is not null then
      update public.fatture set fattura_collegata_id = g.fattura_id
       where id = g.autofattura_id and fattura_collegata_id is null and deleted_at is null;
    end if;
  end loop;
  return cambiati;
end $$;

-- 5. Quando dall'app colleghi la fattura estera al registro (fattura_id) o arriva l'autofattura,
--    il collegamento autofattura → fattura estera si fa subito, riga per riga.
create or replace function public.fatture_gmail_collega_af_trg()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if new.fattura_id is not null and new.autofattura_id is not null
     and (new.fattura_id is distinct from old.fattura_id or new.autofattura_id is distinct from old.autofattura_id) then
    update public.fatture set fattura_collegata_id = new.fattura_id
     where id = new.autofattura_id and fattura_collegata_id is null and deleted_at is null;
  end if;
  return null;
end $$;
drop trigger if exists trg_fatture_gmail_collega_af on public.fatture_gmail;
create trigger trg_fatture_gmail_collega_af after update of fattura_id, autofattura_id on public.fatture_gmail
  for each row execute function public.fatture_gmail_collega_af_trg();

-- 6. La campanella (solo app = 'fatture') la scrive la funzione fatture-gmail DOPO il ricollegamento,
--    così un doppione o una fattura già nel registro non fanno partire l'avviso.
drop trigger if exists trg_fatture_gmail_avviso on public.fatture_gmail;
drop function if exists public.fatture_gmail_avviso_trg();
