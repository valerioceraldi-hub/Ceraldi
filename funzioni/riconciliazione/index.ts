// RICONCILIAZIONE — motore unico sul server (07/10/2026)
// Lo stesso motore (riconciliazione.mjs = src/riconciliazione_core.js) che gira nelle app.
// Azioni:
//   {azione:'analizza'}            → legge tutto, fa girare il motore, NON scrive: conti Dare/Avere,
//                                     decisioni con il perché, anomalie, altre voci, proposte salvate.
//   {azione:'applica'}             → scrive i collegamenti automatici e salva le proposte da confermare
//                                     (copia di sicurezza prima). Le proposte non vengono mai applicate da sole.
//   {azione:'annulla', ids:[...]}  → annulla collegamenti (restano nello storico come «annullato»).
// Accesso: pianificatore del database (x-sistema-secret) o amministratore di Presenze.
// Gli stipendi sono dati riservati: nessun altro ruolo li riceve.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { rcMotore, rcLeggi, rcEtMese } from './riconciliazione_srv.mjs';

const SB_URL = Deno.env.get('SUPABASE_URL')!;
const SB_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sistema-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const DAL = '2026-01-01';
const STORICO_DAL = '2025-06-01';
const db = createClient(SB_URL, SB_KEY, { auth: { persistSession: false } });

