// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: orange; icon-glyph: file-invoice;

// FATTURE ARUBA v3 - 02/01/2027
// Legge le fatture ricevute dal pannello Aruba e le deposita in Ceraldi Fatture,
// in "Fatture da Aruba" (in cima al Registro). NON scrive nel registro.
// Nome consigliato in Scriptable: Fatture Aruba. Se ne usi un altro va bene: lo comunica lui all'app.
// Si copia dall'app, che lo fa anche partire. Qui dentro non ci sono password ne' chiavi
// segrete: utente, password e chiave di deposito stanno nel portachiavi dell'iPhone.
// Controllo di quadratura: Aruba dice quante fatture ha per ogni anno. Se quelle censite sono di meno,
// lo script scorre tutto l'elenco finche' non le trova, qualunque data abbiano.
// Quando si puo' leggere lo decide il database: al massimo due volte al giorno da solo.

const PANNELLO = 'https://fatturazioneelettronica.aruba.it/';
const HOST_PANNELLO = 'fatturazioneelettronica.aruba.it';
const HOST_ACCESSO = 'loginfatturazione.aruba.it';
const K_UTENTE = 'ceraldi_aruba_utente';
const K_PASSWORD = 'ceraldi_aruba_password';
const K_CHIAVE = 'ceraldi_aruba_chiave';
const SB = 'https://qaqqptpprmfjlolordaq.supabase.co/rest/v1/rpc/';
const SB_PUBBLICA = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFhcXFwdHBwcm1mamxvbG9yZGFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU4NDQ3MDgsImV4cCI6MjA5MTQyMDcwOH0.kTnxsNY3tua_ya4LCB8-vkVdQ1QBPGtLL7Gfg121d1o';
const PER_PAGINA = 100;   // la stessa misura che usa il pannello di Aruba
const MASSIMO = 150;      // fatture scaricate in una lettura: il resto alla prossima

const wv = new WebView();
const inizio = Date.now();
const davanti = config.runsInApp;   // falso se parte da un'automazione, senza nessuno davanti

// ---------- Aiuti ----------

function annota(testo) {
  const riga = Math.round((Date.now() - inizio) / 1000) + 's  ' + testo;
  console.log(riga);
}

// Toglie dagli errori gli indirizzi completi: possono contenere codici di sessione.
function pulisci(e) {
  return String((e && e.message) || e).replace(/https?:\/\/\S+/g, '[indirizzo]').slice(0, 300);
}

const timer = new Set();
function attendi(ms) {
  return new Promise(function (ok) {
    const t = Timer.schedule(ms, false, function () { timer.delete(t); ok(); });
    timer.add(t);
  });
}

// Avvia il caricamento senza restarne ostaggio: su alcune pagine iOS non segnala mai la fine.
function apriPannello() {
  let esito = 'in corso';
  wv.loadURL(PANNELLO).then(function () { esito = 'finito'; }, function (e) { esito = 'errore: ' + pulisci(e); });
  return function () { return esito; };
}

// Una singola domanda alla pagina, con risposta immediata e tempo massimo.
async function chiedi(codice, tempoMax) {
  return await Promise.race([
    wv.evaluateJavaScript(codice, false),
    attendi(tempoMax).then(function () { throw new Error('la pagina non risponde'); })
  ]);
}

// Esegue codice nella pagina. Il codice DEVE chiamare fine(valore) oppure errore(motivo).
// La pagina tiene da parte la risposta e lo script passa a ritirarla: cosi' una
// pagina che cambia o si ricarica non puo' bloccarlo.
let contatore = 0;
async function nellaPagina(corpo, tempoMax) {
  const k = '"r' + (++contatore) + '"';
  const limite = Date.now() + (tempoMax || 8000);
  let r = await chiedi(
    '(function(){var C=window.__ceraldi=window.__ceraldi||{};C[' + k + ']="";' +
    'function fine(v){if(!C[' + k + '])C[' + k + ']=JSON.stringify({ok:true,v:v===undefined?null:v});}' +
    'function errore(e){if(!C[' + k + '])C[' + k + ']=JSON.stringify({ok:false,e:String((e&&e.message)||e)});}' +
    'try{(function(){' + corpo + '})();}catch(e){errore(e);}return C[' + k + '];})()', 6000);
  while (!r) {
    if (Date.now() > limite) throw new Error('nessuna risposta dalla pagina');
    await attendi(400);
    r = await chiedi('String((window.__ceraldi||{})[' + k + ']||"")', 6000);
  }
  try { await chiedi('delete window.__ceraldi[' + k + '];1', 6000); } catch (e) {}
  const x = JSON.parse(r);
  if (!x.ok) throw new Error(x.e);
  return x.v;
}

