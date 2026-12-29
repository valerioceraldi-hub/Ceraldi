// @ts-nocheck
// CENTRALINA NOTIFICHE — Ceraldi. Un solo punto da cui esce OGNI avviso delle app.
// Storia e motivi delle scelte: funzioni/notifica/STORIA.md (ultima modifica 29/12/2026).
import { createClient } from 'jsr:@supabase/supabase-js@2';
import webPush from 'npm:web-push@3.6.7';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-sistema-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

const URL_SB = Deno.env.get('SUPABASE_URL')!;
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!;
const ATTESA_MS = 3 * 60 * 1000; // 05/11: dopo 3 minuti senza conferma → Telegram
// 05/11: con un Telegram di riserva la push vale solo 150 secondi: scade
// 30 secondi prima che il Telegram possa partire, così non arrivano mai entrambi.
const PUSH_TTL_RISERVA = Math.floor(ATTESA_MS / 1000) - 30;
const PUSH_TTL_NORMALE = 86400;
// 30/11: quante notifiche di fila senza conferma fanno tornare il Telegram di riserva
const MANCATE_PER_RISERVA = 3;
// 30/11: avvisi che hanno SEMPRE il Telegram di riserva (tabella di riferimento)
const SEMPRE_RISERVA = ['presenze_promemoria_timbratura'];
// 30/11: lo stesso avviso alla stessa persona entro questo tempo è un doppione
const DOPPIONE_SECONDI = 60;
// 06/11: bot Telegram che ogni app può usare (Ordini e Richieste sono gemelle).
// Un'app che non è in elenco (es. Fatture) non manda Telegram.
const BOT_PER_APP: Record<string, string[]> = {
  presenze: ['presenze_admin', 'presenze_dip'],
  richieste: ['richieste'],
  ordini: ['richieste'],
};
// 30/11: i bot di una stessa app contano insieme per sapere se il telefono conferma
const TOKEN_PRESENZE = ['tg_token_presenze_admin', 'tg_token_presenze_dip'];
// 06/11: app per cui il campo `permessi` decide chi può ricevere gli avvisi
const APP_CON_PERMESSI = ['fatture', 'ordini', 'richieste', 'presenze'];

// 19/12: per questi avvisi il testo resta intero (recensioni pubbliche; ricevuta legale mandata al solo interessato)
const TESTO_INTERO = (body: any) => body?.tabella === 'recensioni_google' || body?.tipo === 'ricevuta';
// 19/12: toglie dal testo ciò che non deve comparire su uno schermo bloccato. Regole fisse, niente interpretazioni.
function soloIndispensabile(html: string) {
  let nota = false;
  const righe = String(html || '').split('\n').filter((riga) => {
    const puro = riga.replace(/<[^>]+>/g, '').trim();
    if (/^(note|nota|nota admin|motivo)\s*:/i.test(puro)) { nota = true; return false; }
    return !/^(tipo|importo|protocollo inps)\s*:/i.test(puro);
  });
  let t = righe.join('\n')
    .replace(/\b[A-Z]{2}\d{2}\s?[A-Z]\s?(?:\d\s?){10}(?:[0-9A-Z]\s?){11}[0-9A-Z]\b/g, (x) => { const c = x.replace(/\s/g, ''); return c.slice(0, 2) + '•• … ' + c.slice(-4); })
    .replace(/€\s*<b>\s*[+\-−–]?\s*\d[\d.,]*<\/b>/g, "importo nell'app")
    .replace(/€\s*[+\-−–]?\s*\d+(?:[.,]\d+)*/g, "importo nell'app")
    .replace(/\d+(?:[.,]\d+)*\s*(?:€|euro\b)/gi, "importo nell'app")
    .replace(/\s*Senza rettifica del medico[^\n]*/gi, '')
    .replace(/🤒|🩺/gu, '📋')
    .replace(/certificat[oi] (?:di )?malattia/gi, 'Documento')
    .replace(/\bla (<b>)?malattia( certificata)?/gi, "l'$1assenza")
    .replace(/malattia certificata/gi, 'assenza')
    .replace(/certificato fino al/gi, 'assenza fino al')
    .replace(/una (<b>)?(?:malattia|maternità|gravidanza)/gi, "un'$1assenza")
    .replace(/\b(?:malattia|infortunio|ricovero|gravidanza|legge 104)\b|maternità/gi, 'assenza');
  if (nota) {
    const i = t.search(/\n+<a\b/), frase = "\nC'è una nota: la leggi nell'app.";
    t = i >= 0 ? t.slice(0, i) + frase + t.slice(i) : t + frase;
  }
  return t;
}
// 19/12: chi può far arrivare un messaggio a chi (solo per le chiamate fatte da una persona, non dal sistema)
async function puoScrivereA(db: any, io: string, proprietari: string[]) {
  if (proprietari.includes(io)) return true;
  const { data: p } = await db.from('presenze_profili').select('ruolo,attivo,eliminato,responsabile_turni').eq('id', io).maybeSingle();
  if (p && p.eliminato !== true && (p.ruolo === 'admin' || (p.attivo === true && p.responsabile_turni === true))) return true;
  const { data: a } = await db.from('ceraldi_accessi').select('ruolo,stato').eq('id', io).maybeSingle();
  if (a && a.stato === 'attivo' && a.ruolo === 'admin') return true;
  for (const altro of proprietari) {
    const { data: c } = await db.from('presenze_cambi_turno').select('id')
      .in('richiedente_id', [io, altro]).in('collega_id', [io, altro]).limit(1);
    if (c && c.length) return true;
  }
  return false;
}

let _segreti: Record<string, string> | null = null;
async function segreti(db: any): Promise<Record<string, string>> {
  if (_segreti) return _segreti;
  const { data } = await db.from('app_segreti').select('chiave,valore');
  const m: Record<string, string> = {};
  (data || []).forEach((r: any) => { m[r.chiave] = r.valore; });
  _segreti = m;
  return m;
}

