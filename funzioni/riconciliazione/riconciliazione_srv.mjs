/* RICONCILIAZIONE — motore unico (07/10/2026; 18/12/2026: 13ª, 14ª e TFR fuori dai cedolini). Parte stipendi del file src/riconciliazione_core.js (stesso codice delle app).
   11/10/2026 (Valerio): lo stipendio di un mese si paga dal 25 di quel mese al 25 del mese dopo.
   Un bonifico non va mai su un cedolino il cui periodo di pagamento non è ancora iniziato
   (es. bonifico del 4 maggio → mai sul cedolino di maggio), e tra i mesi aperti vince
   quello di cui il bonifico cade nel periodo di pagamento. */
var RC_SOGLIA_AUTO = 85, RC_SOGLIA_PROPOSTA = 60, RC_TOLL = 1, RC_GIORNO_PAGA = 25;
var RC_MESI = { GENNAIO: 1, GEN: 1, FEBBRAIO: 2, FEB: 2, MARZO: 3, MAR: 3, APRILE: 4, APR: 4, MAGGIO: 5, MAG: 5,
  GIUGNO: 6, GIU: 6, LUGLIO: 7, LUG: 7, AGOSTO: 8, AGO: 8, SETTEMBRE: 9, SET: 9, SETT: 9, OTTOBRE: 10, OTT: 10,
  NOVEMBRE: 11, NOV: 11, DICEMBRE: 12, DIC: 12 };
