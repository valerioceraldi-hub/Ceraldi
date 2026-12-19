-- 19/12/2026 — Un bonifico collegato a mano (13ª, 14ª, TFR, stipendio) restava da decidere:
-- la proposta automatica dello stesso bonifico non veniva chiusa e la domanda tornava.
-- Ora, quando i collegamenti attivi coprono tutto il bonifico, la proposta si chiude come
-- «annullato» (non «rifiutato»: se si torna indietro il motore la ripropone).
-- E quando un collegamento viene tolto (Annulla / Scollega) si toglie anche dal registro.
create or replace function public.ric_trg_pbs()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  if tg_op = 'DELETE' then
    perform ric_sync_pbs(old.id);
    return null;
  end if;
  perform ric_sync_pbs(new.id);
  if coalesce(current_setting('ric.sync', true), '') <> 'registro' and coalesce(new.confermato, false) then
    update ric_collegamenti c set stato = 'annullato', deciso_il = now(), deciso_da = auth.uid(),
           motivi = c.motivi || jsonb_build_array('bonifico già collegato a mano in Presenze')
     where c.movimento_id = new.movimento_banca_id and c.ambito = 'stipendi' and c.origine = 'auto' and c.stato = 'proposto'
       and (select coalesce(sum(x.importo), 0) from ric_collegamenti x
             where x.movimento_id = c.movimento_id and x.stato = 'attivo' and x.evento_tipo <> 'commissione')
           >= (select abs(m.importo) - 0.5 from movimenti_banca m where m.id = c.movimento_id);
  end if;
  return null;
end $function$;

drop trigger if exists ric_sync_pbs on public.presenze_bonifici_stipendio;
create trigger ric_sync_pbs after insert or update or delete on public.presenze_bonifici_stipendio
  for each row execute function ric_trg_pbs();
