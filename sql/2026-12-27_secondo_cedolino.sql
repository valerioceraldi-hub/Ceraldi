-- Più cedolini nello stesso mese (Presenze v96, 27/12/2026, richiesto da Valerio).
-- Regola: una busta per dipendente + mese + tipo. Tipi: stipendio, fine_rapporto, altro.
-- Solo aggiunte: le buste e i collegamenti esistenti restano come sono, la v95 continua a funzionare.

-- 1. Il tipo della busta. Le buste già caricate diventano «stipendio».
alter table public.presenze_documenti
  add column if not exists tipo_cedolino text not null default 'stipendio';
alter table public.presenze_documenti drop constraint if exists presenze_documenti_tipo_cedolino_check;
alter table public.presenze_documenti add constraint presenze_documenti_tipo_cedolino_check
  check (tipo_cedolino in ('stipendio', 'fine_rapporto', 'altro'));
create unique index if not exists presenze_documenti_busta_unica
  on public.presenze_documenti (dipendente_id, anno, mese, tipo_cedolino)
  where categoria = 'busta_paga';

-- 2. Quale busta paga un bonifico, quando nel mese ce n'è più di una (facoltativo:
--    senza riferimento il bonifico vale per il mese, come sempre).
alter table public.presenze_bonifici_stipendio
  add column if not exists documento_id uuid references public.presenze_documenti(id) on delete set null;
create index if not exists presenze_bonifici_stipendio_documento
  on public.presenze_bonifici_stipendio (documento_id) where documento_id is not null;

-- 3. Il registro dei collegamenti riporta la busta indicata (evento_ref).
create or replace function public.ric_sync_pbs(p_id bigint)
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare r record; v_tipo text; v_ambito text; m record; v_stato text; v_motivo text;
begin
  if coalesce(current_setting('ric.sync', true), '') = 'registro' then return; end if;
  select * into r from presenze_bonifici_stipendio where id = p_id;
  if not found then
    update ric_collegamenti set stato = 'annullato', deciso_il = now(), deciso_da = auth.uid(),
           motivi = motivi || jsonb_build_array('collegamento tolto in Presenze')
     where legacy_ref->>'pbs' = p_id::text and stato <> 'annullato';
    return;
  end if;
  if coalesce(r.causale, 'stipendio') = 'stipendio' then
    v_ambito := 'stipendi';
    select case when p.ruolo = 'admin' then 'compenso_admin' else 'cedolino' end into v_tipo
      from presenze_profili p where p.id = r.dipendente_id;
    v_tipo := coalesce(v_tipo, 'cedolino');
    v_motivo := 'collegato a mano in Presenze';
  else
    v_ambito := 'banca';
    v_tipo := 'altra_voce';
    v_motivo := 'collegato in Presenze come ' || r.causale;
  end if;
  select * into m from movimenti_banca where id = r.movimento_banca_id;
  v_stato := case when coalesce(r.confermato, false) then 'attivo' else 'proposto' end;
  update ric_collegamenti set
      ambito = v_ambito,
      movimento_id = r.movimento_banca_id,
      movimento_fonte = ric_fonte_movimento(r.movimento_banca_id),
      movimento_chiave = coalesce(ric_chiave_movimento(m.id, m.banca, m.importo, m.descrizione), r.movimento_banca_id),
      movimento_data = coalesce(m.data, r.data_movimento),
      evento_tipo = v_tipo,
      -- stipendi: la busta indicata, se c'è; altre voci: il pagamento registrato
      evento_ref = case when v_ambito <> 'stipendi' then r.acconto_id::text else r.documento_id::text end,
      persona_id = r.dipendente_id, anno = r.anno_riferimento, mese = r.mese_riferimento,
      importo = abs(r.importo), stato = v_stato
   where legacy_ref->>'pbs' = r.id::text and stato <> 'annullato';
  if found then return; end if;
  insert into ric_collegamenti (ambito, movimento_id, movimento_fonte, movimento_chiave, movimento_data,
      evento_tipo, evento_ref, persona_id, anno, mese, importo, livello, motivi, origine, stato, legacy_ref, creato_il)
  values (v_ambito, r.movimento_banca_id, ric_fonte_movimento(r.movimento_banca_id),
      coalesce(ric_chiave_movimento(m.id, m.banca, m.importo, m.descrizione), r.movimento_banca_id),
      coalesce(m.data, r.data_movimento), v_tipo,
      case when v_ambito = 'stipendi' then r.documento_id::text else r.acconto_id::text end,
      r.dipendente_id, r.anno_riferimento, r.mese_riferimento, abs(r.importo), 'manuale',
      jsonb_build_array(v_motivo), 'legacy', v_stato,
      jsonb_build_object('pbs', r.id), coalesce(r.creato_il, now()));