const NOMI_APP: Record<string, string> = { ordini: 'Ordini', richieste: 'Richieste', fatture: 'Fatture', presenze: 'Presenze' };
const GEMELLA: Record<string, string> = { ordini: 'richieste', richieste: 'ordini' };

// 29/12: PROVA «avviso mostrato direttamente dall'iPhone» e suo registro (tabelle notifiche_prove e
// notifiche_diario). Vale solo per chi è in notifiche_prove. Un errore qui non ferma e non cambia mai l'invio.
const SW_NUOVO = '29/12/2026';
const PAGINA_PRESENZE = 'https://valerioceraldi-hub.github.io/Ceraldi/ceraldi_presenze.html';
async function proveDi(db: any, app: string, persone: string[]): Promise<Record<string, any>> {
  const m: Record<string, any> = {};
  if (app !== 'presenze' || !persone.length) return m;
  try {
    const { data } = await db.from('notifiche_prove').select('utente,pronta_iscrizione').eq('app', app).eq('attiva', true).in('utente', persone);
    (data || []).forEach((r: any) => { m[String(r.utente)] = r; });
  } catch (_e) { /* nessuna prova: tutto come sempre */ }
  return m;
}
async function scriviDiario(db: any, righe: any[]) {
  if (!righe.length) return;
  try { await db.from('notifiche_diario').insert(righe); } catch (_e) { /* solo registro */ }
}
// Un fatto che riguarda un avviso (es. Telegram partito), per le sole persone in prova
async function diarioPersone(db: any, persone: string[], attesaId: string | null, evento: string, dati: any) {
  try {
    const prove = await proveDi(db, 'presenze', persone);
    await scriviDiario(db, Object.keys(prove).map((u) => ({ utente: u, attesa_id: attesaId, evento, dati })));
  } catch (_e) { /* solo registro */ }
}
// Formato di Apple (iOS 18.4+): l'avviso lo mostra il telefono anche se il nostro servizio non parte.
// `mutable`: il servizio, se parte, viene comunque avvisato e può confermare.
function caricoDichiarativo(titolo: string, testo: string, link: string | null, app: string, ack: string | null, mis: string) {
  const u = new URL(link || PAGINA_PRESENZE, PAGINA_PRESENZE);
  u.searchParams.set('ntf', mis);
  return JSON.stringify({ web_push: 8030, mutable: true,
    notification: { title: titolo, body: testo, navigate: u.href, tag: 'mis-' + mis, data: { app, link: link || '', ack, mis } } });
}
// Quello che racconta il telefono in prova: riconosciuto dal suo codice segreto, solo eventi previsti.
const EVENTI_TELEFONO = ['pagina_avviata', 'app_aperta', 'app_in_sottofondo', 'elenco', 'toccata', 'servizio_versione'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
async function diarioTelefono(db: any, body: any) {
  const evento = String(body.evento || '');
  if (!UUID.test(String(body.codice || '')) || !EVENTI_TELEFONO.includes(evento)) return { ok: false };
  const { data: p } = await db.from('notifiche_prove').select('*').eq('codice', String(body.codice)).eq('attiva', true).maybeSingle();
  if (!p) return { ok: false };
  const { count } = await db.from('notifiche_diario').select('id', { count: 'exact', head: true })
    .eq('utente', p.utente).gt('ora', new Date(Date.now() - 86400000).toISOString());
  if ((count || 0) > 3000) return { ok: false }; // freno: un telefono impazzito non riempie il registro
  const d = body.dati && typeof body.dati === 'object' ? body.dati : {};
  const corto = (v: unknown) => (v == null ? null : String(v).slice(0, 40));
  const base = { utente: p.utente, iscrizione_id: p.pronta_iscrizione };
  if (evento === 'servizio_versione') {
    const { data: s } = await db.from('push_iscrizioni').select('id').eq('utente', p.utente).eq('app', p.app)
      .eq('attiva', true).eq('endpoint', String(d.endpoint || '')).maybeSingle();
    const pronta = !!s && d.sw === SW_NUOVO;
    if (pronta && p.pronta_iscrizione !== s.id) {
      await db.from('notifiche_prove').update({ pronta_iscrizione: s.id, pronta_il: new Date().toISOString() }).eq('utente', p.utente).eq('app', p.app);
    }
    await scriviDiario(db, [{ ...base, iscrizione_id: s ? s.id : null, evento, dati: { sw: corto(d.sw), pronta } }]);
    return { ok: true, pronta };
  }
  if (evento === 'toccata') {
    if (!UUID.test(String(d.mis || ''))) return { ok: false };
    await scriviDiario(db, [{ ...base, mis: d.mis, evento, dati: null }]);
    return { ok: true };
  }
  if (evento === 'elenco') { await diarioElenco(db, String(p.utente), p.pronta_iscrizione, d.viste, 'app'); return { ok: true }; }
  await scriviDiario(db, [{ ...base, evento, dati: { nascosta: d.nascosta === true, versione: corto(d.versione), ios: corto(d.ios) } }]);
  return { ok: true };
}
// Cosa c'è davvero nel centro notifiche. Prima volta che una push si vede = «in_elenco» (prova certa).
// All'apertura dell'app, le push delle ultime 24 ore mai viste né toccate = «assente».
async function diarioElenco(db: any, utente: string, iscrizione: number | null, elenco: any, da: string) {
  const viste = (Array.isArray(elenco) ? elenco : []).map(String).filter((x) => UUID.test(x)).slice(0, 60);
  const { data: spedite } = await db.from('notifiche_diario').select('mis,ora').eq('utente', utente).eq('evento', 'spedita')
    .gt('ora', new Date(Date.now() - 86400000).toISOString()).limit(200);
  const mie = (spedite || []).map((r: any) => String(r.mis));
  // una push può ancora arrivare entro la sua scadenza: prima di 5 minuti non si dice «assente»
  const troppoPresto = new Set((spedite || []).filter((r: any) => Date.now() - Date.parse(r.ora) < 300000).map((r: any) => String(r.mis)));
  if (!mie.length) return;
  const { data: note } = await db.from('notifiche_diario').select('mis,evento').in('mis', mie).in('evento', ['in_elenco', 'toccata', 'assente']);
  const certe = new Set((note || []).filter((r: any) => r.evento !== 'assente').map((r: any) => String(r.mis)));
  const assenti = new Set((note || []).filter((r: any) => r.evento === 'assente').map((r: any) => String(r.mis)));
  const righe: any[] = [];
  mie.forEach((m: string) => {
    if (viste.includes(m)) { if (!certe.has(m)) righe.push({ utente, iscrizione_id: iscrizione, mis: m, evento: 'in_elenco', dati: { da } }); }
    else if (da === 'app' && !certe.has(m) && !assenti.has(m) && !troppoPresto.has(m)) righe.push({ utente, iscrizione_id: iscrizione, mis: m, evento: 'assente', dati: { da } });
  });
  await scriviDiario(db, righe);
}

// 30/11: TTL della push: breve solo se c'è davvero un Telegram di riserva in attesa
async function inviaPush(db: any, S: Record<string, string>, utenti: string[], app: string,
                         titolo: string, testo: string, link: string | null, id: number | null,
                         ack: Record<string, string> | null = null, riserva = true) {
  const esito: any = { inviate: 0, fallite: 0, spente: 0 };
  const raggiunti = new Set<string>();
  Object.defineProperty(esito, 'raggiunti', { value: raggiunti, enumerable: false });
  if (!utenti.length || !S.vapid_public || !S.vapid_private) return esito;
  webPush.setVapidDetails(S.vapid_subject || 'mailto:valerio.ceraldi@gmail.com', S.vapid_public, S.vapid_private);
  const { data: tutte } = await db.from('push_iscrizioni')
    .select('id,utente,endpoint,p256dh,auth,app,sospetta_dal').in('utente', utenti).eq('attiva', true);
  const perUtente: Record<string, any[]> = {};
  (tutte || []).forEach((s: any) => { (perUtente[s.utente] = perUtente[s.utente] || []).push(s); });
  // 06/11: un avviso arriva SOLO tramite l'app a cui appartiene, mai ripiegando
  // su un'altra. Unica eccezione voluta: Richieste → Ordini (gemelle).
  const ordine = (app === 'richieste' ? ['richieste', GEMELLA['richieste']] : [app]) as string[];
  const scelte: any[] = [];
  Object.keys(perUtente).forEach((u) => {
    const lista = perUtente[u];
    let gruppo: any[] = [];
    for (const a of ordine) { gruppo = lista.filter((s) => (s.app || 'fatture') === a); if (gruppo.length) break; }
    // 19/12: le iscrizioni che non confermano mai non si usano se c'è un telefono buono o un Telegram di riserva
    const buone = gruppo.filter((s) => !s.sospetta_dal);
    if (buone.length || (ack && ack[u])) gruppo = buone;
    scelte.push(...gruppo);
  });
  esito.senza_app = Object.keys(perUtente).length - new Set(scelte.map((s) => String(s.utente))).size;
  // 01/12: una riga di misura per iscrizione, scritta PRIMA di spedire (il
  // telefono può rispondere prima che la spedizione finisca)
  const misure: string[] = scelte.map(() => crypto.randomUUID());
  await misuraPartenza(db, scelte.map((s, i) => {
    const codice = ack ? (ack[String(s.utente)] || null) : null;
    return { id: misure[i], utente: s.utente, iscrizione_id: s.id, app, app_iscrizione: s.app || 'fatture',
             attesa_id: codice, validita_s: codice && riserva ? PUSH_TTL_RISERVA : PUSH_TTL_NORMALE };
  }));
  const risposte: Record<number, string[]> = {};
  const prove = await proveDi(db, app, scelte.map((s) => String(s.utente))); // 29/12
  for (const [i, s] of scelte.entries()) {
    const altraApp = (s.app || 'fatture') !== app && NOMI_APP[app];
    const codiceAck = ack ? (ack[String(s.utente)] || null) : null;
    const prova = prove[String(s.utente)];
    const nuovoFormato = !!prova && Number(prova.pronta_iscrizione) === Number(s.id);
    const diario = (dati: any) => (prova ? scriviDiario(db, [{ utente: s.utente, iscrizione_id: s.id, mis: misure[i], attesa_id: codiceAck, evento: 'spedita',
      dati: { formato: nuovoFormato ? 'nuovo' : 'vecchio', titolo: String(titolo).slice(0, 60), ...dati } }]) : null);
    const carico = nuovoFormato ? caricoDichiarativo(titolo, testo, link, app, codiceAck, misure[i]) : JSON.stringify({ titolo: altraApp ? (NOMI_APP[app] + ' · ' + titolo).slice(0, 120) : titolo, testo, link, app, id, ack: codiceAck, mis: misure[i] });
    try {
      const spedita: any = await webPush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        carico,
        // 05/11: priorità alta sempre; scadenza breve se c'è il Telegram di riserva
        { TTL: codiceAck && riserva ? PUSH_TTL_RISERVA : PUSH_TTL_NORMALE, urgency: 'high' },
      );
      (risposte[spedita?.statusCode || 201] ||= []).push(misure[i]);
      await diario({ risposta: spedita?.statusCode || 201, apns_id: String(spedita?.headers?.['apns-id'] || '').slice(0, 60) || null });
      esito.inviate++;
      raggiunti.add(String(s.utente));
      await db.from('push_iscrizioni').update({ ultimo_ok: new Date().toISOString(), errori: 0 }).eq('id', s.id);
    } catch (e: any) {
      const code = e?.statusCode || 0;
      await diario({ risposta: code });
      (risposte[code] ||= []).push(misure[i]);
      if (code === 404 || code === 410) {
        await db.from('push_iscrizioni').update({ attiva: false }).eq('id', s.id);
        esito.spente++;
      } else {
        await db.from('push_iscrizioni').update({ errori: 1 }).eq('id', s.id);
        esito.fallite++;
      }
    }
  }
  await misuraRisposte(db, risposte);
  return esito;
}
// 01/12: la misura non deve MAI fermare o cambiare l'invio: ogni errore si ignora
async function misuraPartenza(db: any, righe: any[]) {
  if (!righe.length) return;
  try { await db.from('notifiche_misure').insert(righe); } catch (_e) { /* solo misura */ }
}
async function misuraRisposte(db: any, risposte: Record<number, string[]>) {
  for (const [codice, ids] of Object.entries(risposte)) {
    try { await db.from('notifiche_misure').update({ risposta: Number(codice) }).in('id', ids); } catch (_e) { /* solo misura */ }
  }
}
// 01/12: il telefono dice cosa è successo alla push. fase: arrivo | mostrata | errore.
// Si scrive solo la prima volta; ora presa dal server (l'orologio del telefono non conta).
async function misuraRicevuta(db: any, body: any) {
  const id = String(body.mis || '');
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: true };
  const fase = String(body.fase || '');
  const ora = new Date().toISOString();
  const corto = (v: unknown, n: number) => (v ? String(v).slice(0, n) : null);
  const a = await db.from('notifiche_misure')
    .update({ ricevuta_il: ora, permesso: corto(body.permesso, 20), sw: corto(body.sw, 20) })
    .eq('id', id).is('ricevuta_il', null);
  let b: any = null;
  if (fase === 'mostrata' || fase === 'errore') {
    b = await db.from('notifiche_misure')
      .update({ mostrata: fase === 'mostrata', esito_il: ora, errore: corto(body.errore, 200) })
      .eq('id', id).is('esito_il', null);
  }
  // 29/12: registro della prova. In più il servizio dice quali avvisi vede nel centro notifiche.
  try {
    const { data: mm } = await db.from('notifiche_misure').select('utente,iscrizione_id,attesa_id,app').eq('id', id).maybeSingle();
    if (mm && (await proveDi(db, String(mm.app), [String(mm.utente)]))[String(mm.utente)]) {
      if (fase === 'elenco') await diarioElenco(db, String(mm.utente), mm.iscrizione_id, body.viste, 'servizio');
      else {
        await scriviDiario(db, [{ utente: mm.utente, iscrizione_id: mm.iscrizione_id, mis: id, attesa_id: mm.attesa_id,
          evento: fase === 'arrivo' ? 'svegliata' : fase === 'mostrata' ? 'mostrata' : 'errore',
          dati: { permesso: corto(body.permesso, 20), sw: corto(body.sw, 20), errore: corto(body.errore, 200) } }]);
      }
    }
  } catch (_e) { /* solo registro */ }
  // 29/12: la push è comparsa davvero. Se nel frattempo era partito il Telegram di riserva, si toglie.
  if (fase === 'mostrata' && !b?.error) {
    try {
      const { data: m } = await db.from('notifiche_misure').select('attesa_id').eq('id', id).maybeSingle();
      if (m && m.attesa_id) await togliTelegramDoppio(db, String(m.attesa_id));
    } catch (_e) { /* il doppione resta, l'avviso no: nessun danno */ }
  }
  return { ok: !a?.error && !b?.error };
}
function tuttiRaggiunti(esito: any, persone: string[]) {
  const r: Set<string> = esito && esito.raggiunti;
  return !!r && persone.some((p) => r.has(String(p)));
}
function daTelegram(html: string) {
  const link = (String(html || '').match(/href="([^"]+)"/i) || [])[1] || null;
  const puro = String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<a\b[^>]*>[^<]*Apri nell[^<]*<\/a>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  const righe = puro.split('\n').map((r) => r.trim()).filter(Boolean);
  let titolo = righe.length > 1 ? righe[0] : 'Ceraldi Presenze';
  let testo = righe.length > 1 ? righe.slice(1).join('\n') : (righe[0] || '');
  titolo = titolo.replace(/^([^A-Za-z0-9À-ÿ]*?)\s*Ceraldi Presenze\s*[—–-]\s*/i,
    (_m: string, pre: string) => (pre && pre.trim() ? pre.trim() + ' ' : '')).slice(0, 120) || 'Ceraldi Presenze';
  return { titolo, testo: testo.slice(0, 900), link };
}

