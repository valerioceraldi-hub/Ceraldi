// FATTURE-GMAIL — registro delle fatture arrivate per email che NON sono nel registro di Fatture.
// Riceve i PDF dallo script Gmail della società (stesso token delle bollette), li legge, e li mette in
// "da leggere": NIENTE finisce nel registro fatture senza la conferma di Valerio nell'app.
// Azioni:  ricevi (script Gmail, header x-utenze-token)  ·  pdf_url (app, utente loggato con permesso 'fatture').
// Regole deterministiche: nessuna AI. Il collegamento a una fattura già presente si fa solo su riferimenti
// verificabili (P.IVA + numero, oppure data + importo al centesimo con una sola fattura): lo fa il database
// con fatture_gmail_ricollega(), all'arrivo e ogni volta che entra una fattura nel registro.
// v6 (10/12/2026): «è una fattura?» con regole fisse (classifica): serve un titolo da fattura, il numero, la data,
// il totale e un emittente diverso da Ceraldi Group. Fuori con il motivo: scontrini POS, bonifici, avvisi e solleciti,
// bolle, spedizioni, quietanze, pratiche, PDF delle app Ceraldi. Fornitore estero anche dall'indirizzo (USA, Irlanda…).
// Numero anche dal nome del file («FT 2051»). Totale: etichette e valori in colonna abbinati per posizione e
// «NETTO A PAGARE» con il valore sulla riga sotto (prima: subtotale prima dello sconto). Ogni documento ricorda la
// versione della lettura (lettura_versione): quando la lettura migliora, quelli non corretti a mano si rileggono
// da soli (azione rileggi con auto, chiamata dall'app e dal giro giornaliero dello script).
// v5 (10/12/2026): euro addebitati letti dalla ricevuta («416,60 € addebitati»), intestatario del documento
// («Indirizzo di fatturazione …»), cambi ufficiali BCE (tabella cambi_bce, caricati all'arrivo e con l'azione
// «cambi») per controllare l'autofattura e i pagamenti in valuta. Lo scarto dei documenti non intestati a
// Ceraldi Group Srl e il controllo dell'autofattura li fa il database (fatture_gmail_ricollega, fatture_gmail_af_calcola).
// v4.2 (10/12/2026): importo = totale e non subtotale (prima «Subtotale 500» batteva «Totale 475» dopo lo sconto),
// fornitore dal PDF per le mail che inoltri da solo (anche da ceraldicontabilita@), «Pagamento di … effettuato in data …».
// v4.1 (10/12/2026): il testo dei PDF viene ripulito dal carattere nullo e dalle coppie surrogate spaiate,
// che il database rifiuta («unsupported Unicode escape sequence»): prima certi PDF davano errore e non venivano salvati.
// v4 (10/12/2026): lettura più precisa (numero anche dal nome del file, data vera di MongoDB, totali in colonna,
// P.I.), pagamento scritto nel documento (SumUp lo trattiene, «PAID …»), niente autofattura se l'IVA è già
// addebitata con l'OSS, avviso nella campanella di Fatture, «giro» (lo script segnala che ha girato) e
// «rileggi» (riapplica la lettura ai documenti ancora da gestire, senza toccare quelli corretti a mano).
// v3 (09/12/2026): i documenti che di sicuro non sono fatture (ricevute PEC, UNILAV, F24, attestazioni di
// pagamento, estratti conto, contestazioni) vanno tra le scartate CON il motivo (prima sparivano senza traccia
// oppure finivano tra quelle da leggere); i documenti che ti inoltri da solo non prendono «Ceraldi» come fornitore.
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { extractText, getDocumentProxy } from 'npm:unpdf@0.12.1';

const BUCKET = 'bollette';
const LETTURA = 6;   // versione della lettura: quando cambia, i documenti non corretti a mano si rileggono da soli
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

// v6: caratteri invisibili che certi PDF mettono in mezzo alle parole (glifi dell'area privata Unicode, spazi a
// larghezza zero): SumUp scrive «MFNRDMC4\uE088202610» e il numero fattura veniva letto a metà («MFNRDMC4»)
function pulisciTesto(t: string): string {
  return String(t || '').replace(/[\uE000-\uF8FF\u200B-\u200D\u2060\uFEFF]/g, '');
}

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

// v4: la data del documento, nell'ordine: etichetta precisa nel testo, data nel nome del file vicino a
// «invoice/fattura», fine del periodo di fatturazione, poi la regola generale. (MongoDB: la prima data del
// testo era quella del nome dell'organizzazione, «Ceraldi Group Srl- 2025-11-03».)
function trovaDataTutto(testo: string, nome: string): string | null {
  const forte = testo.match(/(?:invoice\s+date|date\s+of\s+issue|data\s+(?:della\s+)?fattura|data\s+(?:di\s+)?emissione|data\s+documento)\s*[:\-]?\s*([^\n]{0,30})/i);
  if (forte && primaData(forte[1])) return primaData(forte[1]);
  const f = String(nome || '').match(/(?:invoice|fattura|rechnung|factura)[^0-9]{0,6}(20\d{2}-\d{2}-\d{2})/i);
  if (f) return primaData(f[1]);
  const per = testo.match(/billing\s+period\s+[^\n]*?-\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+20\d{2})/i);
  if (per && primaData(per[1])) return primaData(per[1]);
  return trovaData(testo.replace(/^organi[sz]ation:[^\n]*$/gim, ''));
}