end $function$;

-- 4. Bonifico diviso fra una voce (13ª, 14ª, TFR…) e lo stipendio: il movimento ha già la sua
--    unica riga in presenze_bonifici_stipendio, quindi la parte dello stipendio vive solo nel
--    registro. Prima si provava a inserire una seconda riga e l'operazione falliva.
create or replace function public.ric_pbs_quota(p_mov text, p_persona uuid, p_anno integer, p_mese integer, p_importo numeric)
 returns bigint
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare v bigint; e record; m record;
begin
  select * into e from presenze_bonifici_stipendio
   where movimento_banca_id = p_mov
   order by (coalesce(causale, 'stipendio') = 'stipendio') desc, id limit 1;
  if found then
    if coalesce(e.causale, 'stipendio') = 'stipendio'
       and e.dipendente_id = p_persona and e.mese_riferimento = p_mese and e.anno_riferimento = p_anno then
      -- la riga ora copre più della busta indicata: torna a valere per tutto il mese
      update presenze_bonifici_stipendio set importo = importo + p_importo, documento_id = null where id = e.id;
    end if;
    return null;
  end if;
  select * into m from movimenti_banca where id = p_mov;
  insert into presenze_bonifici_stipendio (dipendente_id, movimento_banca_id, mese_riferimento, anno_riferimento, importo, confermato,
      descrizione_movimento, data_movimento, fonte_copertura, causale)
  values (p_persona, p_mov, p_mese, p_anno, p_importo, true, m.descrizione, m.data, 'bonifico', 'stipendio')
  returning id into v;
  return v;
end $function$;

-- 5. Una correzione che sposta un bonifico su un altro mese o persona non può tenere la vecchia busta.
create or replace function public.ric_decidi(p_ids bigint[], p_scelta text)
 returns jsonb
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare c record; v_old record; v_pbs bigint; n int := 0;
begin
  if p_scelta not in ('conferma','rifiuta') then raise exception 'scelta non valida'; end if;
  perform set_config('ric.sync', 'registro', true);
  for c in select * from ric_collegamenti where id = any(p_ids) and stato = 'proposto' order by id for update loop
    if c.ambito = 'stipendi' and not presenze_is_admin() then raise exception 'non autorizzato'; end if;
    if c.ambito = 'banca' and not (presenze_is_admin() or ceraldi_puo('fatture', true)) then raise exception 'non autorizzato'; end if;
    if c.ambito = 'fatture' then raise exception 'le proposte sulle fatture si confermano dall''app Fatture'; end if;
    if p_scelta = 'rifiuta' then
      update ric_collegamenti set stato = 'rifiutato', deciso_il = now(), deciso_da = auth.uid() where id = c.id;
      n := n + 1; continue;
    end if;
    v_pbs := null;
    if c.sostituisce_id is not null then
      select * into v_old from ric_collegamenti where id = c.sostituisce_id;
      update ric_collegamenti set stato = 'sostituito', deciso_il = now(), deciso_da = auth.uid() where id = c.sostituisce_id;
      if v_old.legacy_ref ? 'pbs' then
        update presenze_bonifici_stipendio set dipendente_id = c.persona_id, mese_riferimento = c.mese, anno_riferimento = c.anno, importo = c.importo,
               documento_id = null
         where id = (v_old.legacy_ref->>'pbs')::bigint;
        v_pbs := (v_old.legacy_ref->>'pbs')::bigint;
      end if;
    end if;
    if v_pbs is null and c.ambito = 'stipendi' and c.evento_tipo in ('cedolino','compenso_admin') and c.persona_id is not null and c.mese is not null
       and exists (select 1 from presenze_profili p where p.id = c.persona_id) then
      v_pbs := ric_pbs_quota(c.movimento_id, c.persona_id, c.anno, c.mese, c.importo);
    end if;
    if v_pbs is not null and c.evento_ref is not null then
      update presenze_bonifici_stipendio b set documento_id = d.id
        from presenze_documenti d where b.id = v_pbs and d.id::text = c.evento_ref and d.categoria = 'busta_paga';
    end if;
    update ric_collegamenti set stato = 'attivo', origine = 'confermato', deciso_il = now(), deciso_da = auth.uid(),
           legacy_ref = case when v_pbs is not null then jsonb_build_object('pbs', v_pbs) else legacy_ref end
     where id = c.id;
    n := n + 1;
  end loop;
  return jsonb_build_object('decisi', n);