async function messaggio(titolo, testo, pulsanti, annulla) {
  const a = new Alert();
  a.title = titolo;
  a.message = testo;
  pulsanti.forEach(function (p) { a.addAction(p); });
  if (annulla) a.addCancelAction(annulla);
  return await a.presentAlert();
}

// ---------- Dove siamo ----------
// 'dentro'  = pannello pronto, utente riconosciuto
// 'accesso' = pagina con utente e password
// 'altro'   = caricamento, oppure una pagina che deve vedere una persona
// Ogni cambiamento finisce nel resoconto, errori compresi: niente si perde in silenzio.
let ultimaVista = '', controlli = 0;
async function dove() {
  let d = 'altro', vista;
  controlli++;
  try {
    const s = await nellaPagina(
      'var h=location.host,g=window.FepaGlobalData;' +
      'var pronto=!!(window.Ext&&window.FepaApp&&FepaApp.store&&FepaApp.store.fatturaRicevutaSingolo);' +
      'var s={h:h,p:location.hash.split("/")[0].slice(0,40),ext:!!window.Ext,pronto:pronto,utente:!!(g&&g.loggedUserName),' +
      '  modulo:!!(document.getElementById("kc-form-login")&&document.getElementById("password")&&document.getElementById("accedi"))};' +
      // Striscia in basso: solo nel pannello o in una pagina inattesa, mai su quella di accesso.
      'if(h&&h!==' + JSON.stringify(HOST_ACCESSO) + '&&document.body){var b=document.getElementById("ceraldi-striscia");' +
      '  if(!b){b=document.createElement("div");b.id="ceraldi-striscia";' +
      '   b.style.cssText="position:fixed;left:0;right:0;bottom:0;z-index:2147483646;background:#222;color:#fff;font:14px -apple-system,sans-serif;padding:10px 12px 26px;text-align:center;pointer-events:none";' +
      '   document.documentElement.appendChild(b);}' +
      '  b.textContent="Fatture Aruba - ' + controlli + ' - "+(h!==' + JSON.stringify(HOST_PANNELLO) + '?"questa non e\' la pagina delle fatture":!pronto?"attendo il pannello":!s.utente?"attendo l\'accesso":"entrato, leggo le fatture...");}' +
      'fine(s);', 6000);
    if (s.h === HOST_PANNELLO && s.pronto && s.utente) d = 'dentro';
    else if (s.h === HOST_ACCESSO && s.modulo) d = 'accesso';
    vista = d + ' | ' + (s.h || 'pagina vuota') + ' ' + s.p + ' | ext ' + (s.ext ? 'si' : 'no') +
      ', pannello ' + (s.pronto ? 'si' : 'no') + ', utente ' + (s.utente ? 'si' : 'no');
  } catch (e) {
    vista = 'errore | ' + pulisci(e);
  }
  if (vista !== ultimaVista) {
    ultimaVista = vista;
    annota('[controllo ' + controlli + '] ' + vista);
  }
  return d;
}

async function aspettaDove(stati, secondi) {
  const limite = Date.now() + secondi * 1000;
  let d = 'altro';
  while (Date.now() < limite) {
    d = await dove();
    if (stati.indexOf(d) >= 0) return d;
    await attendi(700);
  }
  return d;
}

// ---------- Accesso ----------

