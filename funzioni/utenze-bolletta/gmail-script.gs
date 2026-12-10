/* ════════════════════════════════════════════════════════════════════════
   CERALDI — Leggi bollette e fatture da Gmail (Google Apps Script)
   Versione 2026-12-10. Da installare UNA volta nell'account ceraldigroupsrl@gmail.com
   (se c'è già uno script, sostituisci tutto il testo con questo).

   Cosa fa:
   · BOLLETTE: cerca le email con PDF dei fornitori di luce, gas e acqua (e
     quelle con «bolletta» nell'oggetto) e le manda all'app (Utenze).
     Etichetta: «Ceraldi/Bolletta letta».
   · FATTURE: cerca le email con un PDF allegato degli ultimi 60 giorni e le
     manda all'app (Fiscale → Fatture estere e autofatture), che decide da sola
     se è una fattura, se è già nel registro o se è un doppione.
     Etichetta: «Ceraldi/Fattura letta».
   · Alla fine segnala all'app che ha girato: se un giorno non gira, l'app
     te lo dice.
   Non cancella e non sposta nulla.

   Gira da solo: le fatture ogni mattina, le bollette il 20 di ogni mese.
   Il pulsante «Leggi adesso» nell'app fa partire tutte e due subito.
   ════════════════════════════════════════════════════════════════════════ */

const URL_APP = 'https://qaqqptpprmfjlolordaq.supabase.co/functions/v1/utenze-bolletta';
const URL_FATTURE = 'https://qaqqptpprmfjlolordaq.supabase.co/functions/v1/fatture-gmail';
const VERSIONE = '2026-12-10';
const CHIAVE = 'INCOLLA_QUI_LA_CHIAVE';   // la trovi in app: Utenze → Leggi da Gmail → «Copia la chiave»
const ETICHETTA = 'Ceraldi/Bolletta letta';
const RICERCA = 'has:attachment filename:pdf newer_than:400d -label:"' + ETICHETTA + '" ' +
  '(from:enel.it OR from:enel.com OR from:abc.napoli.it OR from:eniplenitude.com OR subject:bolletta OR subject:"nuova bolletta")';

function leggiBollette() {
  const et = GmailApp.getUserLabelByName(ETICHETTA) || GmailApp.createLabel(ETICHETTA);
  const conti = { email: 0, pdf: 0, archiviate: 0, da_confermare: 0, scartate: 0, gia: 0, errori: 0 };
  const inizio = Date.now();
  const discussioni = GmailApp.search(RICERCA, 0, 40);
  for (const d of discussioni) {
    if (Date.now() - inizio > 4.5 * 60 * 1000) break;          // limite di tempo di Google: il resto al giro dopo
    let tuttoOk = true;
    for (const m of d.getMessages()) {
      const pdf = m.getAttachments({ includeInlineImages: false }).filter(a => /pdf$/i.test(a.getContentType()) || /\.pdf$/i.test(a.getName()));
      if (!pdf.length) continue;
      conti.email++;
      for (const a of pdf) {
        conti.pdf++;
        try {
          const r = UrlFetchApp.fetch(URL_APP, {
            method: 'post', contentType: 'application/json', muteHttpExceptions: true,
            headers: { 'x-utenze-token': CHIAVE },
            payload: JSON.stringify({
              azione: 'ricevi', nome_file: a.getName(), pdf_base64: Utilities.base64Encode(a.getBytes()),
              email: { id: m.getId(), mittente: m.getFrom(), oggetto: m.getSubject(), data: m.getDate().toISOString() }
            })
          });
          const j = JSON.parse(r.getContentText() || '{}');
          if (r.getResponseCode() !== 200 || j.errore) { conti.errori++; tuttoOk = false; continue; }
          if (j.esito === 'archiviata') conti.archiviate++;
          else if (j.esito === 'da confermare') conti.da_confermare++;
          else if (j.esito === 'già presente' || j.esito === 'già ricevuta') conti.gia++;
          else conti.scartate++;
        } catch (e) { conti.errori++; tuttoOk = false; }
      }
    }
    if (tuttoOk) d.addLabel(et);                                // se qualcosa è andato storto la si riprova la volta dopo
  }
  return conti;
}

