// FATTURE-GMAIL — registro delle fatture arrivate per email che NON sono nel registro di Fatture.
// Riceve i PDF dallo script Gmail della società (stesso token delle bollette), li legge, e li mette in
// "da leggere": NIENTE finisce nel registro fatture senza la conferma di Valerio nell'app.
// Azioni:  ricevi (script Gmail, header x-utenze-token)  ·  pdf_url (app, utente loggato con permesso 'fatture').
// Regole deterministiche: nessuna AI. Il collegamento a una fattura già presente si fa solo su riferimenti
// verificabili (P.IVA + numero, oppure data + importo al centesimo con una sola fattura): lo fa il database
// con fatture_gmail_ricollega(), all'arrivo e ogni volta che entra una fattura nel registro.
// v3 (09/12/2026): i documenti che di sicuro non sono fatture (ricevute PEC, UNILAV, F24, attestazioni di
// pagamento, estratti conto, contestazioni) vanno tra le scartate CON il motivo (prima sparivano senza traccia
// oppure finivano tra quelle da leggere); i documenti che ti inoltri da solo non prendono «Ceraldi» come fornitore.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { extractText, getDocumentProxy } from 'npm:unpdf@0.12.1';

const BUCKET = 'bollette';
const PIVA_CERALDI = Deno.env.get('PIVA_CERALDI') || '04523831214';
const URL_SB = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const db = createClient(URL_SB, SERVICE);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-utenze-token',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

/* ───────────── lettura del testo e dei campi (funzioni pure) ───────────── */

const VAT_UE = /\b(ATU\d{8}|BE0?\d{9}|BG\d{9,10}|CY\d{8}[A-Z]|CZ\d{8,10}|DE\d{9}|DK\d{8}|EE\d{9}|EL\d{9}|ES[A-Z0-9]\d{7}[A-Z0-9]|FI\d{8}|FR[A-Z0-9]{2}\d{9}|HR\d{11}|HU\d{8}|IE\d[A-Z0-9+*]\d{5}[A-Z]{1,2}|LT(?:\d{12}|\d{9})|LU\d{8}|LV\d{11}|MT\d{8}|NL\d{9}B\d{2}|PL\d{10}|PT\d{9}|RO\d{2,10}|SE\d{12}|SI\d{8}|SK\d{10})\b/g;
const NON_FATTURA = /estratto[\s_\-]+conto|statement[\s_\-]+of[\s_\-]+account|conferma[\s_\-]+d'?[\s_\-]*ordine|order[\s_\-]+confirmation|preventivo|quotation|pro-?forma/i;
// documenti che non sono MAI fatture, anche se contengono un numero o la parola «ricevuta»
const MAI_FATTURA: [RegExp, string][] = [
  // NB: «POSTA CERTIFICATA:» da solo non basta (le fatture Kimbo arrivano via PEC): conta la ricevuta di accettazione/consegna
  [/ricevuta\s+di\s+(?:accettazione|avvenuta\s+consegna|consegna|mancata\s+consegna)|\b(?:ACCETTAZIONE|CONSEGNA)_/, 'ricevuta della PEC'],
  [/\bunilav\b|comunicazione\s+obbligatoria|modello\s+unificato\s+lav/i, 'comunicazione di lavoro (UNILAV)'],
  [/\bF24\b|delega\s+(?:di\s+)?pagamento|modello\s+di\s+pagamento\s+unificato/i, 'F24 / delega di pagamento'],
  [/attestazione\s+(?:di\s+)?pagamento|ricevuta\s+di\s+pagamento\s+IUV|pagopa/i, 'ricevuta di pagamento (pagoPA)'],
  [/estratto[\s_\-]+conto|transaction[\s_\-]+statement|resoconto\s+transazioni/i, 'estratto conto / resoconto'],
  [/contestazione|verbale\s+(?:n\.|di\s+accertamento)|costituzione\s+in\s+mora/i, 'contestazione / verbale'],
  [/distinta\s+(?:di\s+)?bonifico|ordine\s+di\s+bonifico|bonifico\s+(?:eseguito|disposto)|richiesta\s*dettaglio\s*movimento/i, 'distinta di bonifico'],
];
const KW_FATTURA = /\b(fattura|fatture|invoice|tax\s+invoice|receipt|ricevuta|factura|facture|rechnung|nota\s+di\s+credito|credit\s+note)\b/i;
const MESI: Record<string, number> = {
  gen: 1, jan: 1, feb: 2, mar: 3, apr: 4, mag: 5, may: 5, giu: 6, jun: 6, lug: 7, jul: 7,
  ago: 8, aug: 8, set: 9, sep: 9, ott: 10, oct: 10, nov: 11, dic: 12, dec: 12,
};