var RC_NOMI_MESE = ['', 'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];

function rcR2(n){ return Math.round((+n || 0) * 100) / 100; }
function rcNorm(s){
  return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase()
    .replace(/[’'`]/g, '').replace(/[^A-Z0-9]+/g, ' ').trim();
}
function rcTok(s){ var t = rcNorm(s); return t ? t.split(' ') : []; }
function rcMeseNum(a, m){ return a * 12 + (m - 1); }
function rcDaMeseNum(n){ return { anno: Math.floor(n / 12), mese: (n % 12) + 1 }; }
function rcMeseDi(data){ return rcMeseNum(+data.slice(0, 4), +data.slice(5, 7)); }
function rcEtMese(a, m){ return RC_NOMI_MESE[m] + ' ' + a; }
function rcLivello(p){ return p >= RC_SOGLIA_AUTO ? 'auto' : p >= RC_SOGLIA_PROPOSTA ? 'proposta' : 'manuale'; }
function rcEur(n){ var v = rcR2(n); return '€ ' + v.toLocaleString('it-IT', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }); }
// il periodo di pagamento del cedolino è già iniziato alla data del bonifico?
function rcPagabile(pa, data){ var n = rcMeseDi(data), g = +data.slice(8, 10); return pa.n < n || (pa.n === n && g >= RC_GIORNO_PAGA); }
// il bonifico cade proprio nel periodo di pagamento del cedolino (dal 25 del mese al 25 del mese dopo)?
function rcInFinestra(pa, data){ var n = rcMeseDi(data), g = +data.slice(8, 10); return (pa.n === n && g >= RC_GIORNO_PAGA) || (pa.n === n - 1 && g <= RC_GIORNO_PAGA); }
// mese di competenza «naturale» di un bonifico senza mese in causale
function rcMeseCompetenza(data){ var n = rcMeseDi(data); return +data.slice(8, 10) >= RC_GIORNO_PAGA ? n : n - 1; }
function rcPeriodoTxt(pa){ var d = rcDaMeseNum(pa.n + 1); return 'pagato nel periodo dello stipendio di ' + rcEtMese(pa.anno, pa.mese) + ' (25 ' + RC_NOMI_MESE[pa.mese] + ' – 25 ' + RC_NOMI_MESE[d.mese] + ')'; }

function rcRif(desc){ var m = /RIF\.? ?(MB[0-9A-Z]{2}[0-9]{8})/.exec(desc || ''); return m ? m[1] : null; }
function rcLeggi(m){
  var d = String(m.desc || ''), imp = +m.imp || 0, o = {
    id: m.id, data: String(m.data).slice(0, 10), imp: imp, abs: rcR2(Math.abs(imp)), uscita: imp < 0,
    banca: m.banca || '', desc: d, benef: '', causale: '', iban: null, cf: null, rif: rcRif(d),
    commissione: false, distinta: false, bonifico: false, mesi: [], parole: {}
  };
  var x;
  if(/ADD\.SPE/.test(d) || /^COMM\.? ?SU BONIFICI/i.test(d)) o.commissione = true;
  if((x = /BON\.DA\s+(.*)$/.exec(d))){
    var pz = x[1].split(/\s+-\s+/);
    o.bonifico = true; o.benef = pz[0]; o.causale = pz.length > 1 ? pz.slice(1).join(' - ') : x[1];
  } else if((x = /FAVORE\s+(.*?)(?:\s+-\s+ADD\.(?:TOT|SPE)(?:\s+-\s+(.*))?)?$/.exec(d))){
    o.bonifico = true; o.benef = x[1] || ''; o.causale = x[2] || '';
  } else if((x = /^(.*?)\s+(IT\d\d[A-Z][0-9A-Z]{22})\s+—\s+(.*)$/.exec(d))){
    o.bonifico = true; o.benef = x[1]; o.iban = x[2]; o.causale = x[3];
  }
  if(!o.iban && (x = /\b(IT\d\d[A-Z][0-9A-Z]{22})\b/.exec(d))) o.iban = x[1];
  if((x = /\b([A-Z]{6}\d\d[A-Z]\d\d[A-Z]\d{3}[A-Z])\b/.exec(d.toUpperCase()))) o.cf = x[1];
  if(/BENEFICIARI VARI/i.test(o.benef)) { o.distinta = true; o.benef = ''; }
  var c = rcNorm(o.causale), t = c.split(' ');
  o.parole = {
    stipendio: /\b(STIP|STIPENDI|STIPENDIO|SALARIO|BUSTA|PAGA|RETRIBUZIONE|COMPENSO)\b/.test(c),
    acconto: /\b(ACC|ACCONTO|ANTICIPO)\b/.test(c),
    saldo: /\bSALDO\b/.test(c),
    tfr: /\bTFR\b|LIQUIDAZIONE/.test(c),
    tredicesima: /\b(13MA|13A|TREDICESIMA)\b/.test(c), quattordicesima: /\b(14MA|14A|QUATTORDICESIMA)\b/.test(c),
    finanziamento: /FINANZIAMENT|INFRUTTIFER/.test(c),
    rimborso: /\bRIMBORS/.test(c), spese: /\bSPESE\b/.test(c)
  };
  var annoMov = +o.data.slice(0, 4), meseMov = +o.data.slice(5, 7);
  for(var i = 0; i < t.length; i++){
    var mm = RC_MESI[t[i]];
    if(!mm) continue;
    if(mm === 3 && t[i] === 'MAR' && i > 0 && /^\d/.test(t[i - 1])) continue;
    var anno = /^20\d\d$/.test(t[i + 1] || '') ? +t[i + 1] : (mm > meseMov + 1 ? annoMov - 1 : annoMov);
    o.mesi.push({ anno: anno, mese: mm });
  }
  return o;
}

function rcIndicePersone(persone, ibanImparati){
  var idx = { lista: [], iban: {}, cf: {} };
  (persone || []).forEach(function(p){
    var forme = [[p.nome, p.cognome].join(' ')].concat(p.alias || []);
    var e = { p: p, forme: forme.map(function(f){ return rcTok(f).filter(function(w){ return w.length > 1; }); })
                                .filter(function(f){ return f.length >= 2; }),
              cognome: rcTok(p.cognome) };
    idx.lista.push(e);
    (p.iban || []).forEach(function(i){ if(i) idx.iban[rcNorm(i).replace(/ /g, '')] = e; });
    if(p.cf) idx.cf[rcNorm(p.cf)] = e;
  });
  Object.keys(ibanImparati || {}).forEach(function(i){
    var e = idx.lista.find(function(z){ return z.p.id === ibanImparati[i]; });
    if(e && !idx.iban[i]) idx.iban[i] = Object.assign({ imparato: true }, e);
  });
  return idx;
}
function rcContiene(tok, forma){ return forma.every(function(w){ return tok.indexOf(w) >= 0; }); }
function rcChi(lm, idx){
  var out = {};
  function add(e, s, mot){ var k = e.p.id; if(!out[k] || out[k].s < s) out[k] = { p: e.p, s: s, motivo: mot }; }
  if(lm.iban){ var e = idx.iban[lm.iban]; if(e) add(e, 100, e.imparato ? 'IBAN già usato per questa persona' : 'IBAN della persona'); }
  if(lm.cf){ var c = idx.cf[lm.cf]; if(c) add(c, 98, 'codice fiscale nella causale'); }
  var tb = rcTok(lm.benef), tc = rcTok(lm.causale);
  idx.lista.forEach(function(e){
    if(e.forme.some(function(f){ return rcContiene(tb, f); })) add(e, 95, 'nome e cognome nel beneficiario');
    else if(e.forme.some(function(f){ return rcContiene(tc, f); })) add(e, 90, 'nome e cognome nella causale');
  });
  var arr = Object.keys(out).map(function(k){ return out[k]; }).sort(function(a, b){ return b.s - a.s; });
  if(!arr.length){
    var cand = idx.lista.filter(function(e){ return e.cognome.length && rcContiene(tb.concat(tc), e.cognome); });
    if(cand.length === 1) arr.push({ p: cand[0].p, s: 75, motivo: 'cognome nella causale' });
  }
  return arr;
}

/* 27/12/2026: più cedolini nello stesso mese (stipendio + fine rapporto, conguaglio…). Il conto resta PER MESE:
   il mese dovuto è la somma dei netti e si chiude solo quando sono pagati tutti. Questa funzione dice, dentro il
   mese, quale busta è pagata e quanto resta. È la stessa, parola per parola, in ceraldi_presenze.html.
   buste: [{id, tipo, netto}] con lo stipendio per primo · pagamenti: [{id, ref, imp}] nell'ordine in cui arrivano.
   1. il pagamento con una busta indicata va lì; 2. se è uguale al centesimo a quanto resta di una busta, è quella;
   3. altrimenti copre le buste in ordine. Quello che avanza resta sulla prima (pagato in più). */
function rcRipartisciBuste(buste, pagamenti){
  var r2 = function(n){ return Math.round((+n || 0) * 100) / 100; };
  var out = (buste || []).map(function(b){ return { id: b.id, tipo: b.tipo, netto: r2(b.netto), pagato: 0, quote: [] }; });
  if(!out.length) return out;
  var metti = function(o, p, imp){ o.pagato = r2(o.pagato + imp); o.quote.push({ id: p.id, imp: r2(imp) }); };
  var liberi = [];
  (pagamenti || []).forEach(function(p){
    var o = p.ref && out.find(function(x){ return x.id === p.ref; });
    if(o) metti(o, p, p.imp); else liberi.push(p);
  });
  var resto = [];
  liberi.forEach(function(p){
    var o = out.find(function(x){ return x.netto - x.pagato > 0.005 && Math.abs(r2(x.netto - x.pagato) - r2(p.imp)) < 0.005; });
    if(o) metti(o, p, p.imp); else resto.push(p);
  });
  resto.forEach(function(p){
    var q = r2(p.imp);
    out.forEach(function(x){ var m = r2(Math.min(q, x.netto - x.pagato)); if(m > 0.005){ metti(x, p, m); q = r2(q - m); } });
    if(q > 0.005) metti(out[0], p, q);
  });
  return out;
}

function rcMotore(inp){
  var dal = inp.dal || '2026-01-01', al = inp.al || '2099-12-31', oggi = inp.oggi || new Date().toISOString().slice(0, 10);
  var meseDal = rcMeseDi(dal), meseOggi = rcMeseDi(oggi);
  var decisioni = [], anomalie = [];
  var pers = {}; (inp.persone || []).forEach(function(p){ pers[p.id] = p; });

  var regPerMov = {};
  (inp.registro || []).forEach(function(r){
    if(r.stato !== 'attivo' && r.stato !== 'proposto' && r.stato !== 'rifiutato') return;
    (regPerMov[r.mov] = regPerMov[r.mov] || []).push(r);
  });
  var movById = {}; (inp.movimenti || []).forEach(function(m){ movById[m.id] = m; });
  var ibanImp = {};
  (inp.registro || []).forEach(function(r){
    if(r.ambito !== 'stipendi' || r.stato !== 'attivo' || !r.persona) return;
    var m = movById[r.mov]; if(!m) return;
    var lm = rcLeggi(m); if(lm.iban) ibanImp[lm.iban] = r.persona;
  });
  var idx = rcIndicePersone(inp.persone, ibanImp);

  var partite = {}, partitePer = {};
  (inp.dovuti || []).forEach(function(d){
    if(rcMeseNum(d.anno, d.mese) < meseDal) return;
    var k = d.persona + '|' + d.anno + '|' + d.mese;
    var pa = partite[k] || (partite[k] = { k: k, persona: d.persona, anno: d.anno, mese: d.mese, n: rcMeseNum(d.anno, d.mese),
      tipo: d.tipo || 'cedolino', dare: 0, ref: d.id, avere: 0, proposto: 0, quote: [], buste: [] });
    pa.dare = rcR2(pa.dare + (+d.importo || 0));
    pa.buste.push({ id: d.id, tipo: d.busta || 'stipendio', netto: +d.importo || 0 });
    (partitePer[d.persona] = partitePer[d.persona] || []).indexOf(pa) < 0 && partitePer[d.persona].push(pa);
  });
  Object.keys(partitePer).forEach(function(p){ partitePer[p].sort(function(a, b){ return a.n - b.n; }); });
  function residuo(pa, conProposte){ return rcR2(pa.dare - pa.avere - (conProposte ? pa.proposto : 0)); }
  // buste del mese con quanto è già coperto (contando anche le proposte)
  function busteDi(pa){ return rcRipartisciBuste(pa.buste, pa.quote.map(function(d){ return { id: d.mov, ref: d.ref, imp: d.importo }; })); }
  // l'importo chiude il mese, oppure (se le buste sono più di una) chiude esattamente una di loro
  function combacia(pa, imp){
    if(Math.abs(residuo(pa, true) - imp) <= RC_TOLL) return true;
    return pa.buste.length > 1 && busteDi(pa).some(function(b){ return b.netto - b.pagato > RC_TOLL && Math.abs(b.netto - b.pagato - imp) <= RC_TOLL; });
  }
  // prima i mesi di cui il bonifico cade nel periodo di pagamento, poi gli altri dal più vecchio
  function perFinestra(lista, data){
    return lista.slice().sort(function(a, b){ return (rcInFinestra(b, data) - rcInFinestra(a, data)) || (a.n - b.n); });
  }

  var rifiutate = {};
  (inp.registro || []).forEach(function(r){ if(r.stato === 'rifiutato') rifiutate[[r.mov, r.persona || r.controparte || '', r.anno || '', r.mese || ''].join('|')] = true; });
  function decidi(d){
    // più buste nel mese: se l'importo chiude una di loro (e non il mese intero) si annota quale
    if(d.partita && d.azione === 'nuovo' && !d.ref && d.partita.buste.length > 1 && Math.abs(residuo(d.partita, true) - d.importo) > RC_TOLL){
      var una = busteDi(d.partita).filter(function(b){ return b.netto - b.pagato > RC_TOLL && Math.abs(b.netto - b.pagato - d.importo) <= RC_TOLL; });
      if(una.length === 1) d.ref = una[0].id;
    }
    d.livello = rcLivello(d.affidabilita);
    if(d.livello !== 'auto' && rifiutate[[d.mov, d.persona || d.controparte || '', d.anno || '', d.mese || ''].join('|')]){
      d.livello = 'manuale'; d.rifiutata = true; d.motivi = d.motivi.concat(['questa proposta l\'avevi già rifiutata']);
      decisioni.push(d); return d;
    }
    decisioni.push(d);
    if(d.partita){
      var pa = d.partita;
      if(d.azione === 'conferma' || d.livello === 'auto') pa.avere = rcR2(pa.avere + d.importo);
      else pa.proposto = rcR2(pa.proposto + d.importo);
      pa.quote.push(d);
    }
    return d;
  }

  var giaSpiegati = {}, senzaCedLeg = {};
  (inp.registro || []).forEach(function(r){
    if(r.stato !== 'attivo') return;
    if(r.ambito === 'fatture' || r.tipo === 'commissione') { giaSpiegati[r.mov] = true; return; }
    if(r.ambito !== 'stipendi') { giaSpiegati[r.mov] = true; return; }
    giaSpiegati[r.mov] = true;
    var pa = partite[r.persona + '|' + r.anno + '|' + r.mese];
    decidi({ azione: 'conferma', mov: r.mov, registro_id: r.id, persona: r.persona, controparte: r.controparte || null, origine: r.origine, tipo: r.tipo, anno: r.anno, mese: r.mese, ref: r.ref || undefined,
      importo: rcR2(r.imp), affidabilita: 100, motivi: ['collegamento già confermato'], partita: pa || null });
    if(!pa && (r.tipo === 'cedolino' || r.tipo === 'compenso_admin') && r.persona && rcMeseNum(r.anno, r.mese) >= meseDal){
      var sc = senzaCedLeg[r.persona] || (senzaCedLeg[r.persona] = { n: 0, imp: 0, mesi: {} });
      sc.n++; sc.imp = rcR2(sc.imp + r.imp); sc.mesi[rcEtMese(r.anno, r.mese)] = true;
    }
  });

  Object.keys(senzaCedLeg).forEach(function(pid){
    var e = senzaCedLeg[pid];
    anomalie.push({ tipo: 'pagamento_senza_cedolino', persona: pid, importo: e.imp,
      testo: e.n + ' pagamenti collegati a mesi senza cedolino (' + Object.keys(e.mesi).join(', ') + ', ' + rcEur(e.imp) + ')' });
  });

  var daFare = [];
  (inp.movimenti || []).forEach(function(m){
    var data = String(m.data).slice(0, 10);
    if(data < dal || data > al) return;
    if(giaSpiegati[m.id]) return;
    if((regPerMov[m.id] || []).some(function(r){ return r.stato === 'proposto' && r.origine !== 'auto'; })) return;
    var lm = rcLeggi(m);
    if(!lm.bonifico || lm.commissione) return;
    daFare.push(lm);
  });
  daFare.sort(function(a, b){ return a.data < b.data ? -1 : a.data > b.data ? 1 : (a.id < b.id ? -1 : 1); });

  var distinteSenzaNome = [], perPersona = {}, exDip = {}, storicoDistinte = {};
  (inp.movimenti || []).forEach(function(m){
    var lm = rcLeggi(m); if(!lm.distinta || !lm.uscita) return;
    var chi = rcChi(lm, idx), pid = chi[0] && chi[0].s >= 90 && (!chi[1] || chi[1].s < chi[0].s - 5) ? chi[0].p.id : null;
    if(!pid) (inp.registro || []).forEach(function(r){ if(r.mov === m.id && r.ambito === 'stipendi' && r.stato === 'attivo') pid = r.persona; });
    if(pid) storicoDistinte[pid] = (storicoDistinte[pid] || 0) + 1;
  });
  daFare.forEach(function(lm){
    var chi = rcChi(lm, idx), top = chi[0], secondo = chi[1];
    if(lm.uscita && top && secondo && secondo.s >= top.s - 5){
      if(lm.uscita) anomalie.push({ tipo: 'da_verificare', mov: lm.id, importo: lm.abs, data: lm.data,
        testo: 'il movimento può riferirsi a ' + top.p.nome + ' ' + top.p.cognome + ' o a ' + secondo.p.nome + ' ' + secondo.p.cognome });
      return;
    }
    var p = top && top.p;
    if(!lm.uscita){
      if(p && (p.tipo === 'admin' || p.tipo === 'socio' || p.tipo === 'altro')){
        var aff = lm.parole.finanziamento ? 96 : 70;
        decidi({ azione: 'nuovo', mov: lm.id, persona: p.kind === 'profilo' ? p.id : null, controparte: p.kind === 'controparte' ? p.id : null,
          tipo: 'finanziamento_soci', importo: lm.abs, affidabilita: aff,
          motivi: [top.motivo, lm.parole.finanziamento ? 'causale: finanziamento' : 'versamento di un socio senza causale chiara'] });
      }
      return;
    }
    if(!p){
      if(lm.distinta) distinteSenzaNome.push(lm);
      return;
    }
    if(lm.parole.finanziamento && lm.parole.rimborso){
      decidi({ azione: 'nuovo', mov: lm.id, persona: p.kind === 'profilo' ? p.id : null, controparte: p.kind === 'controparte' ? p.id : null,
        tipo: 'finanziamento_soci', importo: lm.abs, affidabilita: Math.min(top.s, 96),
        motivi: [top.motivo, 'causale: rimborso finanziamento'] });
      return;
    }
    if(lm.parole.rimborso && lm.parole.spese){
      decidi({ azione: 'nuovo', mov: lm.id, persona: p.kind === 'profilo' ? p.id : null, controparte: p.kind === 'controparte' ? p.id : null,
        tipo: 'rimborso_spese', importo: lm.abs, affidabilita: Math.min(top.s, 90), motivi: [top.motivo, 'causale: rimborso spese'] });
      return;
    }
    if(p.kind === 'controparte'){
      var tipoC = p.tipo === 'ex_dipendente' ? 'altra_voce' : 'altro';
      decidi({ azione: 'nuovo', mov: lm.id, controparte: p.id, tipo: tipoC, importo: lm.abs, anno: null, mese: null,
        affidabilita: Math.min(top.s, 95),
        motivi: [top.motivo, p.tipo === 'ex_dipendente' ? 'ex dipendente: cedolino non caricato, va tra le altre voci' : 'non dipendente (' + p.tipo + ')'] });
      if(p.tipo === 'ex_dipendente'){
        var ex = exDip[p.id] || (exDip[p.id] = { n: 0, imp: 0, dal: lm.data, al: lm.data });
        ex.n++; ex.imp = rcR2(ex.imp + lm.abs); ex.al = lm.data;
      }
      return;
    }
    // 18/12/2026 (Valerio): un bonifico la cui causale dice 13ª, 14ª o TFR, e non stipendio, non paga il
    // cedolino di un mese. Non va mai su un cedolino in automatico: si collega alla voce registrata in Presenze
    // (Riconcilia stipendi → 13ª, 14ª, TFR). Resta tra i bonifici da decidere, con il perché.
    var c13 = lm.parole.tredicesima || /(^|\D)13\s*(ª|°|esima)/i.test(lm.causale), c14 = lm.parole.quattordicesima || /(^|\D)14\s*(ª|°|esima)/i.test(lm.causale);
    if(!lm.parole.stipendio && !c13 && !c14 && lm.parole.tfr){
      // 27/12/2026: se c'è un cedolino di fine rapporto ancora da pagare con lo STESSO netto al centesimo, è il suo pagamento
      var fr = [];
      (partitePer[p.id] || []).forEach(function(pa){
        if(!rcPagabile(pa, lm.data) || residuo(pa, true) < lm.abs - 0.005) return;
        busteDi(pa).forEach(function(b){ if(b.tipo === 'fine_rapporto' && Math.abs(rcR2(b.netto - b.pagato) - lm.abs) < 0.005) fr.push({ pa: pa, b: b }); });
      });
      if(fr.length === 1){
        decidi({ azione: 'nuovo', mov: lm.id, persona: p.id, tipo: p.tipo === 'admin' ? 'compenso_admin' : 'cedolino', anno: fr[0].pa.anno, mese: fr[0].pa.mese, ref: fr[0].b.id,
          importo: lm.abs, affidabilita: Math.min(top.s, 95), partita: fr[0].pa,
          motivi: [top.motivo, 'causale: TFR', 'importo identico al netto del cedolino di fine rapporto di ' + rcEtMese(fr[0].pa.anno, fr[0].pa.mese)] });
        return;
      }
    }
    if(!lm.parole.stipendio && (c13 || c14 || lm.parole.tfr)){
      var voce = c13 ? '13ª' : c14 ? '14ª' : 'TFR';
      anomalie.push({ tipo: 'da_verificare', mov: lm.id, importo: lm.abs, data: lm.data, persona: p.id, voce: voce,
        testo: 'la causale dice ' + voce + ': non è lo stipendio di un mese, va collegato alla ' + voce + ' registrata in Presenze' });
      return;
    }
    (perPersona[p.id] = perPersona[p.id] || []).push({ lm: lm, id: top });
  });

  var eccAdmin = {};
  Object.keys(perPersona).forEach(function(pid){
    var p = pers[pid], lista = perPersona[pid], pp = partitePer[pid] || [], admin = p.tipo === 'admin';
    function passo(it, fase){
      var lm = it.lm, sId = it.id.s, motId = it.id.motivo, nMov = rcMeseDi(lm.data);
      var resto = it.resto == null ? lm.abs : it.resto;
      var tipoEv = admin ? 'compenso_admin' : 'cedolino';
      function quota(pa, imp, aff, mot, extra){
        var d = { azione: 'nuovo', mov: lm.id, persona: pid, tipo: tipoEv, anno: pa ? pa.anno : (extra && extra.anno), mese: pa ? pa.mese : (extra && extra.mese),
          importo: rcR2(imp), affidabilita: Math.max(0, Math.min(100, Math.round(Math.min(sId, aff)))), motivi: [motId].concat(mot), partita: pa || null };
        if(extra) Object.keys(extra).forEach(function(k){ d[k] = extra[k]; });
        return decidi(d);
      }
      function fine(){ it.resto = resto; return resto <= RC_TOLL / 2; }
      if(fase === 1){
        if(lm.mesi.length){
          for(var i = 0; i < lm.mesi.length && resto > RC_TOLL / 2; i++){
            var x = lm.mesi[i], pa = partite[pid + '|' + x.anno + '|' + x.mese], n = rcMeseNum(x.anno, x.mese), last = i === lm.mesi.length - 1;
            if(n < meseDal){
              quota(null, resto, 92, ['causale: ' + rcEtMese(x.anno, x.mese) + ', prima del periodo'], { tipo: 'fuori_periodo', anno: x.anno, mese: x.mese });
              resto = 0; break;
            }
            if(!pa && admin) continue;
            if(!pa){
              quota(null, last ? resto : 0, 55, ['causale: ' + rcEtMese(x.anno, x.mese) + ', ma il cedolino di quel mese non c\'è'], { anno: x.anno, mese: x.mese });
              anomalie.push({ tipo: 'pagamento_senza_cedolino', persona: pid, anno: x.anno, mese: x.mese, mov: lm.id, importo: lm.abs, data: lm.data,
                testo: 'la causale dice ' + rcEtMese(x.anno, x.mese) + ' ma il cedolino non è caricato' });
              resto = 0; break;
            }
            var r = residuo(pa, true);
            if(admin && r <= RC_TOLL) continue;
            var imp = (last && !admin) ? resto : Math.min(resto, Math.max(0, r));
            var esatto = Math.abs(imp - r) <= RC_TOLL, sopra = imp > r + RC_TOLL;
            var mot = ['causale: ' + rcEtMese(x.anno, x.mese)];
            if(esatto) mot.push(r === pa.dare ? 'importo uguale al netto' : 'chiude quanto restava (' + rcEur(r) + ')');
            else if(!sopra && combacia(pa, imp)) mot.push('importo uguale a uno dei ' + pa.buste.length + ' cedolini del mese: restano ' + rcEur(r - imp));
            else if(sopra) mot.push('supera il netto di ' + rcEur(imp - r));
            else mot.push(lm.parole.acconto ? 'acconto: resta ' + rcEur(r - imp) : 'parziale: resta ' + rcEur(r - imp));
            quota(pa, imp, sopra ? 70 : 95, mot);
            if(sopra) anomalie.push({ tipo: 'eccedente', persona: pid, anno: x.anno, mese: x.mese, mov: lm.id, importo: rcR2(imp - r), data: lm.data,
              testo: 'pagato ' + rcEur(imp - r) + ' più del netto di ' + rcEtMese(x.anno, x.mese) });
            resto = rcR2(resto - imp);
          }
          if(!admin || resto <= RC_TOLL / 2) { resto = Math.max(0, resto); it.resto = 0; return true; }
          return fine();
        }
        var esatte = perFinestra(pp.filter(function(pa){ var r = residuo(pa, true); return r > RC_TOLL && rcPagabile(pa, lm.data) && pa.n >= nMov - 3 && combacia(pa, resto); }), lm.data);
        if(esatte.length){
          var pa1 = esatte[0], r1 = residuo(pa1, true), fin1 = rcInFinestra(pa1, lm.data);
          quota(pa1, resto, esatte.length === 1 ? (fin1 ? 92 : 84) : (fin1 ? 80 : 72),
            [Math.abs(r1 - resto) > RC_TOLL ? 'importo uguale a uno dei ' + pa1.buste.length + ' cedolini di ' + rcEtMese(pa1.anno, pa1.mese)
              : r1 === pa1.dare ? 'importo uguale al netto di ' + rcEtMese(pa1.anno, pa1.mese) : 'chiude quanto restava di ' + rcEtMese(pa1.anno, pa1.mese),
             fin1 ? rcPeriodoTxt(pa1) : 'pagato fuori dal solito periodo (25 del mese – 25 del mese dopo)',
             esatte.length > 1 ? 'anche altri mesi hanno lo stesso importo aperto' : 'unica partita aperta con questo importo']);
          resto = 0;
        }
        return fine();
      }
      if(admin){
        var parlante = lm.parole.stipendio || lm.parole.acconto || lm.parole.saldo || lm.mesi.length;
        perFinestra(pp.filter(function(pa){ return rcPagabile(pa, lm.data); }), lm.data).forEach(function(pa){
          if(resto <= RC_TOLL / 2) return;
          var r = residuo(pa, true); if(r <= RC_TOLL) return;
          var imp = Math.min(resto, r), fin = rcInFinestra(pa, lm.data);
          quota(pa, imp, (parlante ? 88 : 76) - (fin ? 0 : 10),
            [(parlante ? 'causale: compenso' : 'bonifico all\'amministratore senza causale') + ', va al compenso di ' + rcEtMese(pa.anno, pa.mese),
             fin ? rcPeriodoTxt(pa) : 'pagato fuori dal solito periodo (25 del mese – 25 del mese dopo)',
             imp + RC_TOLL >= r ? 'lo chiude' : 'resta ' + rcEur(r - imp)]);
          resto = rcR2(resto - imp);
        });
        if(resto > RC_TOLL){
          var cmA = rcDaMeseNum(rcMeseCompetenza(lm.data));
          quota(null, resto, 64, ['nessun compenso aperto il cui periodo di pagamento sia già iniziato: resta come pagato in più rispetto ai cedolini caricati'], { anno: cmA.anno, mese: cmA.mese, senza_cedolino: true });
          (eccAdmin[pid] = eccAdmin[pid] || { n: 0, imp: 0, dal: lm.data, al: lm.data });
          eccAdmin[pid].n++; eccAdmin[pid].imp = rcR2(eccAdmin[pid].imp + resto); eccAdmin[pid].al = lm.data;
        }
        return true;
      }
      var aperte = perFinestra(pp.filter(function(pa){ return residuo(pa, true) > RC_TOLL && rcPagabile(pa, lm.data) && pa.n >= nMov - 3; }), lm.data);
      if(nMov === meseDal && +lm.data.slice(8, 10) <= 20 && !aperte.some(function(pa){ return pa.n < nMov; })){
        quota(null, resto, 86, ['pagato a inizio ' + rcEtMese(+dal.slice(0, 4), +dal.slice(5, 7)) + ': è lo stipendio di ' + rcEtMese(+dal.slice(0, 4) - 1, 12) + ', prima del periodo'],
          { tipo: 'fuori_periodo', anno: +dal.slice(0, 4) - 1, mese: 12 });
        return true;
      }
      var primo = true;
      aperte.forEach(function(pa){
        if(resto <= RC_TOLL / 2) return;
        var r = residuo(pa, true), imp = Math.min(resto, r), fin = rcInFinestra(pa, lm.data);
        quota(pa, imp, primo ? (fin ? 80 : 66) : 63,
          [primo ? (fin ? 'nessun mese in causale: ' + rcPeriodoTxt(pa) : 'nessun mese in causale: va alla partita aperta più vecchia, ' + rcEtMese(pa.anno, pa.mese)) : 'il resto va a ' + rcEtMese(pa.anno, pa.mese),
           imp + RC_TOLL >= r ? 'la chiude' : 'resta ' + rcEur(r - imp)]);
        resto = rcR2(resto - imp); primo = false;
      });
      if(resto > RC_TOLL){
        var ult = pp.filter(function(pa){ return rcPagabile(pa, lm.data) && pa.n >= nMov - 3; }).pop();
        var cm = ult ? { anno: ult.anno, mese: ult.mese } : rcDaMeseNum(rcMeseCompetenza(lm.data));
        quota(ult || null, resto, 62, [ult ? 'tutti i cedolini già pagabili sono pagati: è un pagamento in più su ' + rcEtMese(cm.anno, cm.mese) : 'non c\'è un cedolino a cui attribuirlo'],
          ult ? { eccedenza: true } : { anno: cm.anno, mese: cm.mese, senza_cedolino: true });
        anomalie.push({ tipo: ult ? 'eccedente' : 'pagamento_senza_cedolino', persona: pid, anno: cm.anno, mese: cm.mese, mov: lm.id, importo: resto, data: lm.data,
          testo: rcEur(resto) + ' pagati il ' + lm.data + (ult ? ' oltre il netto dei cedolini' : ' senza un cedolino') });
      }
      return true;
    }
    var rinviati = [];
    lista.forEach(function(it){ if(!passo(it, 1)) rinviati.push(it); });
    rinviati.forEach(function(it){ passo(it, 2); });
  });

  Object.keys(exDip).forEach(function(cid){
    var e = exDip[cid];
    anomalie.push({ tipo: 'pagamento_senza_cedolino', controparte: cid, importo: e.imp, data: e.al,
      testo: e.n + ' pagamenti a ex dipendente dal ' + e.dal + ' al ' + e.al + ' (' + rcEur(e.imp) + ') senza cedolino caricato: vanno tra le altre voci' });
  });
  Object.keys(eccAdmin).forEach(function(pid){
    var e = eccAdmin[pid];
    anomalie.push({ tipo: 'pagamento_senza_cedolino', persona: pid, importo: e.imp, data: e.al,
      testo: e.n + ' bonifici dal ' + e.dal + ' al ' + e.al + ' (' + rcEur(e.imp) + ') non trovano un compenso aperto: mancano cedolini o sono prelievi' });
  });

  distinteSenzaNome.forEach(function(lm){
    var nMov = rcMeseDi(lm.data), cand = [];
    Object.keys(partite).forEach(function(k){
      var pa = partite[k], r = residuo(pa, true);
      if(r > RC_TOLL && rcPagabile(pa, lm.data) && pa.n >= nMov - 3 && combacia(pa, lm.abs)) cand.push(pa);
    });
    // a parità di importo vince chi ha il bonifico nel suo periodo di pagamento
    var candFin = cand.filter(function(pa){ return rcInFinestra(pa, lm.data); });
    if(cand.length > 1 && candFin.length === 1) cand = candFin;
    if(cand.length === 1){
      var pa = cand[0], p = pers[pa.persona];
      decidi({ azione: 'nuovo', mov: lm.id, persona: pa.persona, tipo: pa.tipo, anno: pa.anno, mese: pa.mese, importo: lm.abs, partita: pa,
        affidabilita: rcInFinestra(pa, lm.data) ? 76 : 66, motivi: ['distinta «beneficiari vari» senza nome', 'unica partita aperta di ' + rcEur(lm.abs) + ': ' + p.nome + ' ' + p.cognome + ', ' + rcEtMese(pa.anno, pa.mese)] });
      return;
    }
    var aperte = Object.keys(partite).map(function(k){ return partite[k]; })
      .filter(function(pa){ var r = residuo(pa, true); return r > RC_TOLL && rcPagabile(pa, lm.data) && pa.n >= nMov - 3; });
    var coppie = [];
    for(var i = 0; i < aperte.length; i++) for(var j = i + 1; j < aperte.length; j++)
      if(aperte[i].persona !== aperte[j].persona && residuo(aperte[i], true) >= aperte[i].dare * 0.5 && residuo(aperte[j], true) >= aperte[j].dare * 0.5
         && Math.abs(residuo(aperte[i], true) + residuo(aperte[j], true) - lm.abs) <= RC_TOLL) coppie.push([aperte[i], aperte[j]]);
    if(coppie.length === 1){
      coppie[0].forEach(function(pa){
        var p = pers[pa.persona];
        decidi({ azione: 'nuovo', mov: lm.id, persona: pa.persona, tipo: pa.tipo, anno: pa.anno, mese: pa.mese, importo: residuo(pa, true), partita: pa,
          affidabilita: 66, motivi: ['distinta «beneficiari vari» senza nome', 'la somma di due partite aperte fa esattamente ' + rcEur(lm.abs) + ': ' + p.nome + ' ' + p.cognome + ', ' + rcEtMese(pa.anno, pa.mese)] });
      });
      return;
    }
    var vicine = Object.keys(partite).map(function(k){ return partite[k]; }).filter(function(pa){
      var r = residuo(pa, true); return r > RC_TOLL && rcPagabile(pa, lm.data) && pa.n >= nMov - 3 && Math.abs(r - lm.abs) <= Math.min(15, r * 0.01) && r >= pa.dare * 0.5;
    });
    if(!cand.length && vicine.length === 1){
      var pv = vicine[0], rv = residuo(pv, true), qv = pers[pv.persona];
      decidi({ azione: 'nuovo', mov: lm.id, persona: pv.persona, tipo: pv.tipo, anno: pv.anno, mese: pv.mese, importo: lm.abs, partita: pv,
        affidabilita: 62, motivi: ['distinta «beneficiari vari» senza nome', 'unica partita aperta di importo vicino: ' + qv.nome + ' ' + qv.cognome + ', ' + rcEtMese(pv.anno, pv.mese) + ' (' + rcEur(rv) + ', differenza ' + rcEur(lm.abs - rv) + ')'] });
      return;
    }
    var tot = 0, best = null;
    Object.keys(storicoDistinte).forEach(function(k){ tot += storicoDistinte[k]; if(!best || storicoDistinte[k] > storicoDistinte[best]) best = k; });
    if(!cand.length && best && tot >= 3 && storicoDistinte[best] / tot >= 0.6 && pers[best] && pers[best].tipo === 'admin'){
      var pb = pers[best], cB = rcDaMeseNum(rcMeseCompetenza(lm.data));
      decidi({ azione: 'nuovo', mov: lm.id, persona: best, tipo: 'compenso_admin', importo: lm.abs, anno: cB.anno, mese: cB.mese, senza_cedolino: true,
        affidabilita: 60, motivi: ['distinta «beneficiari vari» senza nome', storicoDistinte[best] + ' distinte su ' + tot + ' con il nome erano per ' + pb.nome + ' ' + pb.cognome + ': probabile compenso'] });
      return;
    }
    anomalie.push({ tipo: 'da_verificare', mov: lm.id, importo: lm.abs, data: lm.data,
      testo: 'distinta «beneficiari vari» senza nome: ' + (cand.length ? cand.length + ' persone hanno una partita aperta di questo importo' : 'nessuna partita aperta di questo importo'),
      alternative: cand.map(function(pa){ return { persona: pa.persona, anno: pa.anno, mese: pa.mese }; }) });
  });

  decisioni.filter(function(d){ return d.azione === 'conferma' && d.persona && (d.tipo === 'cedolino' || d.tipo === 'compenso_admin'); }).forEach(function(d){
    var m = movById[d.mov]; if(!m) return;
    var lm = rcLeggi(m), chi = rcChi(lm, idx);
    if(chi[0] && chi[0].s >= 90 && chi[0].p.kind === 'profilo' && chi[0].p.id !== d.persona && !chi.some(function(c){ return c.p.id === d.persona; })){
      var pc = chi[0].p, po = pers[d.persona] || { nome: '?', cognome: '' };
      decisioni.push({ azione: 'correzione', mov: d.mov, sostituisce: d.registro_id, persona: pc.id, tipo: pc.tipo === 'admin' ? 'compenso_admin' : 'cedolino',
        anno: d.anno, mese: d.mese, importo: d.importo, affidabilita: 82, livello: 'proposta',
        motivi: ['il bonifico è intestato a ' + pc.nome + ' ' + pc.cognome + ' (' + chi[0].motivo + '), ma è collegato a ' + po.nome + ' ' + po.cognome] });
      return;
    }
    if(lm.mesi.length === 1){
      var x = lm.mesi[0];
      if(x.anno !== d.anno || x.mese !== d.mese){
        var paX = partite[d.persona + '|' + x.anno + '|' + x.mese];
        decisioni.push({ azione: 'correzione', mov: d.mov, sostituisce: d.registro_id, persona: d.persona, tipo: d.tipo, anno: x.anno, mese: x.mese,
          importo: d.importo, affidabilita: 84, livello: 'proposta',
          motivi: ['la causale dice ' + rcEtMese(x.anno, x.mese) + ', è collegato a ' + rcEtMese(d.anno, d.mese)].concat(paX ? [] : ['attenzione: il cedolino di ' + rcEtMese(x.anno, x.mese) + ' non c\'è']) });
      }
    }
  });
  Object.keys(partitePer).forEach(function(pid){
    var pp = partitePer[pid];
    pp.forEach(function(sopra){
      var ecc = rcR2(sopra.avere - sopra.dare);
      if(ecc <= RC_TOLL) return;
      pp.forEach(function(sotto){
        if(Math.abs(sotto.n - sopra.n) > 2) return;
        var man = residuo(sotto, false);
        if(man <= RC_TOLL || Math.abs(man - ecc) > RC_TOLL) return;
        var q = sopra.quote.find(function(d){ return d.azione === 'conferma' && Math.abs(d.importo - ecc) <= RC_TOLL; });
        if(!q || decisioni.some(function(z){ return z.azione === 'correzione' && z.sostituisce === q.registro_id; })) return;
        decisioni.push({ azione: 'correzione', mov: q.mov, sostituisce: q.registro_id, persona: pid, tipo: q.tipo, anno: sotto.anno, mese: sotto.mese,
          importo: q.importo, affidabilita: 78, livello: 'proposta',
          motivi: [rcEtMese(sopra.anno, sopra.mese) + ' risulta pagato ' + rcEur(ecc) + ' in più e ' + rcEtMese(sotto.anno, sotto.mese) + ' ' + rcEur(man) + ' in meno',
                   'spostando questo pagamento entrambi tornano a zero'] });
      });
    });
  });

  var conti = {};
  Object.keys(partite).forEach(function(k){
    var pa = partite[k], c = conti[pa.persona] || (conti[pa.persona] = { persona: pa.persona, dare: 0, avere: 0, proposto: 0, mesi: [] });
    var r = residuo(pa, false), rp = residuo(pa, true), scaduto = meseOggi > pa.n + 1 || (meseOggi === pa.n + 1 && +oggi.slice(8, 10) > 15);
    var arr = Math.min(10, pa.dare * 0.01);
    var stato = Math.abs(r) <= Math.max(RC_TOLL, arr) ? 'riconciliato' : r < -RC_TOLL ? 'eccedente'
              : rp <= RC_TOLL ? 'probabile' : pa.avere > RC_TOLL ? 'saldo_aperto' : 'da_riconciliare';
    c.dare = rcR2(c.dare + pa.dare); c.avere = rcR2(c.avere + pa.avere); c.proposto = rcR2(c.proposto + pa.proposto);
    c.mesi.push({ anno: pa.anno, mese: pa.mese, tipo: pa.tipo, ref: pa.ref, dare: pa.dare, avere: pa.avere, proposto: pa.proposto,
      saldo: r, stato: stato, scaduto: scaduto, quote: pa.quote.map(function(d){ return { mov: d.mov, importo: d.importo, livello: d.livello, azione: d.azione }; }),
      buste: pa.buste.length > 1 ? rcRipartisciBuste(pa.buste, pa.quote.filter(function(d){ return d.azione === 'conferma' || d.livello === 'auto'; }).map(function(d){ return { id: d.mov, ref: d.ref, imp: d.importo }; })) : undefined });
    if(stato === 'da_riconciliare' && scaduto)
      anomalie.push({ tipo: 'cedolino_senza_pagamento', persona: pa.persona, anno: pa.anno, mese: pa.mese, importo: pa.dare,
        testo: 'cedolino di ' + rcEtMese(pa.anno, pa.mese) + ' (' + rcEur(pa.dare) + ') senza pagamenti' });
    else if(stato === 'saldo_aperto' && scaduto)
      anomalie.push({ tipo: 'parziale', persona: pa.persona, anno: pa.anno, mese: pa.mese, importo: r,
        testo: rcEtMese(pa.anno, pa.mese) + ': mancano ' + rcEur(r) });
  });
  decisioni.forEach(function(d){
    if(d.partita || !d.persona || d.azione === 'correzione' || d.tipo === 'fuori_periodo' || d.tipo === 'finanziamento_soci' || d.tipo === 'rimborso_spese') return;
    var c = conti[d.persona] || (conti[d.persona] = { persona: d.persona, dare: 0, avere: 0, proposto: 0, mesi: [] });
    if(d.azione === 'conferma' || d.livello === 'auto') c.avere = rcR2(c.avere + d.importo); else c.proposto = rcR2(c.proposto + d.importo);
  });
  Object.keys(conti).forEach(function(k){ var c = conti[k]; c.saldo = rcR2(c.dare - c.avere); c.mesi.sort(function(a, b){ return a.anno - b.anno || a.mese - b.mese; }); });

  var nuove = decisioni.filter(function(d){ return d.azione === 'nuovo' && d.persona; });
  nuove.forEach(function(a, i){
    nuove.slice(i + 1).forEach(function(b){
      if(a.mov === b.mov || a.persona !== b.persona || Math.abs(a.importo - b.importo) > 0.01) return;
      var da = movById[a.mov], db = movById[b.mov];
      if(!da || !db || Math.abs(new Date(da.data) - new Date(db.data)) > 3 * 864e5) return;
      anomalie.push({ tipo: 'possibile_duplicato', persona: a.persona, mov: b.mov, mov2: a.mov, importo: a.importo, data: db.data,
        testo: 'due pagamenti uguali (' + rcEur(a.importo) + ') a pochi giorni di distanza' });
    });
  });

  var conteggi = { auto: 0, proposta: 0, manuale: 0, correzioni: 0, confermati: 0, anomalie: anomalie.length };
  decisioni.forEach(function(d){
    if(d.azione === 'conferma') conteggi.confermati++;
    else if(d.azione === 'correzione') conteggi.correzioni++;
    else conteggi[d.livello]++;
  });
  decisioni.forEach(function(d){ delete d.partita; });
  return { decisioni: decisioni, conti: conti, anomalie: anomalie, conteggi: conteggi };
}

export { rcR2, rcNorm, rcLeggi, rcIndicePersone, rcChi, rcMotore, rcLivello, rcEtMese, rcInFinestra, rcPagabile };
