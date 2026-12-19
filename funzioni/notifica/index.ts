// @ts-nocheck
// ══════════════════════════════════════════════════════════════════════
// CENTRALINA NOTIFICHE — Ceraldi (20/09/2026, aggiornata 23/09, 26/09, 06/10, 07/10, 20/10, 05/11, 30/11, 05/12 e 18/12/2026)
//
// Un solo punto da cui esce OGNI avviso delle app Ceraldi. Scrive la
// notifica nella tabella `notifiche` e prova a consegnarla con push web
// (VAPID) e Telegram (token dalla cassaforte `app_segreti`).
// Regole di sicurezza, chiamate di sistema (x-sistema-secret), modo
// compatibile di Presenze {bot,payload}, push prima di Telegram ("una sola
// notifica"): invariati rispetto alla versione del 23/09.
//
// NOVITÀ 26/09 (Presenze 2.2 — RICEVUTA DI CONSEGNA): ogni messaggio del
// blocco 1-bis destinato a un profilo di Presenze viene scritto nel REGISTRO
// LEGALE dal server: via usata (push o Telegram), esito, numero e data del
// messaggio restituiti da Telegram, testo. Se il chiamante indica tabella e
// riferimento (es. un avviso), la consegna compare nello stato "consegnato".
//
// NOVITÀ 06/10 (solo la scelta del telefono/app a cui consegnare la push):
// - Ordini e Richieste sono "gemelle": se la persona non ha attivato gli
//   avvisi nell'app giusta, si prova prima la gemella e solo dopo Fatture
//   e Presenze (prima una richiesta finiva subito in Fatture).
// - Se la push arriva tramite un'altra app, il titolo dice da quale app
//   viene (es. "Ordini · Richiesta da …"), così non si confonde.
//
// NOVITÀ 07/10 — PIANO B AFFIDABILE: prima Telegram partiva solo se
// Apple/Google rifiutavano la push. Se la accettavano ma il telefono non
// la mostrava (notifiche spente, app tolta dalla Home…) non arrivava
// niente. Ora ogni push porta un codice "ack": il telefono (sw.js) lo
// rimanda appena MOSTRA la notifica. Se entro il tempo di attesa non torna,
// il controllo automatico (cron ogni minuto → azione "piano_b") manda il
// messaggio Telegram che era stato messo da parte in `notifiche_attesa`.
//
// NOVITÀ 20/10 (Valerio: "le notifiche degli ordini devono arrivare solo in
// Ceraldi Ordini e, toccandole, aprire la sezione giusta"): le notifiche
// dell'app Ordini si consegnano SOLO alle iscrizioni dell'app Ordini, mai
// ripiegando su Richieste, Fatture o Presenze (da un'altra app il tocco non
// può aprire Ordini). Chi non ha attivato gli avvisi in Ordini la ritrova
// comunque in Ordini e, se previsto, riceve il Telegram di riserva.
//
// NOVITÀ 05/11 — MAI PIÙ PUSH + TELEGRAM INSIEME. Il 05/11 alcuni hanno
// ricevuto lo stesso avviso due volte. Cause trovate nei dati:
//  a) Android mette in pausa il telefono inattivo e le push a priorità
//     "normale" arrivavano anche dopo ore → intanto era già partito Telegram.
//     Ora le push partono a priorità ALTA (arrivano subito anche in pausa).
//  b) La push restava valida 24 ore: se arrivava dopo il Telegram di
//     riserva, la persona le vedeva entrambe. Ora, quando esiste un Telegram
//     di riserva, la push SCADE prima che il Telegram parta (PUSH_TTL_RISERVA):
//     o arriva in tempo (e Telegram non parte), o non arriva più (e arriva
//     solo Telegram). Le notifiche senza Telegram di riserva restano 24 ore.
//  c) Attesa portata da 2 a 3 minuti, per lasciare al telefono il tempo di
//     confermare anche quando arrivano molti avvisi di fila.
//
// NOVITÀ 06/11 — SEPARAZIONE TRA LE APP E FINE DEI DOPPIONI (4 correzioni):
//  1) GARA DI TEMPI (causa vera dei doppioni): la riga d'attesa su cui il
//     telefono scrive "ho ricevuto" si creava DOPO aver spedito tutte le
//     push. Un telefono veloce confermava prima che la riga esistesse, la
//     conferma andava persa e dopo 3 minuti partiva anche Telegram. Ora la
//     riga si crea PRIMA di spedire la push; se nessuna push viene
//     consegnata la riga si toglie e Telegram parte subito.
//  2) Ogni avviso arriva SOLO tramite la sua app: niente più ripiego su
//     un'altra app (un avviso di Fatture compariva dentro Presenze sui
//     telefoni di chi aveva solo Presenze). Unica eccezione voluta:
//     Richieste → Ordini (gemelle).
//  3) Telegram solo con un bot che appartiene all'app (BOT_PER_APP): Fatture
//     non ha un bot suo e quindi non usa più il bot di Presenze. Inoltre la
//     chat Telegram deve essere di un destinatario autorizzato.
//  4) Gli avvisi "per admin" arrivano solo agli admin che hanno il permesso
//     su QUELL'app (campo permessi di ceraldi_accessi), non a tutti gli admin.
//
// NOVITÀ 30/11 — DOPPIONI ANCORA PRESENTI (Valerio: "troppe notifiche doppie
// sia su app che su Telegram"). Cause trovate nei dati dal 23/11:
//  a) la conferma del telefono a volte arriva tardi (anche dopo un'ora) o non
//     arriva mai, anche se la notifica è comparsa: dopo 3 minuti partiva
//     Telegram e la persona riceveva tutti e due (19 casi certi su 69).
//  b) l'app chiamava due volte la centralina per lo stesso avviso (doppio
//     tocco su "Invia cedolini" il 25/11): due notifiche identiche.
//  c) il Telegram di riserva partiva anche per una richiesta già annullata.
// Correzioni:
//  1) IMPRONTA: lo stesso avviso alla stessa persona entro 60 secondi si
//     scarta (funzione notifiche_impronta_nuova, tabella notifiche_impronte).
//  2) TELEGRAM DI RISERVA SOLO A CHI NE HA BISOGNO: chi ha confermato almeno
//     una delle ultime 3 notifiche di quell'app riceve SOLO la push (valida 24
//     ore, nessun Telegram dopo 3 minuti). Chi ne ha 3 di fila senza conferma
//     torna ad avere il Telegram di riserva, finché il telefono non conferma
//     di nuovo. Chi non ha le notifiche attive riceve Telegram subito, come
//     prima. Eccezione voluta: le timbrature mancanti hanno SEMPRE il
//     Telegram di riserva (SEMPRE_RISERVA).
//     La riga d'attesa si crea comunque (colonna riserva = false): serve a
//     sapere se il telefono conferma.
//  3) Prima di mandare un Telegram di riserva per una richiesta di Ordini si
//     controlla che sia ancora da evadere: se annullata o già presa, non parte.
// NOVITÀ 01/12 — SOLA MISURA, nessun cambio di comportamento: per ogni push
// spedita a ogni iscrizione si annota in `notifiche_misure` quando è partita,
// cosa ha risposto Apple/Google, quando il telefono l'ha ricevuta e se l'ha
// mostrata (azione "ricevuta", chiamata da sw.js). Mai il testo del messaggio.
// Se la misura non si può scrivere, la notifica parte comunque come prima.
//     05/12: la stessa misura serve a riconoscere i telefoni che non ricevono più
//     (iscrizione «morta» che Apple/Google accettano ma il telefono scarta): la
//     funzione push_valuta_sospette() li segna e l'app li rinnova da sola.
//
// NOVITÀ 19/12/2026 — UN TELEFONO, UNA APP e DATI RISERVATI FUORI DALLE NOTIFICHE:
//  1) l'app di un'iscrizione non cambia più da sola (trigger push_app_fissa nel database);
//  2) niente invii alle iscrizioni «sospette» se la persona ha un telefono buono o un Telegram
//     di riserva: se ha solo quelle, Telegram parte subito invece che dopo 3-4 minuti;
//  3) malattie, note, importi e IBAN interi non escono più nelle notifiche di Presenze (soloIndispensabile);
//  4) chi non è admin scrive solo agli admin, a se stesso o al collega di un suo cambio turno (puoScrivereA);
//     il bot admin scrive solo a chi è admin; il permesso «nessuno» vale come nessun permesso.
// ══════════════════════════════════════════════════════════════════════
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
  for (const [i, s] of scelte.entries()) {
    const altraApp = (s.app || 'fatture') !== app && NOMI_APP[app];
    const codiceAck = ack ? (ack[String(s.utente)] || null) : null;
    const carico = JSON.stringify({ titolo: altraApp ? (NOMI_APP[app] + ' · ' + titolo).slice(0, 120) : titolo, testo, link, app, id, ack: codiceAck, mis: misure[i] });
    try {
      const spedita: any = await webPush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        carico,
        // 05/11: priorità alta sempre; scadenza breve se c'è il Telegram di riserva
        { TTL: codiceAck && riserva ? PUSH_TTL_RISERVA : PUSH_TTL_NORMALE, urgency: 'high' },
      );
      (risposte[spedita?.statusCode || 201] ||= []).push(misure[i]);
      esito.inviate++;
      raggiunti.add(String(s.utente));
      await db.from('push_iscrizioni').update({ ultimo_ok: new Date().toISOString(), errori: 0 }).eq('id', s.id);
    } catch (e: any) {
      const code = e?.statusCode || 0;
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
    await db.from('notifiche_attesa').update({ esito: { ok: !!risposta.ok, message_id: risposta?.result?.message_id ?? null, errore: risposta.ok ? null : String(risposta.description || '').slice(0, 200) } }).eq('id', r.id);
    if (String(r.token_chiave).startsWith('tg_token_presenze')) {
      await registraConsegna(db, (r.persone || []).map(String),
        { payload: r.payload, tabella: r.tabella, rif: r.rif, tipo: r.tipo, bot: r.token_chiave === 'tg_token_presenze_dip' ? 'dip' : 'admin' },
        { ok: !!risposta.ok, via: 'telegram', motivo: 'push non mostrata sul telefono entro ' + Math.round(ATTESA_MS / 60000) + ' minuti',
          message_id: risposta?.result?.message_id ?? null,
          telegram_date: risposta?.result?.date ? new Date(risposta.result.date * 1000).toISOString() : null,
          errore: risposta.ok ? null : String(risposta.description || '').slice(0, 200) });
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