// La pagina resta aperta davanti a te e intanto lo script controlla se sei entrato.
// Appena sei dentro legge tutto e scrive sulla pagina che puoi chiuderla.
async function entraAMano(perche, lettura) {
  if (!davanti) return null;
  for (let giro = 0; giro < 3; giro++) {
    const r = await messaggio('Entra in Aruba', perche +
      '\n\n1. Accedi come fai sempre.\n2. In basso compare una striscia nera: dice cosa sta facendo lo script.\n3. Chiudi quando vedi il riquadro arancione. Se dopo un minuto non arriva, chiudi lo stesso.',
      ['Apri Aruba'], 'Annulla');
    if (r === -1) return null;

    let chiusa = false;
    const pagina = wv.present(true).then(function () { chiusa = true; }, function (e) {
      chiusa = true;
      annota('Pagina chiusa con errore: ' + pulisci(e));
    });
    const limite = Date.now() + 5 * 60 * 1000;
    let dentro = false;
    while (!chiusa && !dentro && Date.now() < limite) {
      dentro = (await dove()) === 'dentro';
      if (!dentro) await attendi(1000);
    }

    if (dentro) {
      annota('Accesso fatto a mano: riuscito');
      let esito = null, guasto = null;
      try { esito = await lettura(); } catch (e) { guasto = e; }
      await avvisoInPagina(guasto ? 'Lettura non riuscita. Ora chiudi questa pagina.' : 'Fatto. Ora chiudi questa pagina.');
      await pagina;
      if (guasto) throw guasto;
      return esito;
    }

    await pagina;
    if (await aspettaDove(['dentro'], 15) === 'dentro') {
      annota('Accesso fatto a mano: riuscito (pagina gia\' chiusa)');
      return await lettura();
    }
    annota('Pagina chiusa senza accesso riconosciuto, controlli fatti: ' + controlli);
    perche = 'Non risulti ancora entrato. Puoi riprovare oppure toccare Annulla.';
  }
  return null;
}

async function avvisoInPagina(testo) {
  try {
    await nellaPagina(
      'var d=document.createElement("div");d.id="ceraldi-avviso";d.textContent=' + JSON.stringify(testo) + ';' +
      'd.style.cssText="position:fixed;left:16px;right:16px;top:35%;z-index:2147483647;background:#c46a00;color:#fff;' +
      'font:600 22px -apple-system,sans-serif;text-align:center;padding:28px 18px;border-radius:16px";' +
      'document.documentElement.appendChild(d);fine(true);', 4000);
  } catch (e) {}
}

async function entraConPassword(lettura) {
  const utente = Keychain.get(K_UTENTE);
  const password = Keychain.get(K_PASSWORD);

  // La pagina prepara da sola alcuni campi: le lascio qualche secondo.
  for (let i = 0; i < 10; i++) {
    let pronta = false;
    try {
      pronta = await nellaPagina(
        'var f=document.getElementById("fp-fingerprint");fine(!f||!!f.value);', 3000);
    } catch (e) {}
    if (pronta) break;
    await attendi(700);
  }

  // La password si scrive solo se la pagina e' davvero quella di accesso di Aruba.
  await nellaPagina(
    'if(location.protocol!=="https:"||location.host!==' + JSON.stringify(HOST_ACCESSO) + ')' +
    '{errore("pagina di accesso non riconosciuta");return;}' +
    'document.getElementById("username").value=' + JSON.stringify(utente) + ';' +
    'document.getElementById("password").value=' + JSON.stringify(password) + ';' +
    'setTimeout(function(){document.getElementById("accedi").click();},300);' +
    'fine(true);');
  annota('Utente e password inseriti una volta');

  await attendi(2500);
  if (await aspettaDove(['dentro'], 35) === 'dentro') {
    annota('Accesso automatico: riuscito');
    return await lettura();
  }
  // Un solo tentativo: password errata, codice o "Non sono un robot" spettano a te.
  annota('Accesso automatico: NON riuscito, passo a mano');
  return await entraAMano('Aruba chiede un passaggio che devi fare tu: un codice, una conferma oppure la password non e\' stata accettata.', lettura);
}

// ---------- Ceraldi Fatture ----------

async function ceraldi(funzione, dati) {
  const q = new Request(SB + funzione);
  q.method = 'POST';
  q.timeoutInterval = 40;
  q.headers = { 'Content-Type': 'application/json', apikey: SB_PUBBLICA, Authorization: 'Bearer ' + SB_PUBBLICA,
    'x-aruba-chiave': Keychain.get(K_CHIAVE) };
  q.body = JSON.stringify(dati);
  const t = await q.loadString();
  const s = q.response.statusCode;
  let j = null;
  try { j = t ? JSON.parse(t) : null; } catch (e) {}
  if (s < 200 || s >= 300) throw new Error('Ceraldi Fatture: ' + ((j && j.message) || 'risposta ' + s));
  return j;
}

// L'app mette la chiave negli appunti: la prendo una volta e pulisco gli appunti.
function prendiChiave() {
  const t = String(Pasteboard.paste() || '').trim();
  if (!/^[0-9a-f]{64}$/.test(t)) return false;
  Keychain.set(K_CHIAVE, t);
  Pasteboard.copy('');
  return true;
}

