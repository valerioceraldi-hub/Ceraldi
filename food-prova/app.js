import * as D from './dati.js';
import { PROVA } from './config.js';
const $ = s => document.querySelector(s);
// Tutto il testo passa da nodi di testo: nessun dato diventa HTML.
function h(tag, a = {}, ...figli) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(a)) { if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k in e && k !== 'list' && k !== 'role') e[k] = v; else e.setAttribute(k, v === true ? '' : v); }
  e.append(...figli.flat(9).filter(x => x != null && x !== false)); return e;
}
const giorno = d => d ? String(d).slice(0, 10).split('-').reverse().join('/') : '';
const ora = d => d ? new Date(d).toLocaleString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
const oggi = (più = 0) => new Date(Date.now() + più * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' });
const numero = t => { const s = String(t ?? '').trim().replace(',', '.'); return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : null; };
const mostra = n => n == null ? '' : String(n).replace('.', ',');
const ruolo = () => D.memoria()?.ruolo;
const resp = () => ['responsabile', 'amministratore'].includes(ruolo());
let timer; const avviso = (t, male) => { const a = $('#avviso'); a.textContent = t; a.className = male ? 'su male' : 'su'; clearTimeout(timer); timer = setTimeout(() => a.className = '', male ? 7000 : 3500); };
const errore = e => { if (e.accesso && !D.sessione()) { avviso(e.message, true); return disegna(); } avviso(e.rete ? 'Serve la connessione per questa operazione' : e.message, true); };
// Un tocco, un'operazione: il pulsante resta fermo finché non finisce.
const fai = f => async ev => { ev?.preventDefault?.(); const b = ev?.submitter || ev?.currentTarget; if (b?.disabled) return; if (b) b.disabled = true; try { await f(ev); } catch (e) { errore(e); } finally { if (b) b.disabled = false; } };
const campo = (testo, c, aiuto) => h('label', { className: 'campo' }, h('span', {}, testo), c, aiuto && h('small', {}, aiuto));
const scelta = (voci, valore, a = {}) => { const s = h('select', a, voci.map(([v, t]) => h('option', { value: v }, t))); s.value = valore ?? ''; return s; };
const pillola = s => h('span', { className: `pillola ${s}` }, { disponibile: 'Disponibile', bloccato: 'Bloccato', respinto: 'Respinto', bozza: 'Da approvare', approvato: 'Approvato', disattivato: 'Disattivato' }[s] || s);
const titolo = (t, sotto) => h('div', { className: 'titolo' }, h('h1', {}, t), sotto && h('p', {}, sotto));
const indietro = (t, f) => h('button', { type: 'button', className: 'piatto', onclick: f }, '‹ ' + t);
const ingrediente = id => D.memoria()?.ingredienti.find(i => i.id === id);
const nomeIng = i => i ? i.nome + (i.marchio ? ` (${i.marchio})` : '') : '';
const sceltaIng = (valore, a, primi) => { primi ||= []; const t = (D.memoria()?.ingredienti || []).filter(i => i.stato !== 'disattivato'), p = primi.map(x => t.find(i => i.id === x.id)).filter(Boolean);
  const s = h('select', a, h('option', { value: '' }, 'Scegli…'), p.length ? h('optgroup', { label: 'Possibili' }, p.map(i => h('option', { value: i.id }, nomeIng(i)))) : null, h('optgroup', { label: 'Tutti' }, t.filter(i => !p.includes(i)).map(i => h('option', { value: i.id }, nomeIng(i))))); s.value = valore || ''; return s; };
function cercaFornitore(scelto, tutti) {
  const esito = h('div', { className: 'elenco' }), mem = D.memoria()?.fornitori || [], ridotto = mem.some(f => f.produzione) && mem.some(f => !f.produzione); let q = '', solo = ridotto && !tutti;
  const filtra = () => { const r = mem.filter(f => (!solo || f.produzione) && f.nome.toLowerCase().includes(q));
    esito.replaceChildren(h('p', { className: 'nota' }, (r.length === 1 ? '1 fornitore' : `${r.length} fornitori`) + (solo ? ' di produzione' : '')), ...r.map(f => h('button', { type: 'button', className: 'riga', onclick: () => scelto(f) }, f.nome, tutti && ridotto && f.produzione && h('small', {}, '✓ Visibile agli operatori'))),
      r.length ? '' : h('p', { className: 'vuoto' }, mem.length ? 'Nessun fornitore trovato.' : 'Nessun fornitore abilitato: chiedi all’amministratore.'),
      ridotto && !tutti ? h('button', { type: 'button', className: 'piatto', onclick: () => { solo = !solo; filtra(); } }, solo ? 'Cerca in tutti i fornitori' : 'Solo fornitori di produzione') : ''); };
  filtra();
  return h('div', {}, campo('Fornitore', h('input', { type: 'search', id: 'cerca-fornitore', placeholder: 'Cerca, o scegli dall’elenco', autocomplete: 'off', oninput: e => { q = e.target.value.trim().toLowerCase(); filtra(); } })), esito);
}

// ───────── Ricevi merce ─────────
let M = null, riepilogo = null;
const nuovoLotto = (x = {}) => ({ id: crypto.randomUUID(), ingrediente_id: '', codice: '', scadenza: '', quantita: '', unita: '', temperatura: '', esito: 'accettato', anomalia: '', ...x });
const nuovo = () => ({ id: crypto.randomUUID(), fornitore: null, documento_tipo: 'ddt', documento_numero: '', documento_data: '', fattura_id: null, note: '', lotti: [nuovoLotto()], foto: {} });
let tBozza; const ricorda = () => { clearTimeout(tBozza); const m = M; tBozza = setTimeout(() => m && M === m && D.sessione() && D.salvaBozza(m).catch(() => {}), 300); };
async function preparaFoto(f) {
  try { const b = await createImageBitmap(f), k = Math.min(1, 1800 / Math.max(b.width, b.height)), c = h('canvas', { width: Math.round(b.width * k), height: Math.round(b.height * k) });
    c.getContext('2d').drawImage(b, 0, 0, c.width, c.height); const o = await new Promise(r => c.toBlob(r, 'image/jpeg', .82)); return { tipo: 'image/jpeg', byte: await o.arrayBuffer() }; }
  catch { throw new Error('Foto non leggibile: scattala di nuovo'); }
}
const mancano = l => [!l.ingrediente_id && 'ingrediente', !l.codice && 'lotto', !l.scadenza && 'scadenza', !numero(l.quantita) && 'quantità', !l.unita && 'unità'].filter(Boolean);
// Una riga della fattura può contenere più lotti: un prodotto per lotto. La quantità si riempie solo quando torna con il totale della riga.
function daRiga(r) {
  const v = r.lotti?.length ? r.lotti : [{}], torna = v.length === 1 || v.reduce((t, x) => t + Number(x.quantita || 0), 0) === Number(r.quantita);
  return v.map((x, k) => nuovoLotto({ ingrediente_id: r.ingrediente_id || '', codice: x.codice || '', scadenza: x.scadenza || '', quantita: torna ? mostra(v.length === 1 ? r.quantita : x.quantita) : '', unita: r.unita || '', riga: r.descrizione, chiave: `${r.riga_id}/${k}`, letto: x.testo || '', suggerimenti: r.suggerimenti }));
}
function aggiungiRighe(righe, chiuso) {
  const m = M, c = new Set(m.lotti.map(l => l.chiave).filter(Boolean)), n = righe.flatMap(daRiga).filter(l => !c.has(l.chiave));
  m.lotti = [...m.lotti.filter(l => l.ingrediente_id || l.codice || l.quantita || m.foto[l.id]), ...n.map(l => ({ ...l, chiuso }))]; if (!m.lotti.length) m.lotti.push(nuovoLotto());
  ricorda(); ricevi(); return n.length;
}
const conta = (n, uno, più) => `${n} ${n === 1 ? uno : più}`;
function importaTutto() {
  const righe = M.righe.filter(r => r.merce), ignote = righe.filter(r => !r.ingrediente_id);
  if (ignote.length && resp()) return nuoviDaFattura(righe, ignote);
  const n = aggiungiRighe(righe, true); avviso(n ? `${conta(n, 'prodotto importato', 'prodotti importati')}: togli ciò che non è arrivato` : 'Hai già importato questa fattura');
}
const misura = u => /^(kg|g|gr|hg)\.?$/i.test(u || '') ? 'g' : /^(l|lt|ml|cl)\.?$/i.test(u || '') ? 'ml' : 'pz';
// Il responsabile controlla i nomi una volta sola: dalla consegna successiva l'app riconosce i prodotti.
function nuoviDaFattura(righe, ignote) {
  const m = M, visti = new Map(); for (const r of ignote) { const k = `${r.codice || ''}|${r.nome.toLowerCase()}`; visti.has(k) ? visti.get(k).righe.push(r) : visti.set(k, { righe: [r] }); }
  const voci = [...visti.values()]; for (const v of voci) { const r = v.righe[0]; v.si = h('input', { type: 'checkbox', checked: true, 'aria-label': 'Importa ' + r.nome }); v.nome = h('input', { name: 'nome', value: r.nome, autocomplete: 'off' });
    v.unita = scelta([['g', 'Peso (g)'], ['ml', 'Volume (ml)'], ['pz', 'Pezzi']], misura(r.unita), { name: 'unita_base' }); v.gia = sceltaIng('', { name: 'gia', onchange: () => { v.nuovo.hidden = !!v.gia.value; } }, r.suggerimenti); v.gia.options[0].textContent = 'No, è nuovo';
    v.nuovo = h('div', {}, campo('Nome', v.nome), campo('Si misura in', v.unita)); v.corpo = h('div', {}, v.gia.options.length > 1 ? campo('È già in archivio?', v.gia) : null, v.nuovo); v.si.addEventListener('change', () => { v.corpo.hidden = !v.si.checked; aggiorna(); }); }
  const via = h('button', { className: 'forte largo' }), aggiorna = () => { via.textContent = `Salva ${conta(voci.filter(v => v.si.checked).length, 'prodotto', 'prodotti')} e importa`; }; aggiorna();
  $('#pagina').replaceChildren(indietro('Ricevimento', ricevi), titolo('Prodotti nuovi', 'Non sono ancora in archivio. Togli la spunta a ciò che non entra in produzione, per esempio detersivi o carta.'), h('form', { noValidate: true, onsubmit: fai(async () => {
    const scelte = voci.filter(v => v.si.checked); for (const v of scelte) if (!v.gia.value && !v.nome.value.trim()) throw new Error('Scrivi il nome di ogni prodotto scelto');
    if (scelte.length) await D.rpc('importa_prodotti', { p_fornitore: m.fornitore.id, p_righe: scelte.flatMap(v => v.righe.map(r => v.gia.value ? { riga: r.riga_id, ingrediente_id: v.gia.value } : { riga: r.riga_id, nome: v.nome.value.trim(), unita_base: v.unita.value })) });
    await D.aggiornaMemoria(); const nuove = await D.rpc('righe_documento', { p_fattura: m.fattura_id, p_fornitore: m.fornitore.id }); if (M !== m) return; m.righe = nuove; vista = 'ricevi';
    const n = aggiungiRighe(nuove.filter(r => r.merce && r.ingrediente_id), true); scrollTo(0, 0); avviso(`${conta(n, 'prodotto importato', 'prodotti importati')}: togli ciò che non è arrivato`); }) },
    voci.map(v => h('section', { className: 'scheda nuovo' }, h('label', { className: 'spunta' }, v.si, h('span', {}, h('strong', {}, v.righe[0].descrizione), h('small', {}, v.righe.map(r => `${mostra(r.quantita)} ${r.unita || ''}`.trim()).join(' + ')))), v.corpo)), h('p', { className: 'nota' }, 'I nuovi ingredienti restano «da approvare». Gli allergeni non vengono letti dalla fattura.'), via)); scrollTo(0, 0);
}
function schedaLotto(l, n) {
  const via = () => { delete M.foto[l.id]; M.lotti.splice(n, 1); if (!M.lotti.length) M.lotti.push(nuovoLotto()); ricorda(); ricevi(); };
  if (l.chiuso) { const q = mancano(l); return h('section', { className: 'scheda lotto breve' }, h('button', { type: 'button', className: 'apri', onclick: () => { l.chiuso = false; ricorda(); ricevi(); } }, h('strong', {}, nomeIng(ingrediente(l.ingrediente_id)) || l.riga), h('small', {}, `Lotto ${l.codice || '—'} · scad. ${giorno(l.scadenza) || '—'} · ${l.quantita || '—'} ${l.unita}`), l.scadenza && l.scadenza < oggi() ? h('small', { className: 'segnala' }, '⚠ Scadenza già passata') : null, q.length ? h('small', { className: 'segnala' }, '⚠ Manca: ' + q.join(', ')) : null), h('button', { type: 'button', className: 'piatto', onclick: via, 'aria-label': 'Togli ' + (l.riga || '') }, 'Togli')); }
  const set = k => e => { l[k] = e.target.value; ricorda(); };
  const stato = h('small', {}, M.foto[l.id] ? '✓ Foto pronta' : 'Facoltativa. I dati vanno scritti a mano.');
  const anomalia = campo('Che cosa non va', h('textarea', { rows: 2, value: l.anomalia, oninput: set('anomalia') })); anomalia.hidden = l.esito === 'accettato';
  const scaduto = h('p', { className: 'attenzione', hidden: !(l.scadenza && l.scadenza < oggi()) }, 'Attenzione: la scadenza è già passata.');
  return h('section', { className: 'scheda lotto' }, h('div', { className: 'capo' }, h('h2', {}, `Prodotto ${n + 1}`), M.lotti.length > 1 && h('button', { type: 'button', className: 'piatto', onclick: via }, 'Togli')),
    l.riga && h('p', { className: 'nota' }, 'Dal documento: ' + l.riga), l.letto && h('p', { className: 'attenzione letto' }, `In fattura c’è scritto: «${l.letto}». Confronta lotto e scadenza con l’etichetta.`),
    campo('Ingrediente', sceltaIng(l.ingrediente_id, { name: 'ingrediente', onchange: set('ingrediente_id') }, l.suggerimenti)),
    h('div', { className: 'due' }, campo('Lotto', h('input', { name: 'codice', value: l.codice, autocomplete: 'off', autocapitalize: 'characters', oninput: set('codice') })),
      campo('Scadenza', h('input', { name: 'scadenza', type: 'date', value: l.scadenza, onchange: e => { set('scadenza')(e); scaduto.hidden = !(l.scadenza && l.scadenza < oggi()); } }))), scaduto,
    h('div', { className: 'due' }, campo('Quantità', h('input', { name: 'quantita', inputMode: 'decimal', value: l.quantita, autocomplete: 'off', oninput: set('quantita') })),
      campo('Unità', h('input', { name: 'unita', value: l.unita, list: 'unita', autocomplete: 'off', placeholder: 'kg, pz, cartoni…', oninput: set('unita') }))),
    campo('Temperatura °C', h('input', { name: 'temperatura', value: l.temperatura, autocomplete: 'off', placeholder: 'Se misurata', oninput: set('temperatura') })),
    h('label', { className: 'campo foto' }, h('span', {}, 'Foto etichetta'), h('input', { type: 'file', accept: 'image/*', capture: 'environment', onchange: async e => { const f = e.target.files[0]; if (!f) return; stato.textContent = 'Preparo la foto…'; try { M.foto[l.id] = await preparaFoto(f); stato.textContent = '✓ Foto pronta'; ricorda(); } catch (x) { stato.textContent = x.message; } } }), stato),
    campo('Esito', scelta([['accettato', 'Accettato'], ['riserva', 'Accettato con riserva (resta bloccato)'], ['respinto', 'Respinto']], l.esito, { name: 'esito', onchange: e => { set('esito')(e); anomalia.hidden = l.esito === 'accettato'; } })), anomalia);
}
async function righeDocumento(dove) {
  const m = M; dove.replaceChildren(h('p', { className: 'nota' }, 'Cerco i documenti…'));
  let doc; try { doc = await D.rpc('documenti_fornitore', { p_fornitore: m.fornitore.id }); } catch (e) { if (M === m) dove.replaceChildren(h('p', { className: 'nota' }, e.rete ? 'Senza connessione: scrivi i dati del documento a mano.' : e.message)); return; }
  if (M !== m) return;
  if (!doc.length) return dove.replaceChildren(h('p', { className: 'nota' }, 'Nessuna fattura già registrata per questo fornitore.'));
  dove.replaceChildren(campo('Fattura già registrata (facoltativa)', scelta([['', 'Nessuna'], ...doc.map(d => [d.fattura_id, `${d.numero || 'senza numero'} del ${giorno(d.data)}${d.num_ddt ? ' · DDT ' + d.num_ddt : ''}${d.ricevuta ? ' · già ricevuta' : ''}`])], m.fattura_id, { id: 'fattura', onchange: fai(async e => {
    const d = doc.find(x => String(x.fattura_id) === e.target.value); m.fattura_id = d?.fattura_id ?? null;
    if (d?.ricevuta) avviso('Questa fattura è già in un ricevimento: registra solo altra merce', true);
    if (d) { if (d.numero) { m.documento_tipo = 'fattura'; m.documento_numero = d.numero; m.documento_data = d.data || ''; }
      m.righe = await D.rpc('righe_documento', { p_fattura: d.fattura_id, p_fornitore: m.fornitore.id }); } else m.righe = null;
    ricorda(); if (M === m) ricevi(); }) })));
}
function righeFattura(m) {
  if (!m.righe?.length) return null; const merce = m.righe.filter(r => r.merce), altre = m.righe.filter(r => !r.merce), presi = new Set(m.lotti.map(l => l.chiave?.split('/')[0]));
  const riga = r => h('button', { type: 'button', className: 'riga', onclick: () => avviso(aggiungiRighe([r], false) ? 'Prodotto aggiunto' : 'Questa riga è già nel ricevimento') }, r.descrizione, h('small', {}, `${mostra(r.quantita)} ${r.unita || ''}`.trim(), r.lotti?.length ? ' · lotto letto' : ''), h('small', {}, presi.has(String(r.riga_id)) ? '✓ Nel ricevimento' : r.ingrediente_id ? '✓ ' + nomeIng(ingrediente(r.ingrediente_id)) : 'Da abbinare'));
  return h('section', { className: 'scheda' }, h('h2', {}, 'Righe della fattura'), merce.length ? [h('p', { className: 'nota' }, `Lotto o scadenza presenti in ${merce.filter(r => r.lotti?.length).length} righe su ${merce.length}. Dove mancano, leggili sull’etichetta.`), h('button', { type: 'button', className: 'forte largo', onclick: importaTutto }, `Importa tutta la fattura (${merce.length})`)] : h('p', { className: 'nota' }, 'In questa fattura non trovo prodotti.'),
    merce.length ? h('details', { open: merce.length <= 5 && !merce.some(r => presi.has(String(r.riga_id))) }, h('summary', {}, 'Oppure scegli le singole righe'), merce.map(riga)) : null, altre.length ? h('details', {}, h('summary', {}, `Spese e note (${altre.length})`), altre.map(riga)) : null);
}
function ricevi() {
  const P = $('#pagina');
  if (riepilogo) { const r = riepilogo; return P.replaceChildren(titolo(r.errore ? 'Non registrato' : r.attesa ? 'Salvato sul telefono' : 'Ricevimento registrato'),
    h('section', { className: 'scheda' }, h('p', {}, r.errore || (r.attesa ? `${r.attesa}. Lo invio da solo appena possibile: non svuotare i dati del browser.` : 'I lotti sono nel registro.')),
      r.avvisi?.length ? h('div', { className: 'attenzione' }, h('strong', {}, 'Da completare o controllare'), h('ul', {}, r.avvisi.map(a => h('li', {}, a)))) : null,
      h('button', { className: 'forte', onclick: () => { riepilogo = null; ricevi(); } }, 'Nuovo ricevimento'))); }
  M ||= nuovo(); const m = M, set = k => e => { m[k] = e.target.value; ricorda(); };
  if (!m.fornitore) return P.replaceChildren(titolo('Ricevi merce', 'Parti dal fornitore.'), h('section', { className: 'scheda' }, cercaFornitore(f => { m.fornitore = f; ricorda(); ricevi(); })));
  const doc = h('div'), numeroDoc = h('div', { className: 'due', hidden: m.documento_tipo === 'nessuno' }, campo('Numero', h('input', { name: 'numero', value: m.documento_numero, autocomplete: 'off', oninput: set('documento_numero') })), campo('Data', h('input', { name: 'data', type: 'date', value: m.documento_data, onchange: set('documento_data') })));
  P.replaceChildren(titolo('Ricevi merce'), h('form', { noValidate: true, onsubmit: fai(salva) },
    h('section', { className: 'scheda' }, h('div', { className: 'capo' }, h('h2', {}, m.fornitore.nome), h('button', { type: 'button', className: 'piatto', onclick: () => { Object.assign(m, { fornitore: null, fattura_id: null, righe: null }); ricorda(); ricevi(); } }, 'Cambia')),
      campo('Documento', scelta([['ddt', 'DDT'], ['fattura', 'Fattura'], ['nessuno', 'Nessun documento']], m.documento_tipo, { name: 'documento', onchange: e => { set('documento_tipo')(e); numeroDoc.hidden = m.documento_tipo === 'nessuno'; } })), numeroDoc, doc),
    righeFattura(m),
    m.lotti.map(schedaLotto), h('datalist', { id: 'unita' }, ['kg', 'g', 'l', 'ml', 'pz', 'cartoni', 'sacchi', 'confezioni'].map(u => h('option', { value: u }))),
    h('button', { type: 'button', className: 'largo', onclick: () => { m.lotti.push(nuovoLotto()); ricorda(); ricevi(); document.querySelectorAll('.lotto').item(m.lotti.length - 1).scrollIntoView(); } }, '+ Altro prodotto o altro lotto'),
    h('section', { className: 'scheda' }, campo('Note', h('textarea', { rows: 2, value: m.note, oninput: set('note') }))),
    h('button', { className: 'forte largo' }, 'Registra ricevimento'),
    h('button', { type: 'button', className: 'piatto largo', onclick: e => { if (e.target.dataset.sicuro) { M = null; D.salvaBozza(null); ricevi(); } else { e.target.dataset.sicuro = 1; e.target.textContent = 'Tocca ancora per svuotare il modulo'; } } }, 'Annulla')));
  righeDocumento(doc);
}
async function salva() {
  const m = M;
  if (m.documento_tipo !== 'nessuno' && !m.documento_numero.trim()) throw new Error('Scrivi il numero del documento, oppure scegli «Nessun documento»');
  const lotti = m.lotti.map((l, i) => { const q = numero(l.quantita), t = l.temperatura.trim() ? numero(l.temperatura) : null, no = x => { if (l.chiuso) { l.chiuso = false; ricevi(); document.querySelectorAll('.lotto').item(i)?.scrollIntoView(); } throw new Error(`Prodotto ${i + 1}: ${x}`); };
    if (!l.ingrediente_id) no('scegli l’ingrediente'); if (!(q > 0)) no('scrivi la quantità'); if (!l.unita.trim()) no('scrivi l’unità'); if (l.temperatura.trim() && t === null) no('temperatura non valida');
    if (l.esito !== 'accettato' && !l.anomalia.trim()) no('scrivi che cosa non va');
    return { id: l.id, ingrediente_id: l.ingrediente_id, codice: l.codice, scadenza: l.scadenza || null, quantita: q, unita: l.unita, temperatura: t, foto: m.foto[l.id] ? `${D.sessione().utente}/${l.id}.jpg` : null, esito: l.esito, anomalia: l.esito === 'accettato' ? '' : l.anomalia }; });
  const dati = { id: m.id, fornitore_id: m.fornitore.id, documento_tipo: m.documento_tipo, documento_numero: m.documento_tipo === 'nessuno' ? '' : m.documento_numero, documento_data: m.documento_tipo === 'nessuno' ? null : m.documento_data || null, fattura_id: m.fattura_id, note: m.note, ricevuto_il: m.ricevuto_il || new Date().toISOString(), lotti };
  const foto = Object.fromEntries(Object.entries(m.foto).filter(([k]) => m.lotti.some(l => l.id === k)));
  await D.accoda(dati, foto); clearTimeout(tBozza); M = null; await D.salvaBozza(null);
  const e = await D.invia(), r = await D.esito(m.id); riepilogo = r ? r : { attesa: e.fermo || 'In attesa di invio' }; testa(); vista = 'ricevi'; disegna();
}

// ───────── Coda ─────────
async function paginaCoda() {
  const v = await D.coda(); if (vista !== 'coda') return;
  $('#pagina').replaceChildren(titolo('Da inviare', v.length ? 'Registrazioni ancora solo su questo telefono.' : 'Tutto inviato.'), ...v.map(x => h('section', { className: 'scheda' }, h('h2', {}, D.memoria()?.fornitori.find(f => f.id === x.dati.fornitore_id)?.nome || 'Ricevimento'), h('p', {}, `${ora(x.dati.ricevuto_il)} · ${x.dati.lotti.length} prodotti`), x.errore && h('p', { className: 'attenzione' }, x.errore),
    x.stato === 'errore' && h('div', { className: 'azioni' }, h('button', { onclick: fai(async () => { await D.riprovaVoce(x); await manda(); paginaCoda(); }) }, 'Riprova'),
      h('button', { onclick: fai(async () => { const d = x.dati; M = { ...d, fornitore: D.memoria().fornitori.find(f => f.id === d.fornitore_id), documento_data: d.documento_data || '', foto: x.foto || {}, lotti: d.lotti.map(l => ({ ...l, scadenza: l.scadenza || '', quantita: mostra(l.quantita), temperatura: mostra(l.temperatura) })) }; riepilogo = null; vai('ricevi'); }) }, 'Riapri e correggi'),
      h('button', { className: 'pericolo', onclick: fai(async e => { const b = e.currentTarget || e.target; if (!b.dataset.sicuro) { b.dataset.sicuro = 1; b.textContent = 'Tocca ancora: elimina'; return; } await D.togli(x.id); testa(); paginaCoda(); }) }, 'Elimina')))), v.some(x => x.stato === 'attesa') ? h('button', { className: 'forte largo', onclick: fai(async () => { await manda(true); paginaCoda(); }) }, 'Invia ora') : '');
}
async function manda(voce) { const e = await D.invia(); await testa(); if (voce && e.fermo) avviso(e.fermo, true); return e; }

// ───────── Lotti ─────────
let testo = '';
function lotti() {
  const esito = h('div'); let giro = 0;
  const cerca = async () => { const n = ++giro; esito.replaceChildren(h('p', { className: 'nota' }, 'Cerco…')); try { const r = await D.rpc('cerca_lotti', { p_testo: testo }); if (n !== giro) return;
    esito.replaceChildren(...(r.length ? r.map(l => h('button', { className: 'riga lotto-riga', onclick: () => scheda(l).catch(errore) }, h('span', { className: 'capo' }, h('strong', {}, l.ingrediente), pillola(l.stato)), h('span', {}, `Lotto ${l.codice || '—'} · scad. ${giorno(l.scadenza) || '—'}`), h('small', {}, `${l.fornitore} · ${ora(l.ricevuto_il)}`), l.segnalazioni.length ? h('small', { className: 'segnala' }, '⚠ ' + l.segnalazioni.join(', ')) : null)) : [h('p', { className: 'vuoto' }, 'Nessun lotto trovato.')]), r.length === 500 ? h('p', { className: 'nota' }, 'Mostro i 500 più recenti: restringi la ricerca.') : ''); }
    catch (e) { if (n === giro) { esito.replaceChildren(h('p', { className: 'vuoto' }, e.rete ? 'Senza connessione non posso cercare i lotti.' : e.message)); if (e.accesso) errore(e); } } };
  let t; $('#pagina').replaceChildren(titolo('Lotti'), campo('Cerca', h('input', { type: 'search', id: 'cerca-lotto', value: testo, placeholder: 'Lotto, ingrediente, fornitore, documento', oninput: e => { testo = e.target.value; clearTimeout(t); t = setTimeout(cerca, 250); } })), esito,
    resp() || ruolo() === 'consulente' ? esporta() : ''); cerca();
}
const CAMPI = [['ricevuto_il', 'Ricevuto il', ora], ['ingrediente', 'Ingrediente'], ['codice', 'Lotto'], ['scadenza', 'Scadenza', giorno], ['quantita', 'Quantità', mostra], ['unita', 'Unità'], ['stato', 'Stato'], ['anomalia', 'Anomalia'], ['fornitore', 'Fornitore'], ['documento_tipo', 'Documento'], ['documento_numero', 'Numero'], ['documento_data', 'Data documento', giorno], ['fattura_numero', 'Fattura collegata'], ['operatore', 'Operatore'], ['registrato_il', 'Registrato il', ora], ['segnalazioni', 'Segnalazioni', x => (x || []).join(', ')]];
const cella = (l, [k, , f]) => f ? f(l[k]) : l[k] ?? '';
function esporta() {
  const dal = h('input', { type: 'date', id: 'dal', value: oggi(-30) }), al = h('input', { type: 'date', id: 'al', value: oggi() });
  const prendi = async () => { if (!dal.value || !al.value || dal.value > al.value) throw new Error('Controlla le date'); const r = await D.rpc('esporta_lotti', { p_dal: dal.value, p_al: al.value }); if (!r.length) throw new Error('Nessun lotto in questo periodo'); return r; };
  return h('section', { className: 'scheda' }, h('h2', {}, 'Esporta il registro'), h('div', { className: 'due' }, campo('Dal', dal), campo('Al', al)), h('div', { className: 'azioni' },
    h('button', { onclick: fai(async () => { const r = await prendi(), c = v => { v = String(v); if (/^[=+\-@\t\r]/.test(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; };
      const u = URL.createObjectURL(new Blob(['\ufeff' + [CAMPI.map(x => c(x[1])), ...r.map(l => CAMPI.map(x => c(cella(l, x))))].map(x => x.join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' })), a = h('a', { href: u, download: `lotti_${dal.value}_${al.value}.csv` }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); }) }, 'CSV'),
    h('button', { onclick: fai(async () => { const r = await prendi(); document.querySelector('#stampa')?.remove();
      document.body.append(h('div', { id: 'stampa' }, h('h1', {}, 'Registro dei lotti ricevuti' + (PROVA ? ' (AMBIENTE DI PROVA)' : '')), h('p', {}, `Dal ${giorno(dal.value)} al ${giorno(al.value)} · ${r.length} lotti · generato il ${ora(new Date())}`), h('table', {}, h('thead', {}, h('tr', {}, CAMPI.map(x => h('th', {}, x[1])))), h('tbody', {}, r.map(l => h('tr', {}, CAMPI.map(x => h('td', {}, cella(l, x))))))))); window.print(); }) }, 'PDF (stampa)'),
    h('button', { onclick: fai(async () => { const r = await D.rpc('eventi_verifica'); avviso(r == null ? 'Registro delle modifiche integro' : `Il registro risulta alterato dall’evento ${r}`, r != null); }) }, 'Verifica integrità')));
}
const NOMI = { codice: 'Lotto', scadenza: 'Scadenza', quantita: 'Quantità', unita: 'Unità', temperatura: 'Temperatura', stato: 'Stato', ingrediente_id: 'Ingrediente', fattura_id: 'Fattura collegata' };
const AZIONI = { 'lotti: crea': 'Lotto registrato', 'lotti: corregge': 'Correzione', 'lotti: blocca': 'Lotto bloccato', 'lotti: libera': 'Lotto liberato', 'ricevimenti: crea': 'Ricevimento registrato', 'ricevimenti: collega fattura': 'Fattura collegata' };
async function scheda(l) {
  const st = await D.rpc('storico_lotto', { p_id: l.id }); if (vista !== 'lotti') return;
  const ora_ = [...st].reverse().find(e => e.azione.startsWith('lotti')).dopo, ric = st.find(e => e.azione === 'ricevimenti: crea').dopo, modulo = h('div');
  const rifai = async msg => { const g = new Date(l.ricevuto_il).toLocaleDateString('sv-SE', { timeZone: 'Europe/Rome' }), r = (await D.rpc('cerca_lotti', { p_testo: '', p_dal: g, p_al: g })).find(x => x.id === l.id); avviso(msg); r ? await scheda(r) : lotti(); };
  const valore = (k, v) => v == null ? '—' : k === 'scadenza' ? giorno(v) : k === 'ingrediente_id' ? nomeIng(ingrediente(v)) || v : mostra(v);
  const cambiaStato = s => { const mot = h('textarea', { name: 'motivo', rows: 2 }); modulo.replaceChildren(h('form', { className: 'scheda', onsubmit: fai(async () => { await D.rpc('stato_lotto', { p_id: l.id, p_stato: s, p_motivo: mot.value }); await rifai(s === 'bloccato' ? 'Lotto bloccato' : 'Lotto liberato'); }) }, h('h2', {}, s === 'bloccato' ? 'Blocca il lotto' : 'Rendi disponibile'), campo('Motivo', mot), h('button', { className: 'forte' }, 'Conferma'))); mot.focus(); };
  const correggi = () => { const c = { ingrediente_id: sceltaIng(ora_.ingrediente_id, {}), codice: h('input', { name: 'codice', value: ora_.codice || '' }), scadenza: h('input', { name: 'scadenza', type: 'date', value: ora_.scadenza || '' }), quantita: h('input', { name: 'quantita', inputMode: 'decimal', value: mostra(ora_.quantita) }), unita: h('input', { name: 'unita', value: ora_.unita }), temperatura: h('input', { name: 'temperatura', value: mostra(ora_.temperatura) }) }, mot = h('textarea', { name: 'motivo', rows: 2 });
    modulo.replaceChildren(h('form', { className: 'scheda', noValidate: true, onsubmit: fai(async () => { const d = {}; for (const [k, e] of Object.entries(c)) { let v = e.value.trim(); if (k === 'quantita' || k === 'temperatura') { const n = numero(v); if (n === null && (v || k === 'quantita')) throw new Error(`${NOMI[k]} non valida`); v = n; } else v = v || null; if (k === 'ingrediente_id' && !v) continue; if (v !== (ora_[k] ?? null)) d[k] = v; }
      if (!Object.keys(d).length) throw new Error('Non hai cambiato nulla'); if (!mot.value.trim()) throw new Error('Scrivi il motivo della correzione'); await D.rpc('correggi_lotto', { p_id: l.id, p_dati: d, p_motivo: mot.value }); await rifai('Correzione registrata'); }) }, h('h2', {}, 'Correggi'), Object.entries(c).map(([k, e]) => campo(NOMI[k], e)), campo('Motivo', mot), h('button', { className: 'forte' }, 'Salva correzione'))); };
  const collega = fai(async () => { const d = await D.rpc('documenti_fornitore', { p_fornitore: ric.fornitore_id }); if (!d.length) throw new Error('Nessuna fattura registrata per questo fornitore'); const s = scelta(d.map(x => [x.fattura_id, `${x.numero || 'senza numero'} del ${giorno(x.data)}`]), d[0].fattura_id, { name: 'fattura' });
    modulo.replaceChildren(h('form', { className: 'scheda', onsubmit: fai(async () => { await D.rpc('collega_fattura', { p_ricevimento: ric.id, p_fattura: Number(s.value) }); await rifai('Fattura collegata'); }) }, h('h2', {}, 'Collega la fattura'), campo('Fattura', s), h('button', { className: 'forte' }, 'Collega'))); });
  const puòScrivere = ruolo() !== 'consulente', mio = ric.operatore === D.sessione().utente;
  const dato = (t, v) => h('div', {}, h('dt', {}, t), h('dd', {}, v || '—'));
  $('#pagina').replaceChildren(indietro('Lotti', lotti), h('div', { className: 'capo titolo' }, h('h1', {}, l.ingrediente), pillola(l.stato)), l.segnalazioni.length ? h('p', { className: 'attenzione' }, '⚠ ' + l.segnalazioni.join(', ')) : '',
    h('section', { className: 'scheda' }, h('dl', {}, dato('Lotto', l.codice), dato('Scadenza', giorno(l.scadenza)), dato('Quantità', `${mostra(l.quantita)} ${l.unita}`), dato('Temperatura', ora_.temperatura == null ? '' : mostra(ora_.temperatura) + ' °C'), dato('Fornitore', l.fornitore), dato('Documento', l.documento_tipo === 'nessuno' ? 'Nessuno' : `${l.documento_tipo.toUpperCase().replace('FATTURA', 'Fattura')} ${l.documento_numero}${l.documento_data ? ' del ' + giorno(l.documento_data) : ''}`), dato('Fattura collegata', l.fattura_numero), dato('Ricevuto', ora(l.ricevuto_il)), dato('Operatore', l.operatore), l.anomalia && dato('Anomalia', l.anomalia)),
      ora_.foto && h('button', { onclick: fai(async e => { const b = e.currentTarget, u = await D.foto(ora_.foto); b.replaceWith(h('img', { src: u, alt: 'Etichetta', className: 'etichetta' })); }) }, 'Mostra foto etichetta')),
    puòScrivere ? h('div', { className: 'azioni' }, (mio || resp()) && h('button', { onclick: correggi }, 'Correggi'), l.stato === 'disponibile' && h('button', { onclick: () => cambiaStato('bloccato') }, 'Blocca'), l.stato === 'bloccato' && resp() && h('button', { onclick: () => cambiaStato('disponibile') }, 'Rendi disponibile'), resp() && !l.fattura_numero && h('button', { onclick: collega }, 'Collega fattura')) : '', modulo,
    h('section', { className: 'scheda' }, h('h2', {}, 'Storico'), h('ol', { className: 'storico' }, st.map(e => h('li', {}, h('strong', {}, AZIONI[e.azione] || e.azione), h('small', {}, `${ora(e.quando)} · ${e.chi || '—'}`), e.prima && Object.keys(NOMI).filter(k => k in e.dopo && JSON.stringify(e.prima[k]) !== JSON.stringify(e.dopo[k])).map(k => h('p', {}, `${NOMI[k]}: ${valore(k, e.prima[k])} → ${valore(k, e.dopo[k])}`)), e.motivo && h('p', { className: 'nota' }, 'Motivo: ' + e.motivo))))));
  scrollTo(0, 0);
}

// ───────── Ingredienti e abbinamenti ─────────
let filtro = '', parte = 'ingredienti';
const schedeArchivio = () => h('div', { className: 'schede' }, [['ingredienti', 'Ingredienti'], ['fornitori', 'Fornitori']].map(([v, t]) => h('button', { 'aria-pressed': String(parte === v), onclick: () => { parte = v; archivio(); } }, t)));
const archivio = () => parte === 'fornitori' ? fornitori() : ingredienti();
function fornitori() { $('#pagina').replaceChildren(titolo('Archivio'), schedeArchivio(), ruolo() === 'amministratore' ? h('div', { className: 'azioni' }, h('button', { className: 'forte', onclick: () => visibili().catch(errore) }, 'Scegli chi vedono gli operatori')) : '', h('section', { className: 'scheda' }, cercaFornitore(f => fornitore(f).catch(errore), true))); }
async function visibili() {
  const v = await D.rpc('fornitori_scelta'); if (vista !== 'archivio') return; const prima = !v.some(f => f.produzione), scelti = new Set(v.filter(f => prima ? f.proposto : f.produzione).map(f => f.id)); let q = '', solo = false;
  const elenco = h('div'), salva = h('button', { className: 'forte largo', onclick: fai(async () => { const n = await D.rpc('imposta_fornitori', { p_ids: [...scelti] }); await D.aggiornaMemoria(); avviso(`Gli operatori vedono ${conta(n, 'fornitore', 'fornitori')}`); fornitori(); scrollTo(0, 0); }) }), testo = () => { salva.textContent = `Salva (${conta(scelti.size, 'fornitore', 'fornitori')})`; };
  const vedi = () => { const r = v.filter(f => `${f.nome} ${f.categoria || ''}`.toLowerCase().includes(q) && (!solo || scelti.has(f.id))); elenco.replaceChildren(...(r.length ? r.map(f => h('label', { className: 'spunta voce' }, h('input', { type: 'checkbox', checked: scelti.has(f.id), onchange: e => { e.target.checked ? scelti.add(f.id) : scelti.delete(f.id); testo(); } }), h('span', {}, h('strong', {}, f.nome), h('small', {}, f.categoria || 'senza categoria')))) : [h('p', { className: 'vuoto' }, 'Nessun fornitore trovato.')])); };
  $('#pagina').replaceChildren(indietro('Fornitori', fornitori), titolo('Fornitori di produzione', 'Gli operatori vedono solo quelli con la spunta.'), prima ? h('p', { className: 'attenzione' }, 'Ho già messo la spunta a merce, latticini e pasticceria, secondo le categorie di Ceraldi Fatture. È una proposta: controlla e salva.') : '',
    h('section', { className: 'scheda' }, campo('Cerca', h('input', { type: 'search', id: 'cerca-visibili', placeholder: 'Nome o categoria', oninput: e => { q = e.target.value.trim().toLowerCase(); vedi(); } })), h('label', { className: 'spunta' }, h('input', { type: 'checkbox', onchange: e => { solo = e.target.checked; vedi(); } }), h('span', {}, 'Mostra solo quelli scelti')), elenco), h('div', { className: 'fisso' }, salva)); testo(); vedi(); scrollTo(0, 0);
}
async function fornitore(f) {
  const [p, l] = await Promise.all([D.rpc('prodotti_fornitore', { p_fornitore: f.id }), D.rpc('cerca_lotti', { p_testo: f.nome })]); if (vista !== 'archivio') return;
  const suoi = l.filter(x => x.fornitore === f.nome), elenco = h('div'), vedi = t => { const q = t.trim().toLowerCase(), r = p.filter(x => `${x.descrizione} ${x.codice || ''} ${nomeIng(ingrediente(x.ingrediente_id))}`.toLowerCase().includes(q));
    elenco.replaceChildren(...(r.length ? r.map(x => h('div', { className: 'voce' }, h('strong', {}, x.descrizione), h('small', {}, [x.codice && 'cod. ' + x.codice.toUpperCase(), `in ${x.volte} ${x.volte === 1 ? 'fattura' : 'fatture'}`, x.ultima && 'ultima ' + giorno(x.ultima)].filter(Boolean).join(' · ')), h('small', { className: x.ingrediente_id ? '' : 'segnala' }, x.ingrediente_id ? '✓ ' + nomeIng(ingrediente(x.ingrediente_id)) : 'Da abbinare'))) : [h('p', { className: 'vuoto' }, 'Nessun prodotto.')])); };
  $('#pagina').replaceChildren(indietro('Fornitori', fornitori), titolo(f.nome), h('div', { className: 'azioni' }, ruolo() !== 'consulente' && h('button', { className: 'forte', onclick: () => { if (M && (M.fornitore || M.lotti.some(x => x.codice || x.quantita))) { avviso('C’è già un ricevimento aperto: completalo o annullalo', true); return vai('ricevi'); } M = nuovo(); M.fornitore = f; riepilogo = null; ricorda(); vai('ricevi'); } }, 'Ricevi merce'), resp() && p.length > 0 && h('button', { onclick: () => abbina(f).catch(errore) }, 'Abbina righe fattura')),
    h('section', { className: 'scheda' }, h('h2', {}, `Prodotti nelle fatture (${p.length})`), p.length > 8 && campo('Cerca prodotto', h('input', { type: 'search', oninput: e => vedi(e.target.value) })), elenco),
    h('section', { className: 'scheda' }, h('h2', {}, `Lotti ricevuti (${suoi.length})`), suoi.length ? suoi.slice(0, 50).map(x => h('button', { className: 'riga', onclick: () => { vista = 'lotti'; disegna(); scheda(x).catch(errore); } }, h('span', { className: 'capo' }, h('strong', {}, x.ingrediente), pillola(x.stato)), h('small', {}, `Lotto ${x.codice || '—'} · ${ora(x.ricevuto_il)}`))) : h('p', { className: 'vuoto' }, 'Nessun lotto ancora.')));
  vedi(''); scrollTo(0, 0);
}
function ingredienti() {
  const elenco = h('div'), vedi = () => { const q = filtro.trim().toLowerCase(), r = D.memoria().ingredienti.filter(i => nomeIng(i).toLowerCase().includes(q)); elenco.replaceChildren(...(r.length ? r.map(i => h('button', { className: 'riga', onclick: () => resp() && moduloIng(i), disabled: !resp() }, h('span', { className: 'capo' }, h('strong', {}, nomeIng(i)), pillola(i.stato)), h('small', {}, [`misurato in ${i.unita_base}`, i.conservazione].filter(Boolean).join(' · ')))) : [h('p', { className: 'vuoto' }, 'Nessun ingrediente.')])); };
  $('#pagina').replaceChildren(titolo('Archivio'), schedeArchivio(), resp() ? h('div', { className: 'azioni' }, h('button', { className: 'forte', onclick: () => moduloIng(null) }, '+ Nuovo'), h('button', { onclick: () => abbina() }, 'Abbina righe fattura')) : '', campo('Cerca', h('input', { type: 'search', value: filtro, oninput: e => { filtro = e.target.value; vedi(); } })), elenco); vedi();
}
function moduloIng(i) {
  const f = k => h('input', { name: k, value: i?.[k] || '', autocomplete: 'off' }), c = { nome: f('nome'), marchio: f('marchio'), produttore: f('produttore'), ean: f('ean'), unita_base: scelta([['', 'Scegli…'], ['g', 'Peso (g)'], ['ml', 'Volume (ml)'], ['pz', 'Pezzi']], i?.unita_base, { name: 'unita_base' }), conservazione: f('conservazione'), note: h('textarea', { name: 'note', rows: 2, value: i?.note || '' }) }, mot = h('textarea', { name: 'motivo', rows: 2 });
  const fatto = async t => { await D.aggiornaMemoria(); avviso(t); ingredienti(); };
  const stato = s => fai(async () => { await D.rpc('stato_ingrediente', { p_id: i.id, p_versione: i.versione, p_stato: s, p_motivo: mot.value }); await fatto(s === 'approvato' ? 'Ingrediente approvato' : 'Ingrediente disattivato'); });
  $('#pagina').replaceChildren(indietro('Ingredienti', ingredienti), h('div', { className: 'capo titolo' }, h('h1', {}, i ? nomeIng(i) : 'Nuovo ingrediente'), i && pillola(i.stato)), h('form', { className: 'scheda', onsubmit: fai(async () => { if (!c.nome.value.trim()) throw new Error('Scrivi il nome'); if (!c.unita_base.value) throw new Error('Scegli come si misura'); if (i && !mot.value.trim()) throw new Error('Scrivi il motivo della modifica');
      await D.rpc('salva_ingrediente', { p_id: i?.id ?? null, p_dati: { ...Object.fromEntries(Object.entries(c).map(([k, e]) => [k, e.value])), catalogo_id: i?.catalogo_id ?? null, versione: i?.versione }, p_motivo: i ? mot.value : null }); await fatto('Ingrediente salvato'); }) },
    campo('Nome', c.nome), campo('Marchio', c.marchio), campo('Produttore', c.produttore), campo('Codice a barre', c.ean), campo('Si misura in', c.unita_base), campo('Conservazione', c.conservazione, 'Solo ciò che è scritto in etichetta o scheda tecnica.'), campo('Note', c.note), i && campo('Motivo della modifica', mot), i?.stato === 'approvato' && h('p', { className: 'nota' }, 'Salvando, l’ingrediente torna «da approvare».'), h('button', { className: 'forte' }, 'Salva'),
    i && h('div', { className: 'azioni' }, i.stato !== 'approvato' && h('button', { type: 'button', onclick: stato('approvato') }, 'Approva'), i.stato !== 'disattivato' && h('button', { type: 'button', className: 'pericolo', onclick: stato('disattivato') }, 'Disattiva'))));
}
async function abbina(forn, doc) {
  const P = $('#pagina'), capo = [indietro(forn ? 'Altro fornitore' : 'Ingredienti', () => forn ? abbina() : ingredienti()), titolo('Abbina righe fattura', 'L’app propone, tu confermi. Nessun abbinamento è automatico.')];
  if (!forn) return P.replaceChildren(...capo, h('section', { className: 'scheda' }, cercaFornitore(f => abbina(f).catch(errore))));
  const d = await D.rpc('documenti_fornitore', { p_fornitore: forn.id }); doc ||= d[0]?.fattura_id;
  const righe = doc ? await D.rpc('righe_documento', { p_fattura: doc, p_fornitore: forn.id }) : []; if (vista !== 'archivio') return;
  P.replaceChildren(...capo, h('section', { className: 'scheda' }, h('h2', {}, forn.nome), d.length ? campo('Fattura', scelta(d.map(x => [x.fattura_id, `${x.numero || 'senza numero'} del ${giorno(x.data)}`]), doc, { onchange: e => abbina(forn, Number(e.target.value)).catch(errore) })) : h('p', {}, 'Nessuna fattura per questo fornitore.')),
    ...righe.filter(r => r.merce).map(r => { const s = sceltaIng(r.ingrediente_id, {}, r.suggerimenti || []), mot = h('input', { placeholder: 'Obbligatorio se cambi un abbinamento' });
      return h('form', { className: 'scheda abbina', onsubmit: fai(async () => { if (!s.value) throw new Error('Scegli un ingrediente'); await D.rpc('conferma_abbinamento', { p_riga: r.riga_id, p_fornitore: forn.id, p_ingrediente: s.value, p_motivo: mot.value || null }); avviso('Abbinamento confermato'); await abbina(forn, doc); }) }, h('strong', {}, r.descrizione), h('small', {}, [r.codice && 'cod. ' + r.codice, r.quantita != null && `${mostra(r.quantita)} ${r.unita || '(unità mancante)'}`].filter(Boolean).join(' · ')), h('p', { className: r.ingrediente_id ? 'nota' : 'segnala' }, r.ingrediente_id ? '✓ Confermato' : 'Da abbinare'), campo('Ingrediente', s), r.ingrediente_id && campo('Motivo del cambio', mot), h('button', {}, r.ingrediente_id ? 'Cambia' : 'Conferma')); }));
}

// ───────── Utenti ─────────
const RUOLI = [['operatore', 'Operatore'], ['responsabile', 'Responsabile HACCP'], ['amministratore', 'Amministratore'], ['consulente', 'Consulente (sola lettura)']];
async function utenti() {
  const m = await D.tabella('membri?select=*&order=nome'); if (vista !== 'utenti') return;
  const modulo = x => { const e = h('input', { type: 'email', name: 'email' }), n = h('input', { name: 'nome', value: x?.nome || '' }), r = scelta(RUOLI, x?.ruolo || 'operatore', { name: 'ruolo' }), a = scelta([['si', 'Abilitato'], ['no', 'Disabilitato']], x && !x.attivo ? 'no' : 'si', { name: 'attivo' }), mot = h('input', { name: 'motivo' });
    return h('form', { className: 'scheda', onsubmit: fai(async () => { if (!n.value.trim() || !mot.value.trim()) throw new Error('Scrivi nome e motivo'); const id = x?.utente || await D.rpc('utente_da_email', { p_email: e.value }); if (!id) throw new Error('Nessun account con questa email: va prima creato'); await D.rpc('imposta_membro', { p_utente: id, p_nome: n.value, p_ruolo: r.value, p_attivo: a.value === 'si', p_motivo: mot.value }); avviso('Salvato'); await utenti(); }) }, h('h2', {}, x ? x.nome : 'Aggiungi una persona'), !x && campo('Email dell’account', e), campo('Nome', n), campo('Ruolo', r), campo('Accesso', a), campo('Motivo', mot), h('button', {}, 'Salva')); };
  $('#pagina').replaceChildren(titolo('Utenti'), ...m.map(x => x.utente === D.sessione().utente ? h('section', { className: 'scheda' }, h('h2', {}, x.nome), h('p', {}, 'Sei tu: il tuo ruolo può cambiarlo solo un altro amministratore.')) : modulo(x)), modulo(null));
}

// ───────── Cornice ─────────
let vista = 'ricevi';
const PAGINE = { ricevi, lotti, archivio, utenti: () => utenti().catch(errore), coda: () => paginaCoda().catch(errore) };
const vai = v => { vista = v; disegna(); scrollTo(0, 0); };
const fuori = async () => { clearTimeout(tBozza); await D.esci(); M = riepilogo = null; disegna(); };
async function testa() {
  const n = D.sessione() ? (await D.coda().catch(() => [])).length : 0, s = D.sessione();
  $('#testa').replaceChildren(h('strong', {}, 'Food Control'), s ? h('span', {}, n ? h('button', { className: 'coda', onclick: () => vai('coda') }, `${n} da inviare`) : null, !navigator.onLine && h('em', {}, 'senza rete'), h('button', { className: 'piatto', onclick: fuori }, 'Esci')) : '');
}
let permesso = null;
function paginaPassword() {
  const a = h('input', { type: 'password', name: 'nuova', autocomplete: 'new-password' }), b = h('input', { type: 'password', name: 'ripeti', autocomplete: 'new-password' });
  $('#pagina').replaceChildren(titolo('Nuova password', 'Almeno 10 caratteri, diversa da quella delle altre app.'), h('form', { className: 'scheda', onsubmit: fai(async () => { if (a.value.length < 10) throw new Error('Servono almeno 10 caratteri'); if (a.value !== b.value) throw new Error('Le due password non coincidono'); await D.nuovaPassword(permesso, a.value); permesso = null; avviso('Password salvata'); await avvia(); }) },
    campo('Nuova password', a), campo('Ripeti la password', b), h('button', { className: 'forte' }, 'Salva ed entra'), h('button', { type: 'button', className: 'piatto', onclick: () => { permesso = null; disegna(); } }, 'Annulla')));
}
// Il link dell'email: il permesso si legge una volta e sparisce subito dall'indirizzo.
function leggiLink() {
  const q = new URLSearchParams(location.hash.slice(1)); if (!q.has('access_token') && !q.has('error')) return;
  history.replaceState(null, '', location.pathname);
  if (q.get('type') === 'recovery') { permesso = q.get('access_token'); D.esci(); } else if (q.has('error')) avviso('Link scaduto o già usato: chiedine uno nuovo', true);
}
addEventListener('hashchange', () => { leggiLink(); disegna(); });
function disegna() {
  testa(); const s = D.sessione(), P = $('#pagina'); $('#menu').replaceChildren();
  if (permesso) return paginaPassword();
  if (!s) { const e = h('input', { type: 'email', name: 'email', autocomplete: 'username', required: true }), p = h('input', { type: 'password', name: 'password', autocomplete: 'current-password', required: true });
    return P.replaceChildren(titolo('Entra'), h('form', { className: 'scheda', onsubmit: fai(async () => { try { await D.entra(e.value.trim(), p.value); } catch (x) { throw x.rete ? new Error(x.message) : x; } await avvia(); }) }, campo('Email', e), campo('Password', p), h('button', { className: 'forte' }, 'Entra'), h('button', { type: 'button', className: 'piatto', onclick: fai(async () => { if (!e.value.trim() || !e.checkValidity()) throw new Error('Scrivi prima la tua email'); await D.recupera(e.value.trim()); avviso('Se l’account esiste, riceverai un’email con il link'); }) }, 'Password dimenticata?'))); }
  if (!D.memoria()) return P.replaceChildren(titolo('Un momento…'), h('p', { className: 'vuoto', id: 'attesa' }, 'Carico i dati.'), h('div', { className: 'azioni' }, h('button', { onclick: () => avvia() }, 'Riprova'), h('button', { onclick: fuori }, 'Esci e cambia account')));
  if (ruolo() === 'consulente' && vista === 'ricevi') vista = 'lotti'; if (vista === 'utenti' && ruolo() !== 'amministratore') vista = 'lotti';
  $('#menu').append(...[ruolo() !== 'consulente' && ['ricevi', 'Ricevi'], ['lotti', 'Lotti'], ['archivio', 'Archivio'], ruolo() === 'amministratore' && ['utenti', 'Utenti']].filter(Boolean).map(([v, t]) => h('button', { onclick: () => vai(v), 'aria-current': vista === v ? 'page' : null }, t)));
  PAGINE[vista]();
}
async function avvia() {
  if (!D.sessione()) return disegna();
  const io = D.sessione().utente, prima = D.memoria(); M = null; riepilogo = null;
  const b = await D.bozza().catch(() => null); if (b?.m && D.sessione()?.utente === io) M = b.m;
  disegna();
  try { await D.aggiornaMemoria(); if (!prima || prima.ruolo !== ruolo()) disegna(); else if (vista === 'ricevi' && !riepilogo && !M?.fornitore && !$('#cerca-fornitore')?.value && JSON.stringify(prima.fornitori) !== JSON.stringify(D.memoria().fornitori)) ricevi(); await manda(); }
  catch (e) { if (e.escluso || (e.accesso && !D.sessione())) { disegna(); const a = $('#attesa'); if (a) { a.textContent = `${e.message}.${D.sessione() ? ` Accesso eseguito con ${D.sessione().email}.` : ''}`; $('#pagina h1').textContent = 'Accesso non abilitato'; } else avviso(e.message, true); } else if (!prima) { const a = $('#attesa'); if (a) a.textContent = e.message + '.'; } }
}
const sveglia = () => { testa(); if (D.sessione() && navigator.onLine) manda().then(e => { if (vista === 'coda' && Object.keys(e).length) paginaCoda(); if (riepilogo?.attesa && Object.values(e).some(x => x?.id)) { riepilogo = Object.values(e).find(x => x?.id); if (vista === 'ricevi') ricevi(); } }).catch(() => {}); };
addEventListener('online', sveglia); addEventListener('offline', testa); document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sveglia()); setInterval(sveglia, 60000);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
navigator.storage?.persist?.().catch(() => {});
leggiLink();
avvia();