function risp(j: unknown, status = 200) {
  return new Response(JSON.stringify(j), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}
async function chi(req: Request): Promise<{ ok: boolean; uid: string | null; sistema: boolean }> {
  const sis = req.headers.get('x-sistema-secret');
  if (sis) {
    const { data } = await db.from('app_segreti').select('valore').eq('chiave', 'sistema_secret').maybeSingle();
    if (data && data.valore && data.valore === sis) return { ok: true, uid: null, sistema: true };
  }
  const auth = req.headers.get('Authorization') || '';
  const tok = auth.replace(/^Bearer\s+/i, '');
  if (!tok) return { ok: false, uid: null, sistema: false };
  const asUser = createClient(SB_URL, ANON, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: { user } } = await asUser.auth.getUser(tok);
  if (!user) return { ok: false, uid: null, sistema: false };
  const { data: ok } = await asUser.rpc('presenze_is_admin');
  return { ok: ok === true, uid: user.id, sistema: false };
}
async function tutte(tab: string, sel: string, filtro: (q: any) => any = (q) => q): Promise<any[]> {
  const out: any[] = [];
  for (let da = 0; ; da += 1000) {
    const { data, error } = await filtro(db.from(tab).select(sel)).range(da, da + 999);
    if (error) throw new Error(tab + ': ' + error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

async function carica() {
  const [prof, contr, ced, reg, mov, ecc, liq, acc] = await Promise.all([
    tutte('presenze_profili', 'id,nome,cognome,ruolo,iban,codice_fiscale,attivo,eliminato,data_fine_rapporto'),
    tutte('ric_controparti', 'id,tipo,nome,cognome,alias,iban,codice_fiscale,note'),
    tutte('presenze_documenti', 'id,dipendente_id,anno,mese,netto_busta,inviato_dip,nome_file,creato_il,tipo_cedolino', (q) => q.eq('categoria', 'busta_paga')),
    tutte('ric_collegamenti', 'id,ambito,movimento_id,evento_tipo,evento_ref,persona_id,controparte_id,anno,mese,importo,affidabilita,livello,motivi,origine,stato,sostituisce_id,legacy_ref,creato_il,deciso_il',
      (q) => q.in('stato', ['attivo', 'proposto', 'rifiutato'])),
    tutte('movimenti_banca', 'id,data,importo,banca,descrizione,ignorata', (q) => q.gte('data', STORICO_DAL)),
    tutte('presenze_riconciliazione_eccezioni', 'dipendente_id,tipo,movimento_banca_id,mese,anno'),
    tutte('presenze_liquidazioni', 'dipendente_id,anno,mese,importo_netto,bonifico,contanti,acconti,causale'),
    tutte('presenze_acconti', 'dipendente_id,importo,data,modalita,causale,mese_riferimento,anno_riferimento,documento_id'),
  ]);
  // cedolino doppio nello stesso mese e dello STESSO tipo: vale il più recente (tipi diversi si sommano)
  const ultimo: Record<string, any> = {};
  ced.filter((c) => c.netto_busta != null).forEach((c) => {
    const k = c.dipendente_id + '|' + c.anno + '|' + c.mese + '|' + (c.tipo_cedolino || 'stipendio');
    if (!ultimo[k] || String(c.creato_il) > String(ultimo[k].creato_il)) ultimo[k] = c;
  });
  const ruolo: Record<string, string> = {};
  prof.forEach((p) => (ruolo[p.id] = p.ruolo));
  const persone = prof.filter((p) => !p.eliminato).map((p) => ({
    id: p.id, kind: 'profilo', tipo: p.ruolo === 'admin' ? 'admin' : 'dipendente', nome: p.nome, cognome: p.cognome,
    alias: [], iban: p.iban ? [p.iban] : [], cf: p.codice_fiscale, attivo: p.attivo, fine: p.data_fine_rapporto,
  })).concat(contr.map((c) => ({
    id: c.id, kind: 'controparte', tipo: c.tipo, nome: c.nome, cognome: c.cognome, alias: c.alias || [], iban: c.iban || [],
    cf: c.codice_fiscale, attivo: false, fine: null,
  })) as any);
  const dovuti = Object.values(ultimo).map((c: any) => ({
    id: c.id, persona: c.dipendente_id, anno: c.anno, mese: c.mese, importo: +c.netto_busta,
    tipo: ruolo[c.dipendente_id] === 'admin' ? 'compenso_admin' : 'cedolino', inviato: c.inviato_dip, busta: c.tipo_cedolino || 'stipendio',
  })).sort((a, b) => +(b.busta === 'stipendio') - +(a.busta === 'stipendio')); // nel mese lo stipendio viene per primo
  const nonStip = new Set(ecc.filter((e) => e.tipo === 'non_stipendio' && e.movimento_banca_id).map((e) => e.movimento_banca_id));
  const movimenti = mov.filter((m) => !m.ignorata && !nonStip.has(m.id)).map((m) => ({ id: m.id, data: m.data, imp: +m.importo, banca: m.banca, desc: m.descrizione }));
  const registro = reg.map((r) => ({
    id: r.id, mov: r.movimento_id, ambito: r.ambito, tipo: r.evento_tipo, ref: r.evento_ref, persona: r.persona_id, controparte: r.controparte_id,
    anno: r.anno, mese: r.mese, imp: +r.importo, origine: r.origine, stato: r.stato, sostituisce: r.sostituisce_id,
    affidabilita: r.affidabilita, livello: r.livello, motivi: r.motivi, legacy: r.legacy_ref, creato: r.creato_il, deciso: r.deciso_il,
  }));
  const bancaFino: Record<string, string> = {};
  mov.forEach((m) => { if (!bancaFino[m.banca] || m.data > bancaFino[m.banca]) bancaFino[m.banca] = m.data; });
  return { persone, dovuti, movimenti, registro, liq, acc, bancaFino, nonStip: [...nonStip] };
}

function oggiRoma(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
}
function chiave(d: any): string {
  return [d.mov, d.tipo, d.persona || '', d.controparte || '', d.anno || '', d.mese || '', Number(d.importo).toFixed(2)].join('|');
}

async function analizza() {
  const D = await carica();
  const R = rcMotore({ dal: DAL, oggi: oggiRoma(), movimenti: D.movimenti, persone: D.persone, dovuti: D.dovuti, registro: D.registro });
  // solo i movimenti che servono alla schermata
  const servono = new Set<string>();
  R.decisioni.forEach((d: any) => servono.add(d.mov));
  D.registro.filter((r) => r.ambito === 'stipendi' || r.ambito === 'banca').forEach((r) => servono.add(r.mov));
  R.anomalie.forEach((a: any) => { if (a.mov) servono.add(a.mov); if (a.mov2) servono.add(a.mov2); });
  const movimenti: Record<string, any> = {};
  D.movimenti.forEach((m) => {
    if (!servono.has(m.id)) return;
    const lm = rcLeggi(m);
    movimenti[m.id] = { id: m.id, data: m.data, imp: m.imp, banca: m.banca, desc: m.desc, benef: lm.benef, causale: lm.causale, iban: lm.iban, rif: lm.rif };
  });
  // altre voci (fuori dal Dare): liquidazioni e acconti registrati in Presenze
  const altre = {
    liquidazioni: D.liq.filter((l) => l.anno >= +DAL.slice(0, 4)),
    acconti: D.acc.filter((a) => String(a.data) >= DAL),
  };
  return { D, R, movimenti, altre };
}

async function applica(uid: string | null, nota: string) {
  const { D, R } = await analizza();
  const { data: es, error: e1 } = await db.from('ric_esecuzioni')
    .insert({ tipo: 'motore', ambito: 'stipendi', modalita: 'applicata', avviata_da: uid, nota, parametri: { dal: DAL } })
    .select('id').single();
  if (e1) throw new Error(e1.message);
  // copia di sicurezza di quello che c'è prima
  const regPrima = D.registro.filter((r) => r.ambito === 'stipendi');
  const pbs = await tutte('presenze_bonifici_stipendio', '*');
  await db.from('ric_backup').insert([
    { esecuzione_id: es.id, tabella: 'ric_collegamenti', chiave: 'stipendi', riga: regPrima },
    { esecuzione_id: es.id, tabella: 'presenze_bonifici_stipendio', chiave: 'tutto', riga: pbs },
  ]);
  const salvate = D.registro.filter((r) => r.ambito === 'stipendi' && r.origine === 'auto' && (r.stato === 'proposto' || r.stato === 'rifiutato'));
  const perChiave: Record<string, any> = {};
  salvate.forEach((r) => (perChiave[chiave({ ...r, importo: r.imp })] = r));
  const daScrivere: any[] = [], tenute = new Set<number>();
  R.decisioni.forEach((d: any) => {
    if (d.azione === 'conferma') return;
    if (d.tipo === 'commissione') return;
    const k = chiave(d), gia = perChiave[k];
    if (gia) { tenute.add(gia.id); if (gia.stato === 'rifiutato' || d.livello !== 'auto') return; }
    if (d.rifiutata) return;
    daScrivere.push({
      ambito: 'stipendi', mov: d.mov, tipo: d.tipo, persona: d.persona || null, controparte: d.controparte || null,
      anno: d.anno ?? null, mese: d.mese ?? null, importo: d.importo, affidabilita: d.affidabilita, livello: d.livello, ref: d.ref || null,
      motivi: d.motivi, origine: 'auto', stato: d.livello === 'auto' && d.azione !== 'correzione' ? 'attivo' : 'proposto',
      sostituisce: d.sostituisce || null,
    });
  });
  // proposte di prima che il motore non fa più (o diventate automatiche): annullate, restano nello storico
  const superate = salvate.filter((r) => r.stato === 'proposto' && (!tenute.has(r.id) || daScrivere.some((x) => x.mov === r.mov && x.stato === 'attivo')));
  if (superate.length) {
    await db.from('ric_collegamenti').update({ stato: 'annullato', deciso_il: new Date().toISOString() }).in('id', superate.map((r) => r.id));
  }
  const { data: scr, error: e2 } = await db.rpc('ric_scrivi', { p_esecuzione: es.id, p_righe: daScrivere });
  if (e2) throw new Error(e2.message);
  await db.rpc('ric_aggancia_commissioni', { p_esecuzione: es.id });
  const conteggi = {
    automatici: daScrivere.filter((x) => x.stato === 'attivo').length,
    proposte: daScrivere.filter((x) => x.stato === 'proposto').length,
    proposte_superate: superate.length, ...(scr || {}),
  };
  await db.from('ric_esecuzioni').update({ conteggi }).eq('id', es.id);
  return { esecuzione: es.id, conteggi };
}

async function annulla(ids: number[]) {
  const { data: righe, error } = await db.from('ric_collegamenti').select('id,ambito,stato,legacy_ref').in('id', ids);
  if (error) throw new Error(error.message);
  const ok = (righe || []).filter((r: any) => r.ambito === 'stipendi' && (r.stato === 'attivo' || r.stato === 'proposto'));
  const pbs = ok.map((r: any) => r.legacy_ref && r.legacy_ref.pbs).filter(Boolean);
  if (pbs.length) {
    const { error: e } = await db.from('presenze_bonifici_stipendio').delete().in('id', pbs);
    if (e) throw new Error(e.message);
  }
  if (ok.length) await db.from('ric_collegamenti').update({ stato: 'annullato', deciso_il: new Date().toISOString() }).in('id', ok.map((r: any) => r.id));
  return { annullati: ok.length };
}

// Collegamento fatto a mano dall'app (stesso registro, origine «manuale»)
async function collega(uid: string | null, b: any) {
  const imp = Math.round(Number(b.importo) * 100) / 100, anno = Number(b.anno), mese = Number(b.mese);
  if (!b.mov || !b.persona || !(imp > 0) || !(mese >= 1 && mese <= 12) || !(anno >= 2020)) throw new Error('dati mancanti');
  const tipo = b.tipo === 'compenso_admin' ? 'compenso_admin' : 'cedolino';
  const { data: m } = await db.from('movimenti_banca').select('id,importo').eq('id', b.mov).maybeSingle();
  if (!m) throw new Error('movimento non trovato');
  const { data: gia } = await db.from('ric_collegamenti').select('importo').eq('movimento_id', b.mov).in('stato', ['attivo']);
  const usato = (gia || []).reduce((t: number, r: any) => t + Number(r.importo), 0);
  if (usato + imp > Math.abs(Number(m.importo)) + 0.5) throw new Error('il movimento è già collegato per ' + usato.toFixed(2) + ' €: non resta abbastanza');
  const { data: es } = await db.from('ric_esecuzioni').insert({ tipo: 'manuale', ambito: 'stipendi', modalita: 'applicata', avviata_da: uid, nota: 'collegamento a mano' }).select('id').single();
  const { data, error } = await db.rpc('ric_scrivi', { p_esecuzione: es && es.id, p_righe: [{ ambito: 'stipendi', mov: b.mov, tipo, persona: b.persona, anno, mese, importo: imp,
    livello: 'manuale', motivi: ['collegato a mano dall\'app'], origine: 'manuale', stato: 'attivo' }] });
  if (error) throw new Error(error.message);
  return data;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const a = await chi(req);
    if (!a.ok) return risp({ errore: 'Solo un amministratore può vedere la riconciliazione degli stipendi.' }, 403);
    const body = await req.json().catch(() => ({}));
    const azione = body.azione || 'analizza';
    if (azione === 'analizza') {
      const { D, R, movimenti, altre } = await analizza();
      const persone: Record<string, any> = {};
      D.persone.forEach((p: any) => (persone[p.id] = { nome: p.nome, cognome: p.cognome, tipo: p.tipo, kind: p.kind, attivo: p.attivo }));
      const salvate = D.registro.filter((r) => r.ambito === 'stipendi' && r.stato === 'proposto');
      return risp({
        dal: DAL, oggi: oggiRoma(), banca_fino_al: D.bancaFino, persone, conti: R.conti, decisioni: R.decisioni,
        anomalie: R.anomalie, conteggi: R.conteggi, proposte: salvate, movimenti, altre,
        registro: D.registro.filter((r) => r.ambito === 'stipendi' && r.stato === 'attivo'),
        cedolini: D.dovuti,
      });
    }
    if (azione === 'applica') return risp(await applica(a.uid, body.nota || (a.sistema ? 'motore automatico' : 'avviato dall\'app')));
    if (azione === 'annulla') return risp(await annulla((body.ids || []).map(Number).filter(Boolean)));
    if (azione === 'collega') return risp(await collega(a.uid, body));
    return risp({ errore: 'azione sconosciuta' }, 400);
  } catch (e) {
    return risp({ errore: String((e as Error).message || e) }, 500);
  }
});