async function chiediPassword() {
  const a = new Alert();
  a.title = 'Accesso ad Aruba';
  a.message = 'Restano nel portachiavi di questo iPhone. Nessun altro li vede, nemmeno Ceraldi Fatture.';
  a.addTextField('Utente Aruba', '');
  a.addSecureTextField('Password', '');
  a.addAction('Salva');
  a.addCancelAction('Annulla');
  if (await a.presentAlert() === -1) return false;
  const u = a.textFieldValue(0).trim(), p = a.textFieldValue(1);
  if (!u || !p) {
    await messaggio('Manca qualcosa', 'Servono sia l\'utente sia la password.', ['Ho capito']);
    return false;
  }
  Keychain.set(K_UTENTE, u);
  Keychain.set(K_PASSWORD, p);
  return true;
}

// ---------- Lettura ----------
// Usa l'elenco e lo scarico del pannello stesso, dalla fattura ricevuta per ultima.

async function leggiElenco(anno, pagina) {
  return await nellaPagina(
    'var S=FepaApp.store.fatturaRicevutaSingolo.FatturaRicevutaSingoloListServerPagination;' +
    'var s=new S({pageSize:' + PER_PAGINA + '});s.currentPage=' + pagina + ';' +
    's.setRequestModel({get:function(k){return k==="annoFiscale"?' + anno + ':undefined;}});' +
    's.setCallBackFunction(function(righe,op,ok){' +
    '  if(!ok){errore("elenco ' + anno + ' non disponibile");return;}' +
    '  function g(d){return d?d.getFullYear()+"-"+("0"+(d.getMonth()+1)).slice(-2)+"-"+("0"+d.getDate()).slice(-2):"";}' +
    '  fine({totale:s.getTotalCount(),righe:righe.map(function(r){var t=r.get("totaleDocumento");return{' +
    '    id:r.get("idFattura")||"",pos:Number(r.get("posizione"))||0,file:r.get("sdiFileName")||"",numero:String(r.get("numero")||""),' +
    '    fornitore:r.get("mittente")||"",data:g(r.get("data")),ricezione:g(r.get("dataRicezione")),tipo:String(r.get("tipo")||""),' +
    '    importo:t===null||t===undefined?"":String(t)};})});' +
    '});s.load();', 40000);
}

// Un intoppo momentaneo non deve fermare il controllo: si riprova una volta.
async function conUnRitentativo(fa) {
  try { return await fa(); } catch (e) { annota('Riprovo: ' + pulisci(e)); await attendi(2500); return await fa(); }
}

// Censisce le fatture di un anno. Si ferma appena i conti tornano; se non tornano arriva in fondo all'elenco.
// Restituisce quante ne dichiara Aruba e quante non si sono trovate.
async function censisci(permesso, a) {
  let viste = 0;
  for (let p = 1; p <= 300; p++) {
    const e = await conUnRitentativo(function () { return leggiElenco(a.anno, p); });
    const censite = await conUnRitentativo(function () {
      return ceraldi('aruba_censisci', { p_lettura: permesso.lettura, p_anno: a.anno, p_totale: e.totale, p_righe: e.righe });
    });
    viste += e.righe.length;
    annota('Anno ' + a.anno + ', pagina ' + p + ': Aruba ' + e.totale + ', censite ' + censite);
    if (!e.righe.length || viste >= e.totale) {
      const mancano = await conUnRitentativo(function () { return ceraldi('aruba_scansione_fine', { p_lettura: permesso.lettura, p_anno: a.anno }); });
      return { anno: a.anno, totale: e.totale, mancano: mancano };
    }
    if (!a.completa && censite >= e.totale) return { anno: a.anno, totale: e.totale, mancano: 0 };
    await attendi(400);
  }
  throw new Error('elenco ' + a.anno + ' troppo lungo');
}

