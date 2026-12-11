// ══════════════════════════════════════════════════════════════════════
// PAYPAL-SYNC — Ceraldi (11/12/2026)
// Scarica da PayPal le transazioni di un periodo e le mette nel database, da solo.
// Prima si sincronizzava a mano un mese per volta dal telefono: molti mesi restavano vuoti.
//
// Cosa fa, sempre nello stesso ordine:
//  1. legge da PayPal tutte le righe (tutte le pagine, finestre di massimo 31 giorni);
//  2. le salva intere in paypal_righe (pagamenti, conversioni di valuta, finanziamenti dalla banca, rimborsi);
//  3. salva i pagamenti in paypal_transazioni (stesse regole che usava l'app: codici T00xx, righe gemelle
//     senza beneficiario scartate);
//  4. paypal_deriva → valuta, euro, euro presi dalla banca (riga T0300);
//  5. paypal_collega_addebiti → addebito in banca/carta, solo quando è unico.
//  Il calcolo vero sta nel database (una funzione per calcolo): qui c'è solo il trasporto.
//
// Chi può chiamarla: il pianificatore (x-sistema-secret = app_segreti 'sistema_secret') oppure un account
// con permesso di modifica su Fatture (ceraldi_puo('fatture', true)). Le credenziali PayPal stanno solo in
// app_segreti (paypal_client_id, paypal_secret), come per la funzione «paypal».
// Corpo (POST JSON): {giorni: N} (default 20, massimo 1095) oppure {dal: 'AAAA-MM-GG', al: 'AAAA-MM-GG'}.
// ══════════════════════════════════════════════════════════════════════
import { createClient } from 'jsr:@supabase/supabase-js@2';

const URL_SB = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const PP = 'https://api-m.paypal.com';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sistema-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function autorizzato(req: Request, db: any): Promise<'ok' | 'anonimo' | 'vietato'> {
  const { data } = await db.from('app_segreti').select('valore').eq('chiave', 'sistema_secret').maybeSingle();
  const sis = req.headers.get('x-sistema-secret');
  if (data && data.valore && sis && sis === data.valore) return 'ok';
  const auth = req.headers.get('Authorization') || '';
  const tok = auth.replace(/^Bearer\s+/i, '');
  if (!tok) return 'anonimo';
  const asUser = createClient(URL_SB, ANON, { global: { headers: { Authorization: auth } } });
  const { data: u } = await asUser.auth.getUser(tok);
  if (!u || !u.user) return 'anonimo';
  const { data: ok } = await asUser.rpc('ceraldi_puo', { p_app: 'fatture', p_scrittura: true });
  return ok === true ? 'ok' : 'vietato';
}