// 30/11: decide se serve il Telegram di riserva. Le ultime notifiche già
// "scadute" (esito noto) di queste persone, per i bot di questa app: se le
// ultime MANCATE_PER_RISERVA sono TUTTE senza conferma il telefono non è
// affidabile → riserva. Con meno storia ci si fida (la push resta 24 ore).
// In caso di errore di lettura si torna al comportamento prudente (riserva).
function serveRiserva(ultime: { confermata_il: string | null }[] | null, errore: boolean) {
  if (errore) return true;
  if (!ultime || ultime.length < MANCATE_PER_RISERVA) return false;
  return !ultime.some((r) => !!r.confermata_il);
}
// 18/12/2026 (Valerio: «non far perdere le push»): il Telegram di riserva torna per TUTTI gli avvisi
// che hanno un Telegram. Misura dall'08/12 al 18/12 sugli avvisi SENZA riserva (regola del 30/11):
// 53 su 214 non sono comparsi entro 150 secondi (35 mai, 18 ore dopo) e nessuno ha avuto il Telegram;
// nessuno di quei 53 era arrivato al telefono entro 150 secondi, quindi il doppione del 30/11
// (notifica mostrata ma conferma in ritardo) non si è più visto da quando la conferma la manda sw.js.
// Doppioni possibili restano solo se iOS consegna una push «bloccata» ore dopo (4 casi in 18 giorni,
// stessa causa corretta in #58). La vecchia regola resta sotto, non più usata.
async function riservaNecessaria(_db: any, _persone: string[], _tokens: string[], _tabella: string | null) {
  return true;
}
async function riservaNecessaria30_11(db: any, persone: string[], tokens: string[], tabella: string | null) {
  if (tabella && SEMPRE_RISERVA.includes(tabella)) return true;
  if (!persone.length) return true;
  try {
    const { data, error } = await db.from('notifiche_attesa').select('confermata_il')
      .overlaps('persone', persone).in('token_chiave', tokens)
      .lt('scade_il', new Date().toISOString())
      .order('creata_il', { ascending: false }).limit(MANCATE_PER_RISERVA);
    return serveRiserva(data, !!error);
  } catch (_e) { return true; }
}