async function leggiXml(f) {
  return await nellaPagina(
    'var s=new FepaApp.store.fatturaRicevuta.FatturaRicevutaDownloadXml();' +
    's.load(' + JSON.stringify(f.id) + ',' + f.anno + ',function(r,op,ok){' +
    ' try{' +
    '  if(!ok||!r||!r.get("content")){errore("file XML non disponibile");return;}' +
    '  var b=atob(r.get("content")),u=new Uint8Array(b.length);' +
    '  for(var i=0;i<b.length;i++)u[i]=b.charCodeAt(i);' +
    '  var m=/encoding=["\\\']([^"\\\']+)/i.exec(b.slice(0,200));' +
    '  var t;try{t=new TextDecoder(m?m[1]:"utf-8").decode(u);}catch(e){t=new TextDecoder("utf-8").decode(u);}' +
    '  t=t.replace(/^\\uFEFF/,"");' +
    '  var x=new DOMParser().parseFromString(t,"text/xml");' +
    '  if(x.getElementsByTagName("parsererror").length){errore("file XML non leggibile");return;}' +
    '  function gruppo(n){return x.getElementsByTagNameNS("*",n)[0];}' +
    '  function uno(p,n){var e=p&&p.getElementsByTagNameNS("*",n)[0];return e?e.textContent.trim():"";}' +
    '  var d=gruppo("DatiGeneraliDocumento"),c=gruppo("CedentePrestatore");' +
    '  fine({xml:t,nome:r.get("contentFileName")||"",piva:uno(c,"IdCodice"),' +
    '    numero:uno(d,"Numero"),data:uno(d,"Data").slice(0,10),tipo:uno(d,"TipoDocumento"),importo:uno(d,"ImportoTotaleDocumento")});' +
    ' }catch(e){errore(e);}' +
    '});', 40000);
}

async function leggiEDeposita(permesso) {
  const e = { trovate: 0, nuove: 0, presenti: 0, errori: 0, restano: 0, introvabili: 0, motivo: '', conti: [] };
  for (const a of permesso.anni) {
    const c = await censisci(permesso, a);
    e.conti.push(c);
    e.trovate += c.totale;
    e.introvabili += c.mancano;
  }
  // Dalla piu' recente: se ci si ferma a meta', le ultime arrivate ci sono gia' e il resto si riprende dopo.
  const daFare = (await ceraldi('aruba_da_scaricare', { p_lettura: permesso.lettura, p_massimo: 500 })).map(function (r) {
    return { id: r.aruba_id, anno: r.anno, numero: r.numero, fornitore: r.fornitore, ricezione: r.ricezione, importo: r.importo };
  });
  annota('Su Aruba ' + e.trovate + ', da scaricare ' + daFare.length);
  let giro = daFare.slice(0, MASSIMO), fermo = false;
  // Due passate: quelle non lette al primo giro si riprovano una volta alla fine.
  for (let passata = 1; passata <= 2 && giro.length && !fermo; passata++) {
    const nonLette = [];
    let diFila = 0;
    if (passata === 2) { annota('Riprovo ' + giro.length + ' non lette'); await attendi(3000); }
    for (const f of giro) {
      if (fermo) { nonLette.push(f); continue; }
      try {
        const x = await leggiXml(f);
        const esito = await ceraldi('aruba_deposita', { p_lettura: permesso.lettura, p_doc: {
          id: f.id, fornitore: f.fornitore || '', ricezione: f.ricezione || '', piva: x.piva, numero: x.numero, data: x.data,
          tipo: x.tipo, importo: x.importo !== '' ? x.importo : (f.importo === null || f.importo === undefined ? '' : String(f.importo)),
          nome: x.nome, xml: x.xml } });
        if (esito === 'depositata') e.nuove++; else e.presenti++;
        diFila = 0;
      } catch (err) {
        nonLette.push(f);
        e.motivo = pulisci(err);
        annota('Non letta: ' + f.numero + ' - ' + e.motivo);
        if (++diFila >= 3) fermo = true;
      }
      await attendi(250);
    }
    giro = nonLette;
  }
  e.errori = giro.length;
  e.restano = Math.max(0, daFare.length - MASSIMO);
  return e;
}

function gg(d) { return d ? d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) : '-'; }

// ---------- Avvio ----------

const PERCHE_NO = {
  in_corso: 'Un\'altra lettura e\' gia\' in corso.',
  fatte_oggi: 'Le due letture di oggi sono gia\' state fatte.',
  recente: 'L\'ultima lettura e\' recente.',
  errore_recente: 'L\'ultima lettura non e\' riuscita da poco: si riprova piu\' tardi.',
  accesso: 'Aruba ha chiesto un tuo intervento. Fai partire la lettura da Ceraldi Fatture con "Leggi adesso".',
  troppi_tentativi: 'Per oggi i tentativi sono finiti.'
};