function trovaImporto(testo: string): number | null {
  // v4: «Somma totale:» con i valori stampati in colonna più sotto (negozio SumUp): l'ultimo valore del blocco
  const blocco = testo.match(/somma\s+totale:[ \t]*\n((?:[ \t]*[0-9][0-9.,']*-?[ \t]*(?:EUR|€)?[ \t]*\n?)+)/i);
  if (blocco) { const v = blocco[1].trim().split(/\n/).map((x) => x.trim()).filter(Boolean); const n = parseNumero(v[v.length - 1].replace(/[^0-9.,']/g, '')); if (n !== null) return n; }
  // v4: riga del pagamento già fatto «PAID <data> $subtotale $iva $crediti $totale» (MongoDB): l'importo vero pagato
  const paid = testo.match(/^PAID\s+[A-Za-z]{3,9}\s+\d{1,2},\s+20\d{2}\s+((?:[$€£]?\s*[0-9][0-9.,]*\s*){2,6})$/im);
  if (paid) { const v = paid[1].trim().split(/\s+(?=[$€£]?\d)/); const n = parseNumero(v[v.length - 1].replace(/[^0-9.,']/g, '')); if (n !== null && n > 0) return n; }
  // v6: «NETTO A PAGARE» / «TOTALE DOCUMENTO» con il valore sulla riga sotto, ed etichette e valori in colonna
  const col = totaleDaColonne(testo); if (col !== null) return col;
  // l'importo deve stare sulla STESSA riga dell'etichetta (prima «Somma totale:\n1.135,00» prendeva il subtotale)
  const re = /\b(?:importo\s+(?:fattura|totale|da\s+pagare|dovuto)|totale(?:[ \t]+(?:fattura|documento|da[ \t]+pagare|complessivo|iva[ \t]+inclusa))?|total(?:[ \t]+(?:due|amount|eur|usd|incl[^\d\n]{0,12}))?|amount[ \t]+(?:due|paid)|grand[ \t]+total|balance[ \t]+due|gesamtbetrag|rechnungsbetrag)[ \t]*[:\-]?[ \t]*(?:€|EUR|\$|USD|£|GBP|CHF)?[ \t]*([0-9][0-9.,']{0,14}[0-9])/gi;
  let best: number | null = null, m: RegExpExecArray | null;
  while ((m = re.exec(testo))) { const n = parseNumero(m[1]); if (n !== null && n < 10_000_000 && (best === null || n > best)) best = n; }
  return best;
}

// v6: il totale da pagare quando etichette e valori stanno su righe diverse.
// Rango: netto a pagare > totale documento/fattura/da pagare, somma totale, importo totale, amount due > totale generico.
const ETICHETTA_TOT: [RegExp, number][] = [
  [/^netto\s+a\s+pagare$/i, 3],
  [/^(totale\s+(documento|fattura|da\s+pagare|a\s+pagare|dovuto|complessivo)|somma\s+totale|importo\s+(totale|dovuto|da\s+pagare)|amount\s+due|balance\s+due|grand\s+total|total\s+due|total\s+amount|gesamtbetrag|rechnungsbetrag)$/i, 2],
  [/^(totale|total)$/i, 1],
];
const RIGA_VALORE = /^-?\s*(?:€|EUR|\$|USD|£|GBP|CHF)?\s*-?([0-9]{1,3}(?:[.' ][0-9]{3})*(?:[.,][0-9]{2})|[0-9]+(?:[.,][0-9]{2}))\s*-?\s*(?:€|EUR|\$|USD|£|GBP|CHF)?$/;
const RIGA_ETICHETTA = /^[A-Za-zÀ-ÿ'.\s]{2,40}:?$/;
function totaleDaColonne(testo: string): number | null {
  const righe = testo.split(/\r?\n/).map((r) => r.trim()).filter((r) => r !== '');
  const rango = (et: string) => { const e = et.replace(/[:\s]+$/, '').replace(/\s+/g, ' '); for (const [re, n] of ETICHETTA_TOT) if (re.test(e)) return n; return 0; };
  const valore = (r: string) => { const m = r.match(RIGA_VALORE); if (!m) return null; const n = parseNumero(m[1]); return n !== null && !/-\s*(?:€|EUR|\$|USD)?$|^-/.test(r) ? n : null; };
  let best: { r: number; v: number } | null = null;
  const prendi = (r: number, v: number | null) => { if (r > 0 && v !== null && v >= 0 && (!best || r > best.r)) best = { r, v }; };
  for (let i = 0; i < righe.length; i++) {
    if (!RIGA_ETICHETTA.test(righe[i])) continue;
    // blocco di etichette seguito da altrettanti valori (SumUp: Subtotale/Sconto/Totale parziale/IVA/Somma totale)
    let j = i; while (j < righe.length && RIGA_ETICHETTA.test(righe[j]) && righe[j].length <= 40) j++;
    const et = righe.slice(i, j), val: (number | null)[] = [];
    let k = j; while (k < righe.length && RIGA_VALORE.test(righe[k])) { val.push(valore(righe[k]) ?? -1); k++; }
    if (et.length >= 1 && val.length >= et.length) et.forEach((e, q) => prendi(rango(e), val[q] === -1 ? null : val[q]));
    else if (val.length) prendi(rango(et[et.length - 1]), val[0] === -1 ? null : val[0]);   // «NETTO A PAGARE» e sotto il valore
    i = j - 1;
  }
  return best ? (best as { r: number; v: number }).v : null;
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
  // v4: «Fattura elettronica numero 2627815179», «Fattura 1000466343» da sola sulla riga,
  //     intestazione di tabella «Numero Fattura …» con il valore sulla riga sotto (Packlink)
  pats.splice(0, 0,
    new RegExp('fattura\\s+elettronica\\s+(?:numero|n\\.?)\\s*' + T, 'i'),
    new RegExp('^(?:fattura|invoice|rechnung|factura)[ \\t]+([A-Z0-9][A-Z0-9\\-\\/_.]{4,29})[ \\t]*$', 'im'),
    new RegExp('numero[ \\t]+fattura[^\\n]*\\n[ \\t]*([A-Z0-9][A-Z0-9\\-\\/_.]{4,29})', 'i'),
    // «nr. FPR 31/26 del 10/08/2026»: sezionale e numero separati da uno spazio
    new RegExp('\\b(?:nr|n|num)\\.?[ \\t]*([A-Z]{1,5}[ \\t]\\d{1,6}\\/\\d{2,4})[ \\t]+del\\b', 'i'),
    // v6: «FATTURA MANUTENZIONE 2051 13/11/2026» (tipo, numero e data sulla stessa riga)
    new RegExp('\\bfattura(?:[ \\t]+[A-Za-z\\u00C0-\\u00FF]{3,20})?[ \\t]+(\\d{1,10})[ \\t]+\\d{1,2}[\\/.\\-]\\d{1,2}[\\/.\\-]\\d{2,4}', 'i'));
  for (const p of pats) {
    const m = testo.match(p);
    if (m) { const c = m[1].replace(/[.\-\/_]+$/, ''); if (/\d/.test(c) && !/^\d{1,2}[\/.]\d{1,2}[\/.]\d{2,4}$/.test(c) && !/^20\d{2}$/.test(c)) return c; }
  }
  return null;
}

// v4: numero dal testo; se manca, dal nome del file, ma solo se lo stesso codice compare anche nel testo
function trovaNumeroTutto(testo: string, intestazione: string): string | null {
  const n = trovaNumero(testo); if (n) return n;
  // v6: nel nome del file «FT 2051 - …», «Fattura_123-A.pdf»: vale se lo stesso numero è anche nel testo
  const ft = String(intestazione || '').match(/\b(?:FT|FATT(?:URA)?|FAT|INV(?:OICE)?)[\s_.\-n°#]*([A-Z]{0,4}[\-\/]?\d[\dA-Z\/\-]{0,15})/i);
  if (ft) { const x = ft[1].replace(/[\-\/]+$/, ''); const sx = x.replace(/[\s\-\/]/g, ''); if (new RegExp('(^|[^0-9A-Z])' + x.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&') + '([^0-9A-Z]|$)', 'i').test(testo) || (sx.length >= 5 && testo.replace(/[\s\-\/]/g, '').includes(sx))) return x; }
  const cand = String(intestazione || '').match(/[A-Z0-9][A-Z0-9_\-]{5,29}/gi) || [];
  for (const c of cand) { const x = c.replace(/[_\-]+$/, ''); if (/\d/.test(x) && /[A-Z]|\d{6,}/i.test(x) && !/^20\d{2}(-\d{2}){0,2}$/.test(x) && testo.includes(x)) return x; }
  return trovaNumero(intestazione);
}

// v4: regole fisse sul testo (nessuna AI)
// pagamento scritto nel documento: SumUp trattiene la commissione dagli incassi (stessa regola del database)
function pagamentoRilevato(testo: string): string | null {
  return /(detratt[oa] dai tuoi versamenti|deducted from your payouts|trattenut[oa] dai (tuoi )?(versamenti|pagamenti|accrediti))/i.test(testo) ? 'trattenuta_sumup' : null;
}
// data in cui risulta già pagata («PAID May 1, 2026», «Pagamento (Carte…): 26.10.2026»)
function pagatoIl(testo: string): string | null {
  const a = testo.match(/^PAID\s+([A-Za-z]{3,9}\s+\d{1,2},\s+20\d{2})/im); if (a) return primaData(a[1]);
  const b = testo.match(/pagamento\s*\([^)]*\)\s*:\s*(\d{1,2}[.\/]\d{1,2}[.\/]20\d{2})/i); if (b) return primaData(b[1]);
  const c = testo.match(/pagamento\s+di\s+[0-9.,]+\s*[A-Z]{3}\s+effettuato\s+in\s+data\s+(\d{1,2}\s+[A-Za-zàù]{3,9}\.?\s+20\d{2})/i); if (c) return primaData(c[1]);
  return null;
}
// serve l'autofattura? NO se il fornitore ha già addebitato l'IVA con lo sportello OSS (vendita «a privato»)
function serveAutofattura(testo: string): 'serve' | 'oss' {
  const oss = /one\s+stop\s+shop|\bEU\s+OSS\b|\(OSS\)/i.test(testo);
  const rc = /reverse\s+charge|inversione\s+contabile|autoliquidazione|intracomunitari|innergemeinschaftlich|art(?:icolo|\.)?\s*(?:138|196)\b/i.test(testo);
  return oss && !rc ? 'oss' : 'serve';
}
// il documento è intestato alla società? (P.IVA/CF della società o «Ceraldi Group»)
function intestataCeraldi(testo: string): boolean {
  return testo.includes(PIVA_CERALDI) || /ceraldi\s+group/i.test(testo);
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
  const re = /(?:p\.?\s*iva|p\.\s*i\.|partita\s+iva|vat(?:\s*(?:no|number|id|reg(?:istration)?))?|c\.?f\.?)[^0-9A-Z]{0,15}(?:IT)?\s*(\d{11})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(testo))) if (m[1] !== PIVA_CERALDI && !it.includes(m[1])) it.push(m[1]);
  // v6: «Partita I.V.A. e Codice Fiscale 05531130960» e la P.IVA scritta da sola come «IT05929030657»
  const re2 = /(?:partita\s+i\.\s*v\.\s*a\.?|codice\s+fiscale)[^0-9\n]{0,30}(?:IT)?\s*(\d{11})\b|\bIT(\d{11})\b/gi;
  while ((m = re2.exec(testo))) { const x = m[1] || m[2]; if (x !== PIVA_CERALDI && !it.includes(x)) it.push(x); }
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
  return /ceraldigroupsrl@gmail\.com|valerio\.ceraldi@gmail\.com|ceraldicontabilita@gmail\.com/i.test(String(mittente || '')) || /^\s*"?ceraldi"?\s*</i.test(String(mittente || ''));
}

// v4.2: mail inoltrata da te: il fornitore è la ragione sociale scritta nel PDF (nome in maiuscolo + forma societaria,
// es. «EMERGENT LABS INC»). Se non c'è, resta vuoto e lo scegli tu nell'app.
function fornitoreDalPdf(testo: string): string | null {
  const re = /\b([A-Z][A-Z0-9&.'\-]*(?:[ \t]+[A-Z0-9&.'\-]+){0,4}[ \t]+(?:INC\.?|LLC|LTD\.?|LIMITED|GMBH|B\.V\.|BV|S\.A\.|SAS|SARL|OY|CORP\.?|CORPORATION|S\.R\.L\.|SRL|S\.P\.A\.|SPA|AB|AG|PLC))(?![A-Za-z0-9])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(testo))) if (!/CERALDI/.test(m[1])) return m[1].trim().slice(0, 120);
  return null;
}

// v5: a chi è intestato il documento (solo da mostrare: la regola usa la P.IVA o «Ceraldi Group»)
function intestatarioDalPdf(testo: string): string | null {
  const m = testo.match(/(?:indirizzo\s+di\s+fatturazione|fatturare\s+a|fatturato\s+a|intestat[oa]\s+a|intestatario|bill(?:ed)?\s+to|invoice\s+to|sold\s+to|rechnungsempf[äa]nger)\s*:?[ \t]*\n?((?:[ \t]*\n)*[^\n]{2,80})/i);
  if (!m) return null;
  const r = m[1].trim().replace(/\s+/g, ' ');
  return /@|^\d|^(italia|italy)$|^(indirizzo|address|adresse|anschrift)\b/i.test(r) ? null : r.slice(0, 80);
}
// v5: quanti euro sono stati addebitati, se la ricevuta lo scrive («416,60 € addebitati», «€416.60 charged»)
function euroAddebitati(testo: string): number | null {
  const pats = [
    /([0-9][0-9.,]*)\s*(?:€|EUR)\s+(?:addebitat[io]|charged|abgebucht)/i,
    /(?:€|EUR)\s*([0-9][0-9.,]*)\s+(?:addebitat[io]|charged|was\s+charged)/i,
    /(?:addebitat[io]|charged)\s+(?:€|EUR)\s*([0-9][0-9.,]*)/i,
  ];
  for (const p of pats) { const m = testo.match(p); if (m) { const n = parseNumero(m[1]); if (n !== null && n > 0) return n; } }
  return null;
}
// v5: cambi ufficiali BCE (1 EUR = tasso valuta) dal servizio dati della Banca Centrale Europea, in CSV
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

function nomeFornitore(mittente: string, dominio: string): string | null {
  if (inoltroTuo(mittente)) return null;
  let n = String(mittente || '').replace(/<[^>]*>/g, '').replace(/"/g, '').trim();
  n = n.replace(/^per conto di:\s*/i, '').trim();
  if (!n || n.includes('@')) n = dominio;
  return n.slice(0, 120);
}

// v6: documenti che non sono fatture anche se ne contengono la parola. [regola, motivo, indizi richiesti, forte]
// forte = fuori sempre; debole = fuori solo se il documento non ha tutto quello che ha una fattura (una fattura
// Kimbo cita i DDT, una fattura con le coordinate bancarie scrive «beneficiario»: restano fatture).
const NON_FATTURA_V6: [RegExp, string, number, boolean][] = [
  [/codice\s+di\s+autorizzazione|id\s+transazione|id\s+terminale|mid\s+acquirente|dati\s+emv|acconsento\s+di\s+pagare|\bcontactless\b|\baid:\s*a0/gi, 'scontrino del POS (pagamento con carta)', 2, true],
  [/avviso\s+di\s+pagamento|sollecito|promemoria\s+(?:di\s+)?pagamento|payment\s+reminder|partite\s+aperte|estratto\s+partite/gi, 'avviso o sollecito di pagamento: la fattura vera arriva dal SdI', 1, true],
  [/shipment\s+receipt|lettera\s+di\s+vettura|waybill|ricevuta\s+di\s+spedizione|programma\s+un\s+ritiro/gi, 'ricevuta di spedizione', 1, true],
  [/pratica\s+\S+\s+protocollat|ricevuta\s+di\s+protocollazione/gi, 'ricevuta di una pratica', 1, true],
  [/ceraldi\s+(?:fatture|presenze|ordini|richieste)\b/gi, 'documento creato dalle app Ceraldi', 1, true],
  [/documento\s+di\s+trasporto|\bd\.d\.t\.?(?=\s|$)|\bddt\b|bolla\s+di\s+consegna|riscontro\s+bolle|packing\s+(?:list|slip)|delivery\s+note/gi, 'documento di trasporto (bolla)', 1, false],
  [/quietanza|ricevuta\s+digitale\s+nr|premio\s+(?:assicurativo|di\s+polizza)/gi, 'quietanza o ricevuta di una polizza (non è una fattura)', 1, false],
  [/\bordinante\b|\bbeneficiario\b|\bcro\b|\btrn\b|data\s+(?:di\s+)?esecuzione|bonifico\s+(?:sepa|istantaneo|ordinario)|esito\s+(?:dell'?\s*)?operazione|^bonifico_/gim, 'ricevuta di un bonifico', 2, false],
  [/conferma\s+(?:di\s+)?consegna|consegna\s+ordine/gi, 'conferma di consegna di un ordine', 1, false],
];
const PAESI_ESTERI = /\b(united\s+states|stati\s+uniti|u\.s\.a\.|ireland|irlanda|germany|deutschland|germania|netherlands|nederland|paesi\s+bassi|spain|españa|espana|spagna|france|francia|united\s+kingdom|regno\s+unito|luxembourg|lussemburgo|belgium|belgique|belgio|switzerland|schweiz|svizzera|austria|österreich|portugal|portogallo|sweden|svezia|denmark|danimarca|poland|polska|polonia|canada|australia|singapore|hong\s+kong|israel|israele)\b/i;
// fornitore estero (fattura con autofattura) o italiano (arriva dal SdI)? '' = non si sa
function origineFornitore(testo: string, ids: { esteri: string[]; it: string[] }, valuta: string | null): 'estera' | 'italiana' | '' {
  if (ids.esteri.length) return 'estera';
  if (valuta && valuta !== 'EUR') return 'estera';
  if (ids.it.length) return 'italiana';
  if (PAESI_ESTERI.test(testo) || /\bUSA\b/.test(testo) || /reverse\s+charge|vat\s+arises\s+on\s+a\s+reverse/i.test(testo)) return 'estera';
  // v6: riferimenti che esistono solo nelle fatture italiane (SdI, DPR 633/72, D.Lgs. 127/2015, CONAI)
  if (/sistema\s+di\s+interscambio|\bSdI\b|D\.?\s*P\.?\s*R\.?\s*633|D\.?\s*LGS\.?\s*127|CO\.?NA\.?I\b|fattura\s+elettronica/i.test(testo)) return 'italiana';
  return '';
}
// è una fattura? 'fattura' | 'scarta' (con il motivo) | 'controlla' (PDF non leggibile: decidi tu)
function classifica(testo: string, intestazione: string, origine: string): { esito: 'fattura' | 'scarta' | 'controlla'; motivo: string } {
  const pulito = testo.replace(/\s+/g, '');
  if (pulito.length < 80) return { esito: 'controlla', motivo: 'PDF senza testo (forse una scansione): guardalo tu' };
  const testa = intestazione + '\n' + testo.slice(0, 1500);
  for (const [re, perche] of MAI_FATTURA) if (re.test(testa)) return { esito: 'scarta', motivo: perche };
  let debole = '';
  for (const [re, perche, quanti, forte] of NON_FATTURA_V6) {
    const n = (testa.match(re) || []).length; if (n < quanti) continue;
    if (forte) return { esito: 'scarta', motivo: perche };
    if (!debole) debole = perche;
  }
  const titolo = /\b(fattura|invoice|tax\s+invoice|rechnung|factura|facture|nota\s+di\s+credito|credit\s+note|parcella)\b/i.test(testo.slice(0, 2500)) || /\bFT[\s_\-]*\d/i.test(intestazione);
  const manca: string[] = [];
  if (!titolo) manca.push('la scritta «fattura»');
  if (!trovaNumeroTutto(testo, intestazione)) manca.push('il numero');
  if (!trovaDataTutto(testo, intestazione)) manca.push('la data');
  if (trovaImporto(testo) === null) manca.push('il totale');
  if (manca.length && debole) return { esito: 'scarta', motivo: debole };
  if (manca.length >= 2 || !titolo) return { esito: 'scarta', motivo: 'non è una fattura: manca ' + manca.join(', ') };
  if (manca.length === 1) return { esito: 'controlla', motivo: 'sembra una fattura ma non trovo ' + manca[0] + ': controlla tu' };
  if (!origine) return { esito: 'controlla', motivo: 'fattura senza P.IVA del fornitore né indirizzo estero: controlla chi l\'ha emessa' };
  return { esito: 'fattura', motivo: '' };
}

async function sha(bytes: Uint8Array): Promise<string> {
  const h = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
}

async function testoPdf(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text } = await extractText(pdf, { mergePages: false });
  return pulisciTesto((text as string[]).join('\n'));
}

// carica i cambi BCE dei 10 giorni fino alla data (fine settimana e festivi: vale l'ultimo giorno lavorativo)
async function caricaCambi(valuta: string | null, data: string | null): Promise<number> {
  const v = String(valuta || '').toUpperCase();
  if (!/^[A-Z]{3}$/.test(v) || v === 'EUR' || !/^\d{4}-\d{2}-\d{2}$/.test(String(data || ''))) return 0;
  const { data: gia } = await db.from('cambi_bce').select('data').eq('valuta', v).eq('data', data).limit(1);
  if (gia && gia.length) return 0;
  const da = new Date(new Date(data + 'T12:00:00Z').getTime() - 10 * 86400000).toISOString().slice(0, 10);
  const url = 'https://data-api.ecb.europa.eu/service/data/EXR/D.' + v + '.EUR.SP00.A?startPeriod=' + da + '&endPeriod=' + data + '&format=csvdata';
  const r = await fetch(url, { headers: { Accept: 'text/csv' } });
  if (r.status === 404) return 0;   // nessun cambio in quei giorni
  if (!r.ok) throw new Error('BCE ' + r.status);
  const righe = leggiCsvBce(await r.text()).map((x) => ({ valuta: v, data: x.data, tasso: x.tasso }));
  if (!righe.length) return 0;
  const { error } = await db.from('cambi_bce').upsert(righe, { onConflict: 'valuta,data' });
  if (error) throw new Error(error.message);
  return righe.length;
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

  const numero0 = trovaNumeroTutto(testo, intestazione);
  const intestata = intestataCeraldi(testo);
  const ids = identificativiIva(testo);
  const valuta = trovaValuta(testo);
  const orig = origineFornitore(testo, ids, valuta);
  const estera = orig === 'estera';
  const categoria = estera ? 'estera' : orig === 'italiana' ? 'italiana' : (intestata ? 'ceraldi' : 'altro');   // v6: 'italiana' = arriva dal SdI
  const cl = classifica(testo, intestazione, orig);
  let scarto: string | null = cl.esito === 'scarta' ? cl.motivo : null;
  if (!scarto && NON_FATTURA.test(intestazione + ' ' + testo.slice(0, 600)) && !numero0) scarto = 'non è una fattura (ordine, preventivo o estratto)';

  const numero = numero0;
  const dataDoc = trovaDataTutto(testo, nome);
  const importo = trovaImporto(testo);
  const pivaForn = ids.esteri[0] || ids.it[0] || null;
  const fornitore = nomeFornitore(em.mittente, dominio) || (inoltroTuo(em.mittente) ? fornitoreDalPdf(testo) : null);

  const motivi: string[] = [];
  if (scarto) motivi.push('scartata: ' + scarto);
  if (estera) motivi.push(ids.esteri.length ? 'identificativo IVA estero ' + ids.esteri[0] : 'valuta ' + valuta);
  if (intestata) motivi.push('intestata a Ceraldi Group');
  if (!intestata) motivi.push('non intestata a Ceraldi Group (manca la P.IVA della società)');
  if (inoltroTuo(em.mittente)) motivi.push('inoltrata da te: il fornitore va letto dal PDF');
  const oss = estera && serveAutofattura(testo) === 'oss';
  if (oss) motivi.push('IVA già addebitata dal fornitore (sportello OSS): niente autofattura');
  if (!leggibile) motivi.push('PDF poco leggibile: controlla a mano');
  if (/cessione\s+intracomunitaria|intra-?community\s+supply|innergemeinschaftliche\s+lieferung|reverse\s+charge|autoliquidazione/i.test(testo)) motivi.push('il documento indica operazione intracomunitaria / reverse charge');
  if (cl.esito === 'controlla') motivi.unshift(cl.motivo);
  if (orig === 'italiana') motivi.push('fornitore italiano: la fattura arriva dal SdI');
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
    pagata_il: pagatoIl(testo), pagamento_rilevato: pagamentoRilevato(testo),
    importo_eur: valuta && valuta !== 'EUR' ? euroAddebitati(testo) : null, intestatario: intestatarioDalPdf(testo),
    lettura_versione: LETTURA,
    ...(oss ? { operazione_estera: 'nessuna' } : {}),
  };
  // il database rifiuta il carattere nullo e le coppie surrogate spaiate che certi PDF contengono nel testo
  for (const k of Object.keys(riga)) {
    const v = (riga as any)[k];
    if (typeof v === 'string') (riga as any)[k] = v.replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '');
  }
  // il cambio BCE del giorno serve al database per il controllo dell'autofattura (se la BCE non risponde, si riprova dall'app)
  if (estera && valuta && valuta !== 'EUR' && dataDoc) { try { await caricaCambi(valuta, dataDoc); } catch (_) { /* non blocca l'arrivo */ } }
  const ins = await db.from('fatture_gmail').insert(riga).select('id').single();
  if (ins.error) {
    if ((ins.error as any).code === '23505') return json({ ok: true, esito: 'già ricevuta' });
    return json({ errore: ins.error.message }, 500);
  }
  // collegamento al registro (fattura già presente, italiana in attesa dal SdI, autofattura già arrivata)
  if (!scarto) { try { await db.rpc('fatture_gmail_ricollega', { p_solo_id: ins.data.id }); } catch (_) { /* si ricollega al prossimo giro */ } }
  const { data: dopo } = await db.from('fatture_gmail').select('stato,scadenza_autofattura').eq('id', ins.data.id).maybeSingle();
  const stato = (dopo && dopo.stato) || riga.stato;
  // campanella di Fatture (solo app = 'fatture'): una fattura estera nuova da registrare, non un doppione
  if (stato === 'da_leggere' && categoria === 'estera') {
    const eur = (n: number | null) => n == null ? '' : ' · ' + n.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ' + (valuta || 'EUR');
    const gg = (d: string | null) => d ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : '';
    try {
      await db.from('notifiche').insert({ app: 'fatture', tipo: 'fattura_estera', solo_admin: true,
        titolo: '📨 Fattura estera da registrare',
        testo: (fornitore || dominio || 'Fornitore estero') + (numero ? ' n. ' + numero : '') + eur(importo) + (!oss && dopo && dopo.scadenza_autofattura ? ' · autofattura entro il ' + gg(dopo.scadenza_autofattura) : ''),
        link: 'https://valerioceraldi-hub.github.io/Ceraldi/Primanota.html#estere=' + ins.data.id,
        dati: { fatture_gmail_id: ins.data.id } });
    } catch (_) { /* l'avviso non blocca l'arrivo */ }
  }
  return json({ ok: true, esito: stato, id: ins.data.id, categoria });
}

// lo script Gmail segnala che ha girato (anche quando non trova niente): l'app capisce se la lettura è ferma
async function giro(body: any) {
  const conti = (body && typeof body.conti === 'object') ? body.conti : {};
  const data = { ultimo: new Date().toISOString(), conti, versione: String(body.versione || '').slice(0, 20) };
  const { error } = await db.from('ceraldi_stato_condiviso').upsert({ id: 'fatture_gmail_giro', data }, { onConflict: 'id' });
  if (error) return json({ errore: error.message }, 500);
  let rilettura: unknown = null;
  try { rilettura = await rileggiCore({ auto: true }); } catch (e) { rilettura = { errore: String((e as Error).message || e) }; }
  return json({ ok: true, rilettura });
}

// rilegge i documenti ancora da gestire con la lettura di oggi. Non tocca quelli corretti a mano (corretta_il)
// né quelli gestiti; la scelta «è della società / è una fattura» fatta da te (da_chiarire = 'tenuta') resta.
//   manuale (pulsante «Rileggi i documenti», utente con permesso di modifica): con anteprima (prova)
//   auto (app all'apertura, giro giornaliero dello script): solo i documenti letti con una versione vecchia
async function rileggiCore(opz: { prova?: boolean; auto?: boolean; tutti?: boolean }) {
  let q = db.from('fatture_gmail')
    .select('id,stato,mittente,fornitore,nome_file,oggetto,testo,numero,data_doc,importo,valuta,piva_fornitore,categoria,operazione_estera,intestata_ceraldi,pagata_il,pagamento_rilevato,importo_eur,intestatario,da_chiarire,motivo,lettura_versione')
    .in('stato', ['da_leggere', 'attesa_sdi']).is('corretta_il', null).not('testo', 'is', null);
  if (opz.auto) q = q.lt('lettura_versione', LETTURA);   // i mai riletti (null) li tocca solo la rilettura manuale
  const { data: righe, error } = await q.limit(500);
  if (error) return { errore: error.message };
  let cambiate = 0, scartate = 0; const anteprima: any[] = [];
  for (const r of righe || []) {
    const testo = pulisciTesto(String(r.testo || '')), intestazione = String(r.nome_file || '') + ' ' + String(r.oggetto || '');
    const ids = identificativiIva(testo), valuta = trovaValuta(testo);
    const orig = origineFornitore(testo, ids, valuta), estera = orig === 'estera';
    const nuovo: Record<string, unknown> = {
      numero: trovaNumeroTutto(testo, intestazione), data_doc: trovaDataTutto(testo, String(r.nome_file || '')),
      importo: trovaImporto(testo), valuta, piva_fornitore: ids.esteri[0] || ids.it[0] || null,
      intestata_ceraldi: intestataCeraldi(testo), pagata_il: pagatoIl(testo), pagamento_rilevato: pagamentoRilevato(testo),
      categoria: estera ? 'estera' : orig === 'italiana' ? 'italiana' : (intestataCeraldi(testo) ? 'ceraldi' : 'altro'),
      importo_eur: valuta && valuta !== 'EUR' ? euroAddebitati(testo) : null, intestatario: intestatarioDalPdf(testo),
    };
    if (inoltroTuo(String(r.mittente || ''))) { const fp = fornitoreDalPdf(testo); if (fp) nuovo.fornitore = fp; }
    if (estera && serveAutofattura(testo) === 'oss' && r.operazione_estera === 'da_definire') nuovo.operazione_estera = 'nessuna';
    const diversi: Record<string, unknown> = {};
    Object.keys(nuovo).forEach((k) => { const v = nuovo[k]; if (v !== null && v !== undefined && String(v) !== String((r as any)[k] ?? '')) diversi[k] = v; });
    // è ancora una fattura? (non se l'hai tenuta tu)
    if (r.da_chiarire !== 'tenuta') {
      const cl = classifica(testo, intestazione, orig);
      if (cl.esito === 'scarta') {   // anche da «attesa SdI»: un sollecito non è la fattura che aspettiamo diversi.stato = 'scartata'; diversi.gestita_il = new Date().toISOString(); diversi.motivo = 'scartata: ' + cl.motivo + ' · ' + String(r.motivo || ''); }
      else if (cl.esito === 'controlla' && !String(r.motivo || '').startsWith(cl.motivo)) diversi.motivo = cl.motivo + ' · ' + String(r.motivo || '');
    }
    if (prova(opz) ) {
      if (Object.keys(diversi).length) anteprima.push({ id: r.id, prima: Object.fromEntries(Object.keys(diversi).filter((k) => k !== 'gestita_il' && k !== 'motivo').map((k) => [k, (r as any)[k] ?? null])), dopo: Object.fromEntries(Object.keys(diversi).filter((k) => k !== 'gestita_il').map((k) => [k, diversi[k]])) });
      continue;
    }
    diversi.lettura_versione = LETTURA;
    if (estera && valuta && valuta !== 'EUR') { try { await caricaCambi(valuta, String(nuovo.data_doc || r.data_doc || '')); } catch (_) { /* si riprova */ } }
    const u = await db.from('fatture_gmail').update(diversi).eq('id', r.id);
    if (!u.error && Object.keys(diversi).length > 1) { cambiate++; if (diversi.stato === 'scartata') scartate++; }
  }
  if (prova(opz)) return { ok: true, prova: true, lette: (righe || []).length, anteprima };
  const { data: col } = await db.rpc('fatture_gmail_ricollega', { p_solo_id: null });
  return { ok: true, lette: (righe || []).length, cambiate, scartate, ricollegate: col || 0 };
}
function prova(o: { prova?: boolean }) { return !!o.prova; }
async function rileggi(req: Request, body: any) {
  const auth = req.headers.get('authorization') || '';
  if (!auth) return json({ errore: 'non autorizzato' }, 401);
  const utente = createClient(URL_SB, ANON, { global: { headers: { Authorization: auth } } });
  const { data: puo } = await utente.rpc('ceraldi_puo', { p_app: 'fatture', p_scrittura: true });
  if (puo !== true) return json({ errore: 'Serve il permesso di modifica su Fatture' }, 403);
  const r = await rileggiCore({ prova: !!body.prova, auto: !!body.auto });
  return json(r, (r as any).errore ? 500 : 200);
}

// cambi BCE mancanti per i documenti in valuta (app con permesso su Fatture, o script con il token), poi ricalcolo
async function cambi(body: any) {
  const ids = (Array.isArray(body.ids) ? body.ids : []).map(Number).filter((n: number) => n > 0).slice(0, 60);
  let q = db.from('fatture_gmail').select('id,valuta,data_doc').eq('categoria', 'estera').neq('valuta', 'EUR').not('data_doc', 'is', null);
  if (ids.length) q = q.in('id', ids);
  const { data: righe, error } = await q.limit(200);
  if (error) return json({ errore: error.message }, 500);
  const coppie = [...new Set((righe || []).map((r: any) => String(r.valuta || '').toUpperCase() + '|' + String(r.data_doc).slice(0, 10)))].slice(0, 40);
  let caricati = 0; const errori: string[] = [];
  for (const c of coppie) { const [v, d] = c.split('|'); try { caricati += await caricaCambi(v, d); } catch (e) { errori.push(v + ' ' + d + ': ' + String((e as Error).message || e)); } }
  const { data: n } = await db.rpc('fatture_gmail_af_ricalcola', { p_ids: (righe || []).map((r: any) => r.id) });
  return json({ ok: true, coppie: coppie.length, caricati, ricalcolate: n || 0, errori });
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
      if (body.azione === 'giro') return await giro(body);
      if (body.azione === 'cambi') return await cambi(body);
      if (body.azione === 'rileggi') { const r = await rileggiCore({ prova: !!body.prova, auto: !!body.auto }); return json(r, (r as any).errore ? 500 : 200); }
      if (body.azione === 'prova_classifica') {   // diagnostica (solo con il token dello script): applica le regole a tutti i documenti e risponde, senza scrivere niente
        const { data: rr } = await db.from('fatture_gmail').select('id,stato,nome_file,oggetto,testo,numero,importo,fattura_id').not('testo', 'is', null).order('id').limit(1000);
        return json((rr || []).map((r: any) => { const t = pulisciTesto(String(r.testo || '')), it = String(r.nome_file || '') + ' ' + String(r.oggetto || ''); const ids = identificativiIva(t), v = trovaValuta(t), o = origineFornitore(t, ids, v); const c = classifica(t, it, o);
          return [r.id, r.stato, c.esito, c.motivo.slice(0, 60), o, trovaNumeroTutto(t, it), trovaImporto(t), r.importo, r.fattura_id ? 'R' : '']; }));
      }
      if (body.azione !== 'ricevi') return json({ errore: 'azione non consentita' }, 401);
      return await ricevi(body);
    }
    if (body.azione === 'pdf_url') return await pdfUrl(req, body);
    if (body.azione === 'rileggi') return await rileggi(req, body);
    if (body.azione === 'cambi') {
      const auth = req.headers.get('authorization') || '';
      const utente = createClient(URL_SB, ANON, { global: { headers: { Authorization: auth } } });
      const { data: puo } = await utente.rpc('ceraldi_puo', { p_app: 'fatture', p_scrittura: false });
      if (puo !== true) return json({ errore: 'non autorizzato' }, 403);
      return await cambi(body);
    }
    return json({ errore: 'azione sconosciuta' }, 400);
  } catch (e) {
    return json({ errore: String((e as Error).message || e) }, 500);
  }
});
