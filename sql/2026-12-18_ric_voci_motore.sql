-- 18/12/2026 — Riconciliazione stipendi: due difetti trovati verificando (Presenze v90)
--
-- 1) "Non è uno stipendio" dalla schermata Riconcilia stipendi (motore) andava sempre in
--    errore: l'eccezione riguarda il movimento della banca, non una persona, ma la colonna
--    dipendente_id era obbligatoria. Il motore e le app filtrano "non_stipendio" solo per
--    movimento_banca_id; "nessun_cedolino" continua a indicare sempre il dipendente.
alter table public.presenze_riconciliazione_eccezioni alter column dipendente_id drop not null;
alter table public.presenze_riconciliazione_eccezioni drop constraint if exists presenze_ric_ecc_nessun_cedolino_dip;
alter table public.presenze_riconciliazione_eccezioni add constraint presenze_ric_ecc_nessun_cedolino_dip
  check (tipo <> 'nessun_cedolino' or dipendente_id is not null);

-- 2) Quando il motore collega la quota stipendio di un bonifico, cercava "una riga qualsiasi"
--    dello stesso bonifico in presenze_bonifici_stipendio. Da v88 sullo stesso bonifico può
--    esserci anche una 13ª, 14ª, TFR… (causale diversa): la quota stipendio finiva sommata
--    alla riga della 13ª, oppure non veniva scritta. Ora guarda solo le righe "stipendio".
create or replace function public.ric_pbs_quota(p_mov text, p_persona uuid, p_anno integer, p_mese integer, p_importo numeric)
 returns bigint
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v bigint; e record; m record;
begin
  select * into e from presenze_bonifici_stipendio
   where movimento_banca_id = p_mov and coalesce(causale, 'stipendio') = 'stipendio'
   order by id limit 1;
  if found then
    if e.dipendente_id = p_persona and e.mese_riferimento = p_mese and e.anno_riferimento = p_anno then
      update presenze_bonifici_stipendio set importo = importo + p_importo where id = e.id;
    end if;
    return null; -- la quota resta solo nel registro nuovo (ric_collegamenti)
  end if;
  select * into m from movimenti_banca where id = p_mov;
  insert into presenze_bonifici_stipendio (dipendente_id, movimento_banca_id, mese_riferimento, anno_riferimento, importo, confermato,
      descrizione_movimento, data_movimento, fonte_copertura, causale)
  values (p_persona, p_mov, p_mese, p_anno, p_importo, true, m.descrizione, m.data, 'bonifico', 'stipendio')
  returning id into v;
  return v;
end $function$;
