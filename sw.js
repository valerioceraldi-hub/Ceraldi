/* ══════════════════════════════════════════════════════════════════
   Service worker delle app Ceraldi — 20/09/2026 (aggiornato 05/10, 07/10, 05/11, 01/12 e 29/12/2026)
   Serve SOLO alle notifiche push: non mette niente in cache, così
   l'app aggiornata su GitHub arriva sempre fresca senza sorprese.
   Vive nella cartella del sito, quindi vale per tutte e quattro le app.
   ══════════════════════════════════════════════════════════════════ */
self.addEventListener('install', function (e) { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

// 29/12/2026 — formato nuovo di Apple (per ora solo iPhone in prova): l'avviso lo
// mostra direttamente il telefono, anche se questo servizio non parte. Qui NON si
// deve mostrare niente (sarebbe un doppione): si dice solo al server che è arrivato.
function avvisoDelTelefono(e) {
  var n = e.notification || e.proposedNotification;
  return n && n.data && n.data.mis ? n.data : null;
}
// Gli avvisi di Presenze presenti adesso nel centro notifiche (solo i codici, nessun testo)
function avvisiPresenti(reg) {
  if (!reg.getNotifications) return Promise.resolve([]);
  return reg.getNotifications().then(function (l) {
    return l.map(function (n) { return n.data && n.data.mis; }).filter(Boolean);
  }).catch(function () { return []; });
}
self.addEventListener('message', function (e) {
  if (!e.data || !e.ports || !e.ports[0]) return;
  if (e.data.tipo === 'ceraldi-versione') e.ports[0].postMessage({ sw: SW_VERSIONE });
});

self.addEventListener('push', function (e) {
  var nuovo = avvisoDelTelefono(e);
  if (nuovo) {
    var perm = 'granted';
    try { if (self.Notification && self.Notification.permission) perm = self.Notification.permission; } catch (err) {}
    e.waitUntil(Promise.all([
      perm === 'granted' ? confermaMostrata(nuovo.ack) : Promise.resolve(),
      misuraConsegna(nuovo.mis, 'arrivo', perm).then(function () { return avvisiPresenti(self.registration); })
        .then(function (viste) { return viste.length ? misuraConsegna(nuovo.mis, 'elenco', perm, null, viste) : null; })
    ]));
    return;
  }
  var d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { titolo: 'Ceraldi', testo: e.data ? e.data.text() : '' }; }
  var titolo = d.titolo || 'Ceraldi';
  var app = d.app || 'fatture';
  // 05/11/2026: la conferma al server parte SUBITO, insieme alla notifica, e
  // non più dopo. Con tanti avvisi di fila il telefono a volte chiudeva il
  // service worker prima che la conferma partisse: il server credeva la push
  // non arrivata e mandava anche Telegram (doppio avviso). Si conferma solo
  // se il telefono ha il permesso di mostrare notifiche.
  var permesso = 'granted';
  try { if (self.Notification && self.Notification.permission) permesso = self.Notification.permission; } catch (err) {}
  var conferma = permesso === 'granted' ? confermaMostrata(d.ack) : Promise.resolve();
  var mostra = self.registration.showNotification(titolo, {
    body: d.testo || '',
    icon: 'icon-' + app + '-192.png',
    badge: 'icon-' + app + '-192.png',
    tag: d.tag || ('ceraldi-' + app + '-' + (d.id || Date.now())),
    renotify: false,
    data: { link: d.link || '', app: app, id: d.id || null, ack: d.ack || null, mis: d.mis || null }
  });
  // 01/12/2026 — sola misura: il telefono dice che la push è ARRIVATA e poi
  // se è stata MOSTRATA. Non cambia niente di quello che succede sopra.
  var arrivo = misuraConsegna(d.mis, 'arrivo', permesso);
  var esito = mostra.then(function () { return misuraConsegna(d.mis, 'mostrata', permesso); },
    function (err) { return misuraConsegna(d.mis, 'errore', permesso, String((err && (err.name + ': ' + err.message)) || err)); });
  e.waitUntil(Promise.all([mostra.catch(function () {}), conferma, arrivo, esito]));
});

// 07/10/2026: appena la notifica è sul telefono lo dice al server, così il
// messaggio Telegram di riserva NON parte. Se la notifica non compare
// (notifiche spente, app tolta…) la conferma non arriva e dopo 2 minuti
// il server manda il messaggio su Telegram.
var SB_URL_SW = 'https://qaqqptpprmfjlolordaq.supabase.co';
var SB_ANON_SW = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InFhcXFwdHBwcm1mamxvbG9yZGFxIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU4NDQ3MDgsImV4cCI6MjA5MTQyMDcwOH0.kTnxsNY3tua_ya4LCB8-vkVdQ1QBPGtLL7Gfg121d1o';
function confermaMostrata(ack) {
  if (!ack) return Promise.resolve();
  // 26/10: se la prima conferma non parte (rete lenta, tante notifiche insieme) si riprova fino a 3 volte
  var prova = function (n) {
    return fetch(SB_URL_SW + '/functions/v1/notifica', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json', apikey: SB_ANON_SW, Authorization: 'Bearer ' + SB_ANON_SW },
      body: JSON.stringify({ azione: 'mostrata', ack: ack })
    }).then(function (r) { if (!r.ok) throw new Error('ack ' + r.status); }).catch(function () {
      if (n >= 3) return;
      return new Promise(function (ok) { setTimeout(ok, n * 2500); }).then(function () { return prova(n + 1); });
    });
  };
  return prova(1);
}