const ETICHETTA_F = 'Ceraldi/Fattura letta';
const RICERCA_F = 'has:attachment filename:pdf newer_than:60d -in:sent -label:"' + ETICHETTA_F + '" -label:"' + ETICHETTA + '" ' +
  '-from:enel.it -from:enel.com -from:abc.napoli.it -from:eniplenitude.com';

function leggiFatture() {
  const et = GmailApp.getUserLabelByName(ETICHETTA_F) || GmailApp.createLabel(ETICHETTA_F);
  const conti = { email: 0, pdf: 0, nuove: 0, gia: 0, scartate: 0, errori: 0 };
  const inizio = Date.now();
  const discussioni = GmailApp.search(RICERCA_F, 0, 40);
  for (const d of discussioni) {
    if (Date.now() - inizio > 4.5 * 60 * 1000) break;          // limite di tempo di Google: il resto al giro dopo
    let tuttoOk = true;
    for (const m of d.getMessages()) {
      const pdf = m.getAttachments({ includeInlineImages: false }).filter(a => /pdf$/i.test(a.getContentType()) || /\.pdf$/i.test(a.getName()));
      if (!pdf.length) continue;
      conti.email++;
      for (const a of pdf) {
        conti.pdf++;
        try {
          const r = UrlFetchApp.fetch(URL_FATTURE, {
            method: 'post', contentType: 'application/json', muteHttpExceptions: true,
            headers: { 'x-utenze-token': CHIAVE },
            payload: JSON.stringify({
              azione: 'ricevi', nome_file: a.getName(), pdf_base64: Utilities.base64Encode(a.getBytes()),
              email: { id: m.getId(), mittente: m.getFrom(), oggetto: m.getSubject(), data: m.getDate().toISOString() }
            })
          });
          const j = JSON.parse(r.getContentText() || '{}');
          if (r.getResponseCode() !== 200 || j.errore) { conti.errori++; tuttoOk = false; continue; }
          if (j.esito === 'già ricevuta' || j.esito === 'gia_in_registro') conti.gia++;
          else if (j.esito === 'scartata' || j.esito === 'ignorata') conti.scartate++;
          else conti.nuove++;
        } catch (e) { conti.errori++; tuttoOk = false; }
      }
    }
    if (tuttoOk) d.addLabel(et);                                // se qualcosa è andato storto la si riprova la volta dopo
  }
  segnalaGiro(conti);
  return conti;
}

// Dice all'app che lo script ha girato (anche se non ha trovato niente)
function segnalaGiro(conti) {
  try {
    UrlFetchApp.fetch(URL_FATTURE, { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { 'x-utenze-token': CHIAVE }, payload: JSON.stringify({ azione: 'giro', conti: conti, versione: VERSIONE }) });
  } catch (e) { /* la prossima volta */ }
}

// «Leggi adesso» premuto nell'app: l'app chiama questo indirizzo con la chiave
function doGet(e) {
  if (!e || !e.parameter || e.parameter.chiave !== CHIAVE) return risposta({ errore: 'Non autorizzato' });
  try {
    const b = leggiBollette();
    let f = null; try { f = leggiFatture(); } catch (err) { f = { errore: String(err && err.message || err) }; }
    return risposta({ ok: true, ...b, fatture: f });
  }
  catch (err) { return risposta({ errore: String(err && err.message || err) }); }
}
function risposta(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

// Da eseguire UNA volta dopo aver incollato la chiave: toglie i vecchi attivatori (anche doppi), mette
// la lettura delle fatture ogni mattina e quella delle bollette il 20 di ogni mese, e fa subito un giro.
function installa() {
  ScriptApp.getProjectTriggers().filter(t => ['leggiBollette', 'leggiFatture', 'leggiTutto'].indexOf(t.getHandlerFunction()) >= 0).forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('leggiBollette').timeBased().onMonthDay(20).atHour(7).create();
  ScriptApp.newTrigger('leggiFatture').timeBased().everyDays(1).atHour(7).create();
  Logger.log(JSON.stringify({ bollette: leggiBollette(), fatture: leggiFatture() }));
}