// 30/11: true = avviso nuovo; false = identico a uno appena mandato alla stessa persona
async function impronta(db: any, chiave: string) {
  try {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(chiave));
    const h = [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
    const { data, error } = await db.rpc('notifiche_impronta_nuova', { p_impronta: h, p_secondi: DOPPIONE_SECONDI });
    if (error) return true; // se il controllo non funziona, l'avviso parte comunque
    return data !== false;
  } catch (_e) { return true; }
}

// Presenze 2.2: ricevuta di consegna nel registro legale (una riga per persona raggiunta)
async function registraConsegna(db: any, persone: string[], body: any, dati: Record<string, unknown>) {
  if (!persone.length) return;
  const testo = daTelegram(body?.payload?.text || '');
  for (const p of persone) {
    try {
      await db.rpc('registro_consegna', {
        p_dip: p,
        p_tabella: body.tabella ? String(body.tabella).slice(0, 60) : null,
        p_rif: body.rif ? String(body.rif).slice(0, 80) : null,
        p_dati: { ...dati, tipo: body.tipo ? String(body.tipo).slice(0, 30) : null, bot: body.bot, testo: (testo.titolo + '\n' + testo.testo).slice(0, 800) },
      });
    } catch (_e) { /* registro non disponibile: nessun blocco */ }
  }
}