async function token(db: any): Promise<string> {
  const { data } = await db.from('app_segreti').select('chiave,valore').in('chiave', ['paypal_client_id', 'paypal_secret']);
  const m: Record<string, string> = {};
  (data || []).forEach((r: any) => { m[r.chiave] = r.valore; });
  if (!m.paypal_client_id || !m.paypal_secret) throw new Error('Credenziali PayPal non configurate (Impostazioni → PayPal)');
  const r = await fetch(PP + '/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Authorization': 'Basic ' + btoa(m.paypal_client_id + ':' + m.paypal_secret), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error('PayPal ha rifiutato le credenziali (HTTP ' + r.status + '): controllale in Impostazioni → PayPal');
  return (await r.json()).access_token;
}

const giorno = (d: Date) => d.toISOString().slice(0, 10);
const piu = (s: string, n: number) => { const d = new Date(s + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return giorno(d); };

// tutte le pagine di una finestra (PayPal: massimo 31 giorni per richiesta)
async function scaricaFinestra(tok: string, dal: string, al: string): Promise<any[]> {
  let out: any[] = [], pagina = 1, totale = 1;
  do {
    const u = PP + '/v1/reporting/transactions?start_date=' + encodeURIComponent(dal + 'T00:00:00-0000') +
      '&end_date=' + encodeURIComponent(al + 'T23:59:59-0000') + '&fields=all&page_size=500&page=' + pagina;
    const r = await fetch(u, { headers: { 'Authorization': 'Bearer ' + tok } });
    const t = await r.text();
    if (!r.ok) throw new Error('PayPal ' + dal + '→' + al + ' HTTP ' + r.status + ': ' + t.slice(0, 200));
    const d = JSON.parse(t);
    out = out.concat(d.transaction_details || []);
    totale = +d.total_pages || 1;
    pagina++;
  } while (pagina <= totale && pagina <= 50);
  return out;
}

function riga(t: any) {
  const ti = (t && t.transaction_info) || {}, am = ti.transaction_amount || {};
  if (!ti.transaction_id) return null;
  const imp = am.value != null ? +am.value : null;
  return {
    chiave: [ti.transaction_id, ti.transaction_event_code || '', am.currency_code || '', imp == null ? '' : imp.toFixed(2)].join('|'),
    transazione_id: String(ti.transaction_id), riferimento_id: ti.paypal_reference_id || null, riferimento_tipo: ti.paypal_reference_id_type || null,
    codice_evento: ti.transaction_event_code || null, data: String(ti.transaction_initiation_date || '').slice(0, 10) || null,
    importo: imp, valuta: am.currency_code || null, stato: ti.transaction_status || null,
    strumento: ti.instrument_type || null, strumento_dettaglio: ti.instrument_sub_type || null, grezzo: t, updated_at: new Date().toISOString(),
  };
}

// i pagamenti: stesse regole di prima dell'app (sincronizzaPaypal, 02/09)
function pagamenti(det: any[]) {
  const grezze = det.map((t) => {
    const ti = t.transaction_info || {}, pi = t.payer_info || {}, am = ti.transaction_amount || {};
    const nome = pi.payer_name ? ([pi.payer_name.given_name, pi.payer_name.surname].filter(Boolean).join(' ') || pi.payer_name.alternate_full_name || null) : null;
    return { id: ti.transaction_id, data: String(ti.transaction_initiation_date || '').slice(0, 10), importo: am.value != null ? +am.value : 0,
      valuta: am.currency_code || null, nome, email: pi.email_address || null, nota: ti.transaction_subject || ti.transaction_note || null,
      codice: ti.transaction_event_code || null };
  }).filter((t) => t.id && t.data);
  const haCodice = grezze.some((t) => t.codice);
  const cand = haCodice ? grezze.filter((t) => !t.codice || t.codice.indexOf('T00') === 0) : grezze;
  const gruppi: Record<string, any[]> = {};
  cand.forEach((t) => { const k = t.data + '|' + Math.round(Math.abs(t.importo) * 100); (gruppi[k] = gruppi[k] || []).push(t); });
  let tenute: any[] = [];
  Object.values(gruppi).forEach((g) => {
    const con = g.filter((t) => t.nome || t.email), senza = g.filter((t) => !t.nome && !t.email);
    tenute = tenute.concat(con.length && senza.length ? con : g);
  });
  const visti: Record<string, any> = {};
  tenute.forEach((t) => { if (!visti[t.id] || (t.importo < 0 && visti[t.id].importo >= 0)) visti[t.id] = t; });
  return Object.values(visti).map((t: any) => ({
    id: String(t.id), data: t.data, importo: t.importo, valuta: t.valuta, controparte_nome: t.nome, controparte_email: t.email,
    nota: t.nota, codice_evento: t.codice, updated_at: new Date().toISOString(),
  }));
}

async function aPezzi(db: any, tab: string, righe: any[], conflitto: string) {
  for (let i = 0; i < righe.length; i += 500) {
    const { error } = await db.from(tab).upsert(righe.slice(i, i + 500), { onConflict: conflitto });
    if (error) throw new Error(tab + ': ' + error.message);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, errore: 'Solo POST' }, 405);
  const db = createClient(URL_SB, SERVICE);
  const acc = await autorizzato(req, db);
  if (acc !== 'ok') return json({ ok: false, errore: acc === 'anonimo' ? 'Accedi con il tuo account' : 'Questo account non ha il permesso di modifica su Fatture' }, acc === 'anonimo' ? 401 : 403);
  try {
    const body = await req.json().catch(() => ({}));
    const oggi = giorno(new Date());
    let dal = /^\d{4}-\d{2}-\d{2}$/.test(String(body.dal || '')) ? String(body.dal) : '';
    let al = /^\d{4}-\d{2}-\d{2}$/.test(String(body.al || '')) ? String(body.al) : oggi;
    if (!dal) { const g = Math.min(Math.max(parseInt(String(body.giorni), 10) || 20, 1), 1095); dal = piu(oggi, -(g - 1)); }
    if (al > oggi) al = oggi;
    if (dal > al) return json({ ok: false, errore: 'Il periodo è al contrario' }, 400);
    if (dal < piu(oggi, -1095)) return json({ ok: false, errore: 'PayPal conserva al massimo 3 anni' }, 400);

    const tok = await token(db);
    let det: any[] = [];
    for (let a = dal; a <= al; a = piu(a, 31)) {
      const b = piu(a, 30) < al ? piu(a, 30) : al;
      det = det.concat(await scaricaFinestra(tok, a, b));
    }
    const righe = det.map(riga).filter(Boolean) as any[];
    const unicheRighe = Object.values(Object.fromEntries(righe.map((r) => [r.chiave, r])));
    await aPezzi(db, 'paypal_righe', unicheRighe, 'chiave');
    const pag = pagamenti(det);
    await aPezzi(db, 'paypal_transazioni', pag, 'id');
    const ids = pag.map((p) => p.id);
    let collegati = 0;
    if (ids.length) {
      const d1 = await db.rpc('paypal_deriva', { p_ids: ids });
      if (d1.error) throw new Error('paypal_deriva: ' + d1.error.message);
      const d2 = await db.rpc('paypal_collega_addebiti', { p_ids: ids });
      if (d2.error) throw new Error('paypal_collega_addebiti: ' + d2.error.message);
      collegati = d2.data || 0;
    }
    console.log('paypal-sync', dal, '→', al, 'righe', unicheRighe.length, 'pagamenti', pag.length, 'collegati', collegati);
    return json({ ok: true, dal, al, righe: unicheRighe.length, pagamenti: pag.length, collegati });
  } catch (e) {
    console.error('paypal-sync errore:', e);
    return json({ ok: false, errore: String((e as Error).message || e).slice(0, 300) }, 200);
  }
});