async function lettura(forza) {
  const permesso = await ceraldi('aruba_inizia', { p_dispositivo: Device.name(), p_forza: forza, p_script: Script.name() });
  if (!permesso.parti) return { titolo: 'Niente da fare', testo: PERCHE_NO[permesso.motivo] || 'Lettura non necessaria ora.' };

  let e = null, guasto = '', accesso = true;
  const lavoro = async function () { accesso = false; return await leggiEDeposita(permesso); };
  try {
    apriPannello();
    const d = await aspettaDove(['dentro', 'accesso'], 60);
    if (d === 'dentro') e = await lavoro();
    else if (d === 'accesso') e = await entraConPassword(lavoro);
    else if (davanti) e = await entraAMano('La pagina di Aruba non risponde mentre e\' nascosta: la apro davanti a te.', lavoro);
    else { accesso = false; guasto = 'Aruba non risponde'; }
  } catch (err) {
    accesso = false;
    guasto = pulisci(err);
  }

  let esito, nota;
  const daRiprendere = e ? e.errori + e.restano + e.introvabili : 0;
  const quante = daRiprendere === 1 ? 'resta 1 fattura da leggere' : 'restano ' + daRiprendere + ' fatture da leggere';
  if (e && !e.errori && !e.introvabili) { esito = 'riuscita'; nota = e.restano ? quante : null; }
  else if (e) { esito = 'errore'; nota = quante + (e.introvabili ? ' (Aruba ne conta ' + e.introvabili + ' in piu\' di quelle in elenco)' : ' (' + e.motivo + ')'); }
  else { esito = accesso ? 'accesso' : 'errore'; nota = guasto || 'accesso non completato'; }
  await ceraldi('aruba_fine', { p_lettura: permesso.lettura, p_esito: esito, p_trovate: e ? e.trovate : null, p_messaggio: nota });
  annota('Esito: ' + esito + (nota ? ', ' + nota : ''));

  const torna = '\n\nTorna in Ceraldi Fatture.';
  if (!e) return { titolo: 'Lettura non riuscita', testo: nota + torna };
  return {
    titolo: e.nuove === 0 ? (daRiprendere ? 'Lettura non completa' : 'Nessuna fattura nuova') : e.nuove === 1 ? '1 fattura nuova' : e.nuove + ' fatture nuove',
    testo: (daRiprendere ? '' : 'Controllate tutte le ' + e.trovate + ' fatture su Aruba: il conto torna. ') + (e.presenti ? 'Gia\' nel registro: ' + e.presenti + '. ' : '') + (nota ? 'Attenzione: ' + nota + '. Tocca di nuovo "Leggi adesso" per continuare.' : '') + torna
  };
}

async function avvia() {
  const p = args.queryParameters || {};
  const comandato = p.auto || p.forza || p.collega;
  let forza = !!(p.forza || p.collega);

  if (p.collega || !Keychain.contains(K_CHIAVE)) {
    const presa = davanti && prendiChiave();
    if (!presa && !Keychain.contains(K_CHIAVE)) {
      if (davanti) await messaggio('Da collegare', 'Apri Ceraldi Fatture, vai nel Registro, apri "Fatture da Aruba" e tocca "Leggi Aruba da questo iPhone", poi "Collega e fai la prima lettura".\n\nSe l\'iPhone chiede di incollare, scegli Consenti.', ['Ho capito']);
      return;
    }
  }
  const salvata = function () { return Keychain.contains(K_UTENTE) && Keychain.contains(K_PASSWORD); };

  if (davanti && !comandato) {
    const s = await messaggio('Fatture Aruba', 'Legge le fatture ricevute e le mette in arrivo in Ceraldi Fatture.',
      ['Leggi adesso', 'Cambia utente o password', 'Scollega questo iPhone'], 'Annulla');
    if (s === -1) return;
    if (s === 1) { if (!(await chiediPassword())) return; }
    if (s === 2) {
      [K_UTENTE, K_PASSWORD, K_CHIAVE].forEach(function (k) { if (Keychain.contains(k)) Keychain.remove(k); });
      await messaggio('Fatto', 'Utente, password e chiave cancellati da questo iPhone.', ['OK']);
      return;
    }
    forza = true;
  }
  if (!salvata() && !(davanti && await chiediPassword())) return;

  let r;
  try { r = await lettura(forza); }
  catch (e) { r = { titolo: 'Lettura non riuscita', testo: pulisci(e) + '\n\nTorna in Ceraldi Fatture e riprova piu\' tardi.' }; }
  if (davanti) await messaggio(r.titolo, r.testo, ['OK']);
}

await avvia();
Script.complete();