var SW_VERSIONE = '29/12/2026';
function misuraConsegna(mis, fase, permesso, errore, viste) {
  if (!mis) return Promise.resolve();
  var prova = function (n) {
    return fetch(SB_URL_SW + '/functions/v1/notifica', {
      method: 'POST', keepalive: true,
      headers: { 'Content-Type': 'application/json', apikey: SB_ANON_SW, Authorization: 'Bearer ' + SB_ANON_SW },
      body: JSON.stringify({ azione: 'ricevuta', mis: mis, fase: fase, permesso: permesso, errore: errore || null, sw: SW_VERSIONE, viste: viste || undefined })
    }).then(function (r) { if (!r.ok) throw new Error('misura ' + r.status); }).catch(function () {
      if (n >= 3) return;
      return new Promise(function (ok) { setTimeout(ok, n * 2500); }).then(function () { return prova(n + 1); });
    });
  };
  return prova(1);
}

self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var dati = e.notification.data || {};
  e.waitUntil(confermaMostrata(dati.ack)); // 26/10: toccarla vale come conferma anche se la prima non era arrivata
  var pagina = dati.link || ({
    fatture: 'Primanota.html', presenze: 'ceraldi_presenze.html',
    ordini: 'ceraldi_ordini.html', richieste: 'ceraldi_richieste.html'
  }[dati.app] || './');
  // 05/10/2026: prima, con l'app già aperta, la notifica la portava solo in
  // primo piano e il collegamento (es. #richieste) andava perso: si restava
  // sulla prima pagina. Ora il collegamento viene passato all'app aperta,
  // che apre la sezione giusta. Se l'app non risponde (versione vecchia),
  // per Presenze si ricarica direttamente sul collegamento.
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (lista) {
    var file = pagina.split('/').pop().split('#')[0].split('?')[0];
    for (var i = 0; i < lista.length; i++) {
      var c = lista[i];
      if (file && c.url.indexOf(file) >= 0 && 'focus' in c) {
        return c.focus().then(function (cl) {
          cl = cl || c;
          if (!dati.link) return cl;
          return avvisaApp(cl, dati.link).then(function (ok) {
            if (!ok && dati.app === 'presenze' && 'navigate' in cl) return cl.navigate(dati.link).catch(function () {});
            return cl;
          });
        }).catch(function () { return self.clients.openWindow(pagina); });
      }
    }
    return self.clients.openWindow(pagina);
  }));
});

// Manda il collegamento all'app aperta e aspetta (al massimo 1,5 s) che
// risponda "ricevuto". Le app che non lo gestiscono semplicemente non
// rispondono: per loro non cambia nulla.
function avvisaApp(client, link) {
  return new Promise(function (ok) {
    var fatto = false;
    try {
      var canale = new MessageChannel();
      canale.port1.onmessage = function () { if (!fatto) { fatto = true; ok(true); } };
      client.postMessage({ tipo: 'ceraldi-notifica', link: link }, [canale.port2]);
    } catch (err) { ok(false); return; }
    setTimeout(function () { if (!fatto) { fatto = true; ok(false); } }, 1500);
  });
}
