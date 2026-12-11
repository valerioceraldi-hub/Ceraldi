// ═════════════════════════════════════════════════════════════════
// CAMBI-BCE — Ceraldi (11/12/2026)
// Tiene al completo la tabella cambi_bce (cambi ufficiali BCE, 1 EUR = x valuta) per i documenti in valuta:
// serve il cambio del GIORNO DI PAGAMENTO (pagata_il), non solo quello della fattura (data_doc).
// Prima i cambi si caricavano solo alla data della fattura: per i pagamenti a date diverse mancavano (es. USD dal 01/08 al 23/08/2026).
// Per ogni valuta presente nelle fatture estere (fatture_gmail) legge dalla BCE UN solo intervallo
// (dal primo giorno − 10 all'ultimo) e salva i giorni che mancano. Non cancella e non cambia i cambi già salvati.
// Chi può chiamarla: il pianificatore (x-sistema-secret = app_segreti 'sistema_secret') oppure un account con
// permesso su Fatture (ceraldi_puo('fatture')). Corpo (POST JSON, tutto facoltativo): {valuta:'USD'} per una valuta sola.
// ═════════════════════════════════════════════════════════════════
import { createClient } from 'jsr:@supabase/supabase-js@2';

const URL_SB = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const db = createClient(URL_SB, SERVICE);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sistema-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function autorizzato(req: Request): Promise<'ok' | 'anonimo' | 'vietato'> {
  const { data } = await db.from('app_segreti').select('valore').eq('chiave', 'sistema_secret').maybeSingle();
  const sis = req.headers.get('x-sistema-secret');
  if (data && data.valore && sis && sis === data.valore) return 'ok';
  const auth = req.headers.get('Authorization') || '';
  const tok = auth.replace(/^Bearer\s+/i, '');
  if (!tok) return 'anonimo';
  const asUser = createClient(URL_SB, ANON, { global: { headers: { Authorization: auth } } });
  const { data: u } = await asUser.auth.getUser(tok);
  if (!u || !u.user) return 'anonimo';
  const { data: ok } = await asUser.rpc('ceraldi_puo', { p_app: 'fatture', p_scrittura: false });
  return ok === true ? 'ok' : 'vietato';
}

// stesso formato CSV della BCE usato da fatture-gmail (colonne TIME_PERIOD e OBS_VALUE)
function leggiCsvBce(csv: string): { data: string; tasso: number }[] {
  const righe = csv.split(/\r?\n/).filter((r) => r.trim());
  if (righe.length < 2) return [];
  const campi = (r: string) => { const o: string[] = []; let c = '', q = false; for (const ch of r) { if (ch === '"') q = !q; else if (ch === ',' && !q) { o.push(c); c = ''; } else c += ch; } o.push(c); return o; };
  const h = campi(righe[0]).map((x) => x.trim().toUpperCase());
  const iD = h.indexOf('TIME_PERIOD'), iV = h.indexOf('OBS_VALUE');
  if (iD < 0 || iV < 0) return [];
  const out: { data: string; tasso: number }[] = [];
  for (const r of righe.slice(1)) { const c = campi(r); const d = (c[iD] || '').trim(), v = Number((c[iV] || '').trim()); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && v > 0) out.push({ data: d, tasso: v }); }
  return out;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const a = await autorizzato(req);
    if (a === 'anonimo') return json({ errore: 'non autorizzato' }, 401);
    if (a === 'vietato') return json({ errore: 'serve il permesso su Fatture' }, 403);
    const body = await req.json().catch(() => ({}));
    const solo = /^[A-Za-z]{3}$/.test(String(body.valuta || '')) ? String(body.valuta).toUpperCase() : null;

    // intervallo di date per valuta: tutte le date che servono (giorno fattura e giorno di pagamento)
    let q = db.from('fatture_gmail').select('valuta,data_doc,pagata_il').eq('categoria', 'estera').neq('valuta', 'EUR').not('valuta', 'is', null);
    if (solo) q = q.eq('valuta', solo);
    const { data: righe, error } = await q.limit(1000);
    if (error) return json({ errore: error.message }, 500);
    const per: Record<string, { da: string; a: string }> = {};
    for (const r of righe || []) {
      const v = String(r.valuta || '').toUpperCase(); if (!/^[A-Z]{3}$/.test(v) || v === 'EUR') continue;
      for (const d of [r.data_doc, r.pagata_il]) {
        const x = String(d || '').slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(x)) continue;
        const p = per[v] || (per[v] = { da: x, a: x });
        if (x < p.da) p.da = x; if (x > p.a) p.a = x;
      }
    }
    const esito: Record<string, unknown> = {};
    let caricati = 0;
    for (const v of Object.keys(per)) {
      const da = new Date(new Date(per[v].da + 'T12:00:00Z').getTime() - 10 * 86400000).toISOString().slice(0, 10);
      try {
        const r = await fetch('https://data-api.ecb.europa.eu/service/data/EXR/D.' + v + '.EUR.SP00.A?startPeriod=' + da + '&endPeriod=' + per[v].a + '&format=csvdata', { headers: { Accept: 'text/csv' } });
        if (r.status === 404) { esito[v] = 'nessun cambio'; continue; }
        if (!r.ok) { esito[v] = 'BCE ' + r.status; continue; }
        const tutti = leggiCsvBce(await r.text());
        const { data: gia } = await db.from('cambi_bce').select('data').eq('valuta', v).gte('data', da).lte('data', per[v].a).limit(1000);
        const ha = new Set((gia || []).map((x: any) => String(x.data).slice(0, 10)));
        const nuovi = tutti.filter((x) => !ha.has(x.data)).map((x) => ({ valuta: v, data: x.data, tasso: x.tasso }));
        if (nuovi.length) { const { error: e } = await db.from('cambi_bce').upsert(nuovi, { onConflict: 'valuta,data' }); if (e) { esito[v] = e.message; continue; } }
        caricati += nuovi.length; esito[v] = { dal: da, al: per[v].a, bce: tutti.length, nuovi: nuovi.length };
      } catch (e) { esito[v] = String((e as Error).message || e); }
    }
    return json({ ok: true, caricati, valute: esito });
  } catch (e) {
    return json({ errore: String((e as Error).message || e) }, 500);
  }
});