// 07/10: mette da parte il messaggio Telegram finché il telefono non conferma
// 30/11: riserva = false → la riga serve solo a sapere se il telefono conferma
async function mettiInAttesa(db: any, id: string, persone: string[], tokenChiave: string, payload: any, body: any, riserva = true) {
  try {
    await db.from('notifiche_attesa').insert({
      id, scade_il: new Date(Date.now() + ATTESA_MS).toISOString(), persone, token_chiave: tokenChiave, payload, riserva,
      tabella: body && body.tabella ? String(body.tabella).slice(0, 60) : null,
      rif: body && body.rif != null && body.rif !== '' ? String(body.rif).slice(0, 80) : null,
      tipo: body && body.tipo ? String(body.tipo).slice(0, 30) : null,
    });
  } catch (_e) { /* se non si può annotare, resta il comportamento di prima */ }
}

// 30/11: il Telegram di riserva serve ancora? (es. richiesta annullata o già presa → no)
async function ancoraDaAvvisare(db: any, r: any) {
  if (r.tabella === 'ceraldi_richieste_storico' && r.rif) {
    const { data, error } = await db.from('ceraldi_richieste_storico').select('stato').eq('id', r.rif).maybeSingle();
    if (error) return { si: true };
    if (!data) return { si: false, motivo: 'richiesta eliminata' };
    if (data.stato !== 'pending') return { si: false, motivo: 'richiesta ' + data.stato };
  }
  return { si: true };
}

// 29/12/2026 (Valerio: «tutti e due, ripuliti»): la push è comparsa DOPO il Telegram di riserva
// → il messaggio Telegram si cancella e resta un avviso solo. Solo Presenze.
// Si cancella soltanto se il telefono ha detto di aver MOSTRATO la push (non «arrivata»): mai zero avvisi.
// Chiamata da due punti: quando il telefono conferma e subito dopo l'invio del Telegram. Ognuno prima
// scrive il suo dato e poi legge quello dell'altro, quindi anche se capitano insieme uno dei due la vede.
async function togliTelegramDoppio(db: any, attesaId: string) {
  const { data: r } = await db.from('notifiche_attesa').select('*').eq('id', attesaId).maybeSingle();
  const messaggio = r?.esito?.message_id;
  if (!r || !messaggio || r.esito.cancellato_il || !String(r.token_chiave).startsWith('tg_token_presenze')) return false;
  const { data: viste } = await db.from('notifiche_misure').select('id').eq('attesa_id', attesaId).eq('mostrata', true).limit(1);
  if (!viste || !viste.length) return false;
  const S = await segreti(db);
  const token = S[r.token_chiave] || '';
  const chat = r.payload?.chat_id;
  if (!token || !chat) return false;
  let risposta: any = { ok: false, description: 'Telegram non raggiungibile' };
  try {
    const x = await fetch('https://api.telegram.org/bot' + token + '/deleteMessage', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, message_id: messaggio }),
    });
    risposta = await x.json();
  } catch (_e) { /* resta il messaggio */ }
  await db.from('notifiche_attesa').update({
    esito: risposta.ok ? { ...r.esito, cancellato_il: new Date().toISOString() }
      : { ...r.esito, cancellazione_errore: String(risposta.description || '').slice(0, 200) },
  }).eq('id', attesaId);
  if (risposta.ok) {
    await registraConsegna(db, (r.persone || []).map(String),
      { payload: r.payload, tabella: r.tabella, rif: r.rif, tipo: r.tipo, bot: r.token_chiave === 'tg_token_presenze_dip' ? 'dip' : 'admin' },
      { ok: true, via: 'push', motivo: 'push comparsa dopo il Telegram di riserva: messaggio Telegram tolto', telegram_cancellato: messaggio });
  }
  return !!risposta.ok;
}

