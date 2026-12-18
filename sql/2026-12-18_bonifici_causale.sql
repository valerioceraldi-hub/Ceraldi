-- ══════════════════════════════════════════════════════════════════════
-- 18/12/2026 — Presenze v88, riconciliazione fase 1: ogni bonifico
-- collegato a un dipendente dice COSA paga.
--
-- Prima: presenze_bonifici_stipendio sapeva solo persona, mese e importo, e
-- tutte le app sommavano ogni riga allo "stipendio del mese". Una 13ª (o 14ª,
-- TFR, ferie…) pagata con bonifico e collegata sarebbe diventata uno stipendio
-- pagato in più — in Presenze e nel motore di riconciliazione di Fatture.
--
-- Cosa cambia:
--  1) causale: 'stipendio' (anche gli acconti sullo stipendio del mese) oppure
--     acconto_13 / acconto_14 / acconto_tfr / ferie_non_godute / straordinari /
--     altro. Le 152 righe esistenti diventano 'stipendio': nessuna cifra cambia.
--  2) acconto_id: il pagamento registrato in Presenze che questo bonifico paga
--     (riferimento verificabile, non somiglianza di nomi).
--  3) unicità: uno stesso bonifico può pagare, per la stessa persona e lo
--     stesso mese, voci diverse (es. stipendio + 13ª) — una riga per voce.
--  4) ric_sync_pbs: solo gli stipendi vanno nell'ambito 'stipendi' del motore
--     (che li somma al mese). Le altre voci vanno nell'ambito 'banca' come
--     'altra_voce': il movimento risulta spiegato ma non tocca lo stipendio.
--     Cambiare causale a un collegamento esistente sposta anche la sua riga.
-- Non tocca: RLS (paghe_admin / paghe_dip invariate), registro (zz_registro),
-- vincoli di ric_collegamenti.
-- ══════════════════════════════════════════════════════════════════════

alter table public.presenze_bonifici_stipendio
  add column if not exists causale text not null default 'stipendio',
  add column if not exists acconto_id uuid references public.presenze_acconti(id) on delete set null;

alter table public.presenze_bonifici_stipendio drop constraint if exists presenze_bonifici_stipendio_causale_check;
alter table public.presenze_bonifici_stipendio add constraint presenze_bonifici_stipendio_causale_check
  check (causale in ('stipendio', 'acconto_13', 'acconto_14', 'acconto_tfr', 'ferie_non_godute', 'straordinari', 'altro'));

alter table public.presenze_bonifici_stipendio drop constraint if exists presenze_bonifici_stipendio_movimento_banca_id_dipendente_i_key;
alter table public.presenze_bonifici_stipendio drop constraint if exists presenze_bonifici_stipendio_mov_dip_mese_causale_key;
alter table public.presenze_bonifici_stipendio add constraint presenze_bonifici_stipendio_mov_dip_mese_causale_key
  unique (movimento_banca_id, dipendente_id, mese_riferimento, anno_riferimento, causale);

create index if not exists presenze_bonifici_stipendio_acconto on public.presenze_bonifici_stipendio (acconto_id) where acconto_id is not null;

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
    -- 18/12/2026: 13ª, 14ª, TFR, ferie… non sono lo stipendio del mese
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
      -- stipendio: il riferimento resta com'era, ma si svuota se la riga torna
      -- dalle "altre voci" (era il pagamento della 13ª, ora non vale più)
      evento_ref = case when v_ambito <> 'stipendi' then r.acconto_id::text
                        when ambito = 'banca' then null else evento_ref end,
      persona_id = r.dipendente_id, anno = r.anno_riferimento, mese = r.mese_riferimento,
      importo = abs(r.importo), stato = v_stato
   where legacy_ref->>'pbs' = r.id::text and stato <> 'annullato';
  if found then return; end if;
  insert into ric_collegamenti (ambito, movimento_id, movimento_fonte, movimento_chiave, movimento_data,
      evento_tipo, evento_ref, persona_id, anno, mese, importo, livello, motivi, origine, stato, legacy_ref, creato_il)
  values (v_ambito, r.movimento_banca_id, ric_fonte_movimento(r.movimento_banca_id),
      coalesce(ric_chiave_movimento(m.id, m.banca, m.importo, m.descrizione), r.movimento_banca_id),
      coalesce(m.data, r.data_movimento), v_tipo, case when v_ambito = 'stipendi' then null else r.acconto_id::text end,
      r.dipendente_id, r.anno_riferimento, r.mese_riferimento, abs(r.importo), 'manuale',
      jsonb_build_array(v_motivo), 'legacy', v_stato,
      jsonb_build_object('pbs', r.id), coalesce(r.creato_il, now()));
end $function$;