end $function$;

-- 6. Il motore scrive anche a quale busta si riferisce.
CREATE OR REPLACE FUNCTION public.ric_scrivi(p_esecuzione bigint, p_righe jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare r jsonb; v_id bigint; v_pbs bigint; m record; n_ins int := 0; n_pbs int := 0; v_stato text; v_amb text;
begin
  perform set_config('ric.sync', 'registro', true);
  for r in select * from jsonb_array_elements(coalesce(p_righe, '[]'::jsonb)) loop
    v_stato := coalesce(r->>'stato', 'attivo');
    v_amb := coalesce(r->>'ambito', 'stipendi');
    select * into m from movimenti_banca where id = r->>'mov';
    insert into ric_collegamenti (ambito, movimento_id, movimento_fonte, movimento_chiave, movimento_data, evento_tipo, evento_ref,
        persona_id, controparte_id, anno, mese, importo, affidabilita, livello, motivi, origine, stato, esecuzione_id, sostituisce_id)
    values (v_amb, r->>'mov', ric_fonte_movimento(r->>'mov'),
        coalesce(ric_chiave_movimento(m.id, m.banca, m.importo, m.descrizione), r->>'mov'), m.data,
        r->>'tipo', r->>'ref', nullif(r->>'persona','')::uuid, nullif(r->>'controparte','')::uuid,
        nullif(r->>'anno','')::int, nullif(r->>'mese','')::int, (r->>'importo')::numeric,
        nullif(r->>'affidabilita','')::smallint, r->>'livello', coalesce(r->'motivi', '[]'::jsonb),
        coalesce(r->>'origine', 'auto'), v_stato, p_esecuzione, nullif(r->>'sostituisce','')::bigint)
    returning id into v_id;
    n_ins := n_ins + 1;
    if v_stato = 'attivo' and v_amb = 'stipendi' and r->>'tipo' in ('cedolino','compenso_admin')
       and nullif(r->>'persona','') is not null and nullif(r->>'mese','') is not null
       and exists (select 1 from presenze_profili p where p.id = (r->>'persona')::uuid) then
      v_pbs := ric_pbs_quota(r->>'mov', (r->>'persona')::uuid, (r->>'anno')::int, (r->>'mese')::int, (r->>'importo')::numeric);
      if v_pbs is not null then
        update ric_collegamenti set legacy_ref = jsonb_build_object('pbs', v_pbs) where id = v_id;
        -- la busta indicata dal motore (più cedolini nel mese) si riporta anche sul bonifico collegato
        update presenze_bonifici_stipendio b set documento_id = d.id
          from presenze_documenti d where b.id = v_pbs and d.id::text = r->>'ref' and d.categoria = 'busta_paga';
        n_pbs := n_pbs + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('scritti', n_ins, 'stipendi_allineati', n_pbs);
end $function$;

-- 7. Il PDF di una bozza sostituita ora si conserva (per poter tornare indietro):
--    il dipendente non deve poterlo leggere, esattamente come una bozza non inviata.
create or replace function public.presenze_file_mio(p_nome text)
 returns boolean
 language sql
 stable security definer
 set search_path to 'public'
as $function$
  select auth.uid() is not null and (
    split_part(p_nome, '/', 1) = auth.uid()::text
    or (split_part(p_nome, '/', 1) in ('documenti', 'attestati') and split_part(p_nome, '/', 2) = auth.uid()::text))
  and not exists (select 1 from public.presenze_documenti d where d.url = p_nome and d.categoria = 'busta_paga' and d.inviato_dip is false)
  and not exists (select 1 from public.presenze_documenti d where d.dipendente_id = auth.uid() and d.categoria = 'busta_paga'
                    and d.versioni @> jsonb_build_array(jsonb_build_object('url', p_nome, 'bozza', true)));
$function$;