// 07/10: invia i Telegram di riserva delle push non mostrate entro il tempo di attesa
async function pianoB(db: any) {
  const S = await segreti(db);
  const ora = new Date().toISOString();
  const { data: righe } = await db.from('notifiche_attesa').select('*')
    .is('confermata_il', null).is('telegram_il', null).eq('riserva', true).lt('scade_il', ora).order('creata_il').limit(50);
  let inviati = 0, saltati = 0;
  for (const r of (righe || [])) {
    // 30/11: se l'avviso non serve più, si toglie la riserva senza mandare nulla
    const serve = await ancoraDaAvvisare(db, r);
    if (!serve.si) {
      await db.from('notifiche_attesa').update({ riserva: false, esito: { ok: false, saltato: serve.motivo } })
        .eq('id', r.id).is('telegram_il', null);
      saltati++;
      continue;
    }
    // "prenota" la riga: se due controlli partono insieme, ne manda uno solo
    const { data: presa } = await db.from('notifiche_attesa').update({ telegram_il: new Date().toISOString() })
      .eq('id', r.id).is('telegram_il', null).is('confermata_il', null).select('id').maybeSingle();
    if (!presa) continue;
    const token = S[r.token_chiave] || '';
    let risposta: any = { ok: false, description: 'token mancante' };
    if (token) {
      try {
        const x = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(r.payload),
        });
        risposta = await x.json();
      } catch (_e) { risposta = { ok: false, description: 'Telegram non raggiungibile' }; }
    }
    if (risposta.ok) inviati++;
    await diarioPersone(db, (r.persone || []).map(String), String(r.id), 'telegram', { ok: !!risposta.ok });
    await db.from('notifiche_attesa').update({ esito: { ok: !!risposta.ok, message_id: risposta?.result?.message_id ?? null, errore: risposta.ok ? null : String(risposta.description || '').slice(0, 200) } }).eq('id', r.id);
    if (String(r.token_chiave).startsWith('tg_token_presenze')) {
      await registraConsegna(db, (r.persone || []).map(String),
        { payload: r.payload, tabella: r.tabella, rif: r.rif, tipo: r.tipo, bot: r.token_chiave === 'tg_token_presenze_dip' ? 'dip' : 'admin' },
        { ok: !!risposta.ok, via: 'telegram', motivo: 'push non mostrata sul telefono entro ' + Math.round(ATTESA_MS / 60000) + ' minuti',
          message_id: risposta?.result?.message_id ?? null,
          telegram_date: risposta?.result?.date ? new Date(risposta.result.date * 1000).toISOString() : null,
          errore: risposta.ok ? null : String(risposta.description || '').slice(0, 200) });
      // 29/12: la push può essere comparsa proprio mentre partiva il Telegram
      try { await togliTelegramDoppio(db, String(r.id)); } catch (_e) { /* resta il messaggio */ }
    }
  }
  return { ok: true, controllate: (righe || []).length, inviati, saltati };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Solo POST' }, 405);

  const db = createClient(URL_SB, SERVICE);

  let body: any = {};
  try { body = await req.json(); } catch { /* vuoto */ }

  // 07/10: il telefono conferma di aver MOSTRATO la notifica (chiamato da sw.js,
  // senza utente: basta il codice casuale e monouso arrivato con la push)
  if (body && body.azione === 'mostrata') {
    const ack = String(body.ack || '');
    if (/^[0-9a-f-]{36}$/i.test(ack)) {
      await db.from('notifiche_attesa').update({ confermata_il: new Date().toISOString() }).eq('id', ack).is('confermata_il', null);
    }
    return json({ ok: true });
  }

  // 01/12: misura della consegna (chiamata da sw.js, senza utente: vale il codice
  // casuale arrivato con la push; non conferma nulla e non ferma Telegram)
  if (body && body.azione === 'ricevuta') {
    let r = { ok: false };
    try { r = await misuraRicevuta(db, body); } catch (_e) { /* solo misura */ }
    return json(r, r.ok ? 200 : 503);
  }

  // 29/12: registro della prova (chiamata dall'app sul telefono in prova: vale il suo codice)
  if (body && body.azione === 'diario') {
    let r: any = { ok: false };
    try { r = await diarioTelefono(db, body); } catch (_e) { /* solo registro */ }
    return json(r);
  }

  const S0 = await segreti(db);
  const chiaveSistema = req.headers.get('x-sistema-secret') || '';
  const isSistema = !!S0.sistema_secret && chiaveSistema === S0.sistema_secret;

  // 07/10: controllo automatico (cron) del piano B
  if (body && body.azione === 'piano_b') {
    if (!isSistema) return json({ error: 'Non autorizzato' }, 403);
    return json(await pianoB(db));
  }

  let user: any = null;
  if (!isSistema) {
    const auth = req.headers.get('Authorization') || '';
    const asUser = createClient(URL_SB, ANON, { global: { headers: { Authorization: auth } } });
    const { data: { user: u } } = await asUser.auth.getUser();
    if (!u) return json({ error: 'Non autenticato' }, 401);
    user = u;
  }

  // 1-bis. MODO COMPATIBILE con il vecchio proxy di Presenze: {bot, payload}.
  if (body && body.payload && body.bot) {
    if (!isSistema) {
      const { data: pp } = await db.from('presenze_profili').select('id,eliminato').eq('id', user.id).maybeSingle();
      let puo = !!pp && pp.eliminato !== true;
      if (!puo) {
        const { data: ca } = await db.from('ceraldi_accessi').select('stato').eq('id', user.id).maybeSingle();
        puo = !!ca && ca.stato === 'attivo';
      }
      if (!puo) return json({ ok: false, description: 'Accesso non attivo' }, 403);
    }
    const S = await segreti(db);
    const tokenChiave = body.bot === 'dip' ? 'tg_token_presenze_dip' : 'tg_token_presenze_admin';
    const token = S[tokenChiave];
    const chat = String(body.payload.chat_id || '');
    let ammesso = !!chat && chat === String(S.tg_chat || '');
    let proprietari: string[] = [];
    if (chat) {
      const { data: pc } = await db.from('presenze_profili').select('id,eliminato,ruolo').eq('telegram_chat_id', chat);
      // 19/12: il bot admin scrive solo agli admin
      const validi = (pc || []).filter((r: any) => r.eliminato !== true && (body.bot === 'dip' || r.ruolo === 'admin'));
      proprietari = validi.map((r: any) => r.id);
      if (validi.length || (body.bot === 'dip' && (pc || []).length)) ammesso = true;
    }
    if (!ammesso) return json({ ok: false, description: 'destinatario non ammesso' }, 200);
    if (!isSistema && body.bot === 'dip' && !(await puoScrivereA(db, String(user.id), proprietari.map(String)))) {
      return json({ ok: false, description: 'non puoi scrivere a questa persona' }, 403);
    }

    // 30/11: stesso avviso alla stessa chat entro 60 secondi → doppione, non parte
    if (!(await impronta(db, ['tg', body.bot, chat, String(body.payload.text || '')].join('|')))) {
      return json({ ok: true, via: 'nessuna', doppione: true });
    }

    // 19/12: da qui in poi (push, Telegram, riserva, registro) esiste solo il testo senza dati riservati
    if (!TESTO_INTERO(body)) body.payload = { ...body.payload, text: soloIndispensabile(String(body.payload.text || '')) };

    let pushEsito: any = null;
    const ackId = crypto.randomUUID();
    // 06/11: la riga d'attesa si crea PRIMA di spedire la push: un telefono veloce
    // può confermare prima che la spedizione finisca, e la conferma va registrata.
    const attesaCreata = !!token && proprietari.length > 0 && body.push !== false;
    // 30/11: Telegram di riserva solo se il telefono di queste persone non conferma
    const riserva = attesaCreata ? await riservaNecessaria(db, proprietari.map(String), TOKEN_PRESENZE, body.tabella ? String(body.tabella) : null) : true;
    if (attesaCreata) await mettiInAttesa(db, ackId, proprietari, tokenChiave, body.payload, body, riserva);
    if (proprietari.length && body.push !== false) {
      try {
        const t = daTelegram(body.payload.text || '');
        const ack: Record<string, string> = {}; proprietari.forEach((p) => { ack[String(p)] = ackId; });
        pushEsito = await inviaPush(db, S, proprietari, 'presenze', t.titolo, t.testo, t.link, null, token ? ack : null, riserva);
      } catch (_e) { pushEsito = { errore: true }; }
    }
    if (tuttiRaggiunti(pushEsito, proprietari)) {
      const raggiunti = proprietari.filter((p) => pushEsito.raggiunti.has(String(p)));
      await registraConsegna(db, raggiunti, body,
        { ok: true, via: 'push', push: { inviate: pushEsito.inviate, fallite: pushEsito.fallite }, consegnato_il: new Date().toISOString() });
      return json({ ok: true, via: 'push', riserva, push: pushEsito });
    }
    // nessuna push consegnata: si toglie la riga d'attesa e Telegram parte subito
    if (attesaCreata) await db.from('notifiche_attesa').delete().eq('id', ackId);
    let risposta: any = { ok: false, description: 'token mancante' };
    if (token) {
      try {
        const r = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body.payload),
        });
        risposta = await r.json();
      } catch (_e) {
        risposta = { ok: false, description: 'Telegram non raggiungibile' };
      }
    }
    if (pushEsito) risposta.push = pushEsito;
    risposta.via = 'telegram';
    await registraConsegna(db, proprietari, body, {
      ok: !!risposta.ok, via: 'telegram',
      message_id: risposta?.result?.message_id ?? null,
      telegram_date: risposta?.result?.date ? new Date(risposta.result.date * 1000).toISOString() : null,
      errore: risposta.ok ? null : String(risposta.description || '').slice(0, 200),
    });
    return json(risposta);
  }

  // 2. Notifiche generiche.
  let isAdmin = false;
  let soloVersoAdmin = isSistema;
  if (!isSistema) {
    const { data: chi } = await db.from('ceraldi_accessi')
      .select('id,ruolo,stato,nome').eq('id', user.id).maybeSingle();
    if (chi && chi.stato === 'attivo') {
      isAdmin = chi.ruolo === 'admin';
    } else {
      const { data: dip } = await db.from('presenze_profili')
        .select('id').eq('id', user.id).eq('attivo', true).maybeSingle();
      if (!dip) return json({ error: 'Accesso non attivo' }, 403);
      soloVersoAdmin = true;
    }
  }

  const titolo = String(body.titolo || '').slice(0, 120);
  if (!titolo) return json({ error: 'Serve un titolo' }, 400);
  const testo = String(body.testo || '').slice(0, 900);
  const link = body.link ? String(body.link).slice(0, 400) : null;
  const app = String(body.app || 'fatture').slice(0, 24);
  const tipo = body.tipo ? String(body.tipo).slice(0, 40) : null;
  const dati = body.dati && typeof body.dati === 'object' ? body.dati : null;
  // 30/11: a cosa si riferisce l'avviso (serve a non mandare la riserva se non serve più).
  // Le app Ordini/Richieste mandano il numero della richiesta in dati.richiesta.
  const rifTabella = body.tabella ? String(body.tabella).slice(0, 60)
    : (dati && dati.richiesta != null ? 'ceraldi_richieste_storico' : null);
  const rifId = body.rif != null ? String(body.rif).slice(0, 80)
    : (dati && dati.richiesta != null ? String(dati.richiesta).slice(0, 80) : null);

  let a = body.a ?? 'admin';
  if (Array.isArray(a) && !isAdmin) a = 'admin';
  if (soloVersoAdmin && !(a === 'io' && !isSistema)) a = 'admin';
  const soloAdmin = a === 'admin';

  let utenti: string[] = [];
  if (soloAdmin) {
    const { data: adm } = await db.from('ceraldi_accessi')
      .select('id,permessi').eq('ruolo', 'admin').eq('stato', 'attivo');
    // 06/11: solo gli admin con il permesso su QUELL'app (la stessa regola con cui
    // l'app mostra loro i dati), non tutti gli admin
    utenti = (adm || [])
      .filter((r: any) => !APP_CON_PERMESSI.includes(app) || !!(r.permessi && r.permessi[app] && r.permessi[app] !== 'nessuno'))
      .map((r: any) => r.id);
  } else if (a === 'io') {
    utenti = [user.id];
  } else if (Array.isArray(a)) {
    utenti = a.filter((x: any) => typeof x === 'string').slice(0, 60);
  }

  // 30/11: stesso avviso agli stessi destinatari entro 60 secondi → doppione, non parte
  if (!(await impronta(db, ['gen', app, [...utenti].sort().join(','), titolo, testo, link || ''].join('|')))) {
    return json({ ok: true, notifiche: 0, doppione: true });
  }

  const righe = soloAdmin
    ? [{ app, tipo, titolo, testo, link, dati, destinatario: null, solo_admin: true }]
    : utenti.map((u) => ({ app, tipo, titolo, testo, link, dati, destinatario: u, solo_admin: false }));
  let idNotifica: number | null = null;
  if (righe.length) {
    const { data: ins } = await db.from('notifiche').insert(righe).select('id');
    if (ins && ins.length) idNotifica = ins[0].id;
  }

  const esito: any = { ok: true, notifiche: righe.length, push: { inviate: 0, fallite: 0, spente: 0 }, telegram: null };

  // 06/11: Telegram solo con un bot che appartiene all'app (Fatture non ne ha uno suo)
  let telegramRichiesto: string | null = body.telegram ? String(body.telegram) : null;
  if (telegramRichiesto && !(BOT_PER_APP[app] || []).includes(telegramRichiesto)) {
    esito.telegram = 'non consentito: il bot "' + telegramRichiesto + '" non appartiene all\'app "' + app + '"';
    telegramRichiesto = null;
  }

  // 07/10: se è chiesto anche Telegram, si sa già a chi appartiene la chat
  // (serve per il codice di conferma della push e il piano B)
  let tgChat = '', tgToken = '', tgProprietari: string[] = [];
  const ackId = crypto.randomUUID();
  if (telegramRichiesto) {
    const S = await segreti(db);
    tgToken = S['tg_token_' + telegramRichiesto] || '';
    tgChat = String((!soloVersoAdmin && body.tg_chat) || S.tg_chat || '');
    if (tgChat) {
      const { data: pc } = await db.from('presenze_profili').select('id').eq('telegram_chat_id', tgChat);
      tgProprietari = (pc || []).map((r: any) => String(r.id));
    }
    // 06/11: la chat deve essere di uno dei destinatari autorizzati di questo avviso
    if (!tgProprietari.some((p) => utenti.includes(p))) {
      esito.telegram = 'non inviato: la chat Telegram non appartiene a un destinatario autorizzato';
      telegramRichiesto = null; tgChat = ''; tgToken = ''; tgProprietari = [];
    }
  }
  const msg = titolo + (testo ? '\n' + testo : '') + (link ? '\n' + link : '');

  // 06/11: la riga d'attesa si crea PRIMA di spedire la push (vedi NOVITÀ 06/11, punto 1)
  const attesaCreata = !!(telegramRichiesto && tgToken && tgChat && tgProprietari.length && utenti.length && body.push !== false);
  // 30/11: Telegram di riserva solo se il telefono di queste persone non conferma
  const riserva = attesaCreata ? await riservaNecessaria(db, tgProprietari, ['tg_token_' + telegramRichiesto], rifTabella) : true;
  if (attesaCreata) await mettiInAttesa(db, ackId, tgProprietari, 'tg_token_' + telegramRichiesto,
    { chat_id: tgChat, text: msg, disable_web_page_preview: true }, { tipo, tabella: rifTabella, rif: rifId }, riserva);

  if (utenti.length && body.push !== false) {
    const S = await segreti(db);
    const ack: Record<string, string> = {}; tgProprietari.forEach((p) => { ack[p] = ackId; });
    esito.push = await inviaPush(db, S, utenti, app, titolo, testo, link, idNotifica, tgToken && tgProprietari.length ? ack : null, riserva);
  }

  if (telegramRichiesto) {
    const giaAvvisato = !!tgChat && tuttiRaggiunti(esito.push, tgProprietari);
    if (giaAvvisato) {
      esito.telegram = riserva
        ? 'in attesa: parte se la push non compare entro ' + Math.round(ATTESA_MS / 60000) + ' minuti'
        : 'non serve: il telefono conferma le notifiche';
    } else if (tgToken && tgChat) {
      // nessuna push consegnata: si toglie la riga d'attesa e Telegram parte subito
      if (attesaCreata) await db.from('notifiche_attesa').delete().eq('id', ackId);
      try {
        const r = await fetch('https://api.telegram.org/bot' + tgToken + '/sendMessage', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ chat_id: tgChat, text: msg, disable_web_page_preview: true }),
        });
        const j = await r.json();
        esito.telegram = j.ok ? 'ok' : (j.description || 'errore');
      } catch (e) { esito.telegram = 'non raggiungibile'; }
    } else {
      esito.telegram = 'token mancante';
    }
  }

  if (idNotifica) await db.from('notifiche').update({ consegna: esito }).eq('id', idNotifica);
  return json(esito);
});