function parseNumero(s: string): number | null {
  let t = (s || '').replace(/[\s']/g, '');
  if (!/\d/.test(t)) return null;
  const c = t.lastIndexOf(','), p = t.lastIndexOf('.');
  if (c > -1 && p > -1) t = c > p ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  else if (c > -1) t = /,\d{1,2}$/.test(t) ? t.replace(',', '.') : t.replace(/,/g, '');
  else if (p > -1) t = /\.\d{1,2}$/.test(t) ? t : t.replace(/\./g, '');
  const n = Number(t);
  return isFinite(n) ? Math.round(n * 100) / 100 : null;
}

function isoData(g: number, m: number, a: number): string | null {
  if (a < 100) a += 2000;
  if (m < 1 || m > 12 || g < 1 || g > 31 || a < 2000 || a > 2100) return null;
  return a + '-' + String(m).padStart(2, '0') + '-' + String(g).padStart(2, '0');
}

function primaData(s: string): string | null {
  let m = s.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (m) return isoData(+m[3], +m[2], +m[1]);
  m = s.match(/\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\b/);
  if (m) { let g = +m[1], mm = +m[2]; if (mm > 12 && g <= 12) [g, mm] = [mm, g]; return isoData(g, mm, +m[3]); }
  m = s.match(/\b(\d{1,2})\s+([A-Za-zàù]{3,9})\.?,?\s+(20\d{2})\b/);
  if (m && MESI[m[2].slice(0, 3).toLowerCase()]) return isoData(+m[1], MESI[m[2].slice(0, 3).toLowerCase()], +m[3]);
  m = s.match(/\b([A-Za-zàù]{3,9})\.?\s+(\d{1,2}),?\s+(20\d{2})\b/);
  if (m && MESI[m[1].slice(0, 3).toLowerCase()]) return isoData(+m[2], MESI[m[1].slice(0, 3).toLowerCase()], +m[3]);
  return null;
}

function trovaData(testo: string): string | null {
  const lab = testo.match(/(?:invoice\s+date|date\s+of\s+issue|date\s+issued|data\s+(?:fattura|documento|emissione|di\s+emissione)|data|date|issued|emessa)\s*[:\-]?\s*([^\n]{0,30})/i);
  return (lab && primaData(lab[1])) || primaData(testo);
}

function trovaImporto(testo: string): number | null {
  const re = /(?:importo\s+(?:fattura|totale|da\s+pagare|dovuto)|totale(?:\s+(?:fattura|documento|da\s+pagare|complessivo|iva\s+inclusa))?|total(?:\s+(?:due|amount|eur|usd|incl[^\d\n]{0,12}))?|amount\s+(?:due|paid)|grand\s+total|balance\s+due|gesamtbetrag|rechnungsbetrag)\s*[:\-]?\s*(?:€|EUR|\$|USD|£|GBP|CHF)?\s*([0-9][0-9.,']{0,14}[0-9])/gi;
  let best: number | null = null, m: RegExpExecArray | null;
  while ((m = re.exec(testo))) { const n = parseNumero(m[1]); if (n !== null && n < 10_000_000 && (best === null || n > best)) best = n; }
  return best;
}

function trovaNumero(testo: string): string | null {
  const T = '([A-Z0-9][A-Z0-9\\-\\/_.]{2,29})';
  const pats = [
    new RegExp('(?:numero|nr\\.?|n\\.|n\\u00b0|number|no\\.?)\\s*(?:del(?:la)?\\s+)?(?:documento|fattura|invoice|document|receipt|ricevuta)\\s*[:#]?\\s*' + T, 'i'),
    new RegExp('(?:document|invoice|receipt)\\s*(?:number|no\\.?|nr\\.?|#)\\s*[:#]?\\s*' + T, 'i'),
    new RegExp('(?:rechnungs(?:nummer|nr\\.?)|rechnung\\s*nr\\.?)\\s*[:#]?\\s*' + T, 'i'),
    new RegExp('(?:invoice|receipt|fattura|ricevuta|factura|facture|rechnung)\\s*(?:n(?:umber|um|o|r|\\u00b0|\\u00ba)?\\.?|numero|#)\\s*[:#]?\\s*' + T, 'i'),
    new RegExp('(?:invoice|receipt|fattura|ricevuta)\\s*[:#]\\s*' + T, 'i'),
    new RegExp('(?:invoice|receipt|fattura|ricevuta|rechnung)\\s+' + '([A-Z]{1,5}[-/]?\\d[A-Z0-9\\-\\/_.]{3,28})', 'i'),
  ];
  for (const p of pats) {
    const m = testo.match(p);
    if (m) { const c = m[1].replace(/[.\-\/_]+$/, ''); if (/\d/.test(c) && !/^\d{1,2}[\/.]\d{1,2}[\/.]\d{2,4}$/.test(c)) return c; }
  }
  return null;
}

function trovaValuta(testo: string): string | null {
  const conta = (r: RegExp) => (testo.match(r) || []).length;
  const v: [string, number][] = [['EUR', conta(/€|\bEUR\b/g)], ['USD', conta(/\$|\bUSD\b/g)], ['GBP', conta(/£|\bGBP\b/g)], ['CHF', conta(/\bCHF\b/g)]];
  v.sort((a, b) => b[1] - a[1]);
  return v[0][1] > 0 ? v[0][0] : null;
}

function identificativiIva(testo: string) {
  const compatto = testo.replace(/\b([A-Z]{2})[\s.]*(?=\d)/g, '$1').replace(/(\d)[\s.]+(B\d{2})\b/g, '$1$2');
  const esteri = [...new Set((compatto.match(VAT_UE) || []).filter(x => !/^IT/.test(x)))];
  const it: string[] = [];
  const re = /(?:p\.?\s*iva|partita\s+iva|vat(?:\s*(?:no|number|id|reg(?:istration)?))?|c\.?f\.?)[^0-9A-Z]{0,15}(?:IT)?\s*(\d{11})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(testo))) if (m[1] !== PIVA_CERALDI && !it.includes(m[1])) it.push(m[1]);
  return { esteri, it };
}

function dominioDi(mittente: string): string {
  const m = String(mittente || '').match(/<([^>]+)>/);
  const a = (m ? m[1] : String(mittente || '')).trim().toLowerCase();
  const at = a.lastIndexOf('@');
  return at > -1 ? a.slice(at + 1).replace(/[>\s]/g, '') : '';
}

// La mail l'hai mandata tu (inoltro alla casella della società): il mittente non è il fornitore.
function inoltroTuo(mittente: string): boolean {
  return /ceraldigroupsrl@gmail\.com|valerio\.ceraldi@gmail\.com/i.test(String(mittente || '')) || /^\s*"?ceraldi"?\s*</i.test(String(mittente || ''));
}

function nomeFornitore(mittente: string, dominio: string): string | null {
  if (inoltroTuo(mittente)) return null;
  let n = String(mittente || '').replace(/<[^>]*>/g, '').replace(/"/g, '').trim();
  n = n.replace(/^per conto di:\s*/i, '').trim();
  if (!n || n.includes('@')) n = dominio;
  return n.slice(0, 120);
}

async function sha(bytes: Uint8Array): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function testoPdf(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  return (text as string[]).join('\n');
}

/* ───────────── azioni ───────────── */

async function ricevi(body: any) {
  const em = body.email || {};
  const nome = String(body.nome_file || 'allegato.pdf').slice(0, 200);
  if (!body.pdf_base64) return json({ errore: 'manca il PDF' }, 400);
  const bytes = Uint8Array.from(atob(body.pdf_base64), c => c.charCodeAt(0));
  if (bytes.length > 15 * 1024 * 1024) return json({ errore: 'PDF troppo grande' }, 400);

  const hash = await sha(bytes);
  const dominio = dominioDi(em.mittente);

  const { data: dup } = await db.from('fatture_gmail').select('id').eq('pdf_hash', hash).limit(1).maybeSingle();
  if (dup) return json({ ok: true, esito: 'già ricevuta', id: dup.id }); // stesso PDF anche da un'altra mail (es. un tuo inoltro)

  if (dominio) {
    const { data: ign } = await db.from('fatture_gmail_mittenti').select('dominio').eq('dominio', dominio).maybeSingle();
    if (ign) return json({ ok: true, esito: 'ignorata' });
  }

  let testo = '';
  try { testo = await testoPdf(bytes); } catch (_) { testo = ''; }
  const leggibile = testo.replace(/\s+/g, '').length >= 80;
  const intestazione = nome + ' ' + String(em.oggetto || '');
  const contesto = (testo.slice(0, 4000) + ' ' + intestazione);
  if (!KW_FATTURA.test(contesto)) return json({ ok: true, esito: 'scartata' }); // non sembra una fattura/ricevuta

  const numero0 = trovaNumero(testo) || trovaNumero(intestazione);
  let scarto: string | null = null;
  for (const [re, perche] of MAI_FATTURA) if (re.test(intestazione + '\n' + testo.slice(0, 1500))) { scarto = perche; break; }
  if (!scarto && NON_FATTURA.test(intestazione + ' ' + testo.slice(0, 600)) && !numero0) scarto = 'non è una fattura (ordine, preventivo o estratto)';

  const intestata = testo.includes(PIVA_CERALDI) || /ceraldi\s+group/i.test(testo);
  const ids = identificativiIva(testo);
  const valuta = trovaValuta(testo);
  const estera = ids.esteri.length > 0 || (valuta !== null && valuta !== 'EUR');
  const categoria = estera ? 'estera' : (intestata ? 'ceraldi' : 'altro');

  const numero = numero0;
  const dataDoc = trovaData(testo);
  const importo = trovaImporto(testo);
  const pivaForn = ids.esteri[0] || ids.it[0] || null;
  const fornitore = nomeFornitore(em.mittente, dominio);

  const motivi: string[] = [];
  if (scarto) motivi.push('scartata: ' + scarto);
  if (estera) motivi.push(ids.esteri.length ? 'identificativo IVA estero ' + ids.esteri[0] : 'valuta ' + valuta);
  if (intestata) motivi.push('intestata a Ceraldi Group');
  if (inoltroTuo(em.mittente)) motivi.push('inoltrata da te: il fornitore va letto dal PDF');
  if (!leggibile) motivi.push('PDF poco leggibile: controlla a mano');
  if (/cessione\s+intracomunitaria|intra-?community\s+supply|innergemeinschaftliche\s+lieferung|reverse\s+charge|autoliquidazione/i.test(testo)) motivi.push('il documento indica operazione intracomunitaria / reverse charge');
  if (!motivi.length) motivi.push('sembra una fattura/ricevuta');

  const attesa = 'fatture_gmail/' + hash + '.pdf';
  const up = await db.storage.from(BUCKET).upload(attesa, bytes, { contentType: 'application/pdf', upsert: true });
  if (up.error) return json({ errore: 'archivio PDF: ' + up.error.message }, 500);

  const emailData = em.data ? new Date(em.data).toISOString() : null;
  const dataRicezione = emailData ? emailData.slice(0, 10) : null;
  const riga = {
    email_id: em.id || null, pdf_hash: hash, nome_file: nome,
    mittente: String(em.mittente || '').slice(0, 200), dominio, oggetto: String(em.oggetto || '').slice(0, 300),
    email_data: emailData, pdf_path: attesa,
    stato: scarto ? 'scartata' : 'da_leggere', gestita_il: scarto ? new Date().toISOString() : null,
    categoria, motivo: motivi.join(' · '), intestata_ceraldi: intestata,
    fornitore, piva_fornitore: pivaForn, numero, data_doc: dataDoc, importo, valuta,
    testo: testo.slice(0, 20000), fattura_id: null,
    data_ricezione: dataRicezione,
  };
  const ins = await db.from('fatture_gmail').insert(riga).select('id').single();
  if (ins.error) {
    if ((ins.error as any).code === '23505') return json({ ok: true, esito: 'già ricevuta' });
    return json({ errore: ins.error.message }, 500);
  }
  // collegamento al registro (fattura già presente, italiana in attesa dal SdI, autofattura già arrivata)
  if (!scarto) { try { await db.rpc('fatture_gmail_ricollega', { p_solo_id: ins.data.id }); } catch (_) { /* si ricollega al prossimo giro */ } }
  const { data: dopo } = await db.from('fatture_gmail').select('stato').eq('id', ins.data.id).maybeSingle();
  return json({ ok: true, esito: (dopo && dopo.stato) || riga.stato, id: ins.data.id, categoria });
}

async function pdfUrl(req: Request, body: any) {
  const auth = req.headers.get('authorization') || '';
  if (!auth) return json({ errore: 'non autorizzato' }, 401);
  const utente = createClient(URL_SB, ANON, { global: { headers: { Authorization: auth } } });
  const { data } = await utente.from('fatture_gmail').select('pdf_path').eq('id', Number(body.id)).maybeSingle(); // la RLS decide
  if (!data || !data.pdf_path) return json({ errore: 'non trovato o non consentito' }, 403);
  const s = await db.storage.from(BUCKET).createSignedUrl(data.pdf_path, 300);
  if (s.error) return json({ errore: s.error.message }, 500);
  return json({ ok: true, url: s.data.signedUrl });
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    const tok = req.headers.get('x-utenze-token');
    if (tok) {
      const { data } = await db.from('app_segreti').select('valore').eq('chiave', 'utenze_gmail_token').maybeSingle();
      if (!(data && data.valore && tok === data.valore)) return json({ errore: 'non autorizzato' }, 401);
      if (body.azione !== 'ricevi') return json({ errore: 'azione non consentita' }, 401);
      return await ricevi(body);
    }
    if (body.azione === 'pdf_url') return await pdfUrl(req, body);
    return json({ errore: 'azione sconosciuta' }, 400);
  } catch (e) {
    return json({ errore: String((e as Error).message || e) }, 500);
  }
});
