// Accesso, chiamate al server, memoria del telefono e coda delle registrazioni.
import { URL_BASE, CHIAVE, PREFISSO } from './config.js';
const leggi = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
const scrivi = (k, v) => v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v));

export class Errore extends Error { constructor(m, d = {}) { super(m); Object.assign(this, d); } }
const rete = async (url, o) => { try { return await fetch(url, { ...o, signal: AbortSignal.timeout(o.tempo || 20000) }); } catch { throw new Errore('Connessione assente', { rete: true }); } };

// ── Accesso ──
export const sessione = () => leggi(PREFISSO + '.sessione');
const salvaSessione = s => scrivi(PREFISSO + '.sessione', s && { token: s.access_token, rinnovo: s.refresh_token, scade: Date.now() + s.expires_in * 1000, utente: s.user.id, email: s.user.email });
async function gettone(tipo, corpo) {
  const r = await rete(`${URL_BASE}/auth/v1/token?grant_type=${tipo}`, { method: 'POST', headers: { apikey: CHIAVE, 'content-type': 'application/json' }, body: JSON.stringify(corpo) });
  if (r.ok) return salvaSessione(await r.json());
  if (r.status === 429 || r.status >= 500) throw new Errore('Servizio momentaneamente non disponibile', { rete: true });
  throw new Errore(tipo === 'password' ? 'Email o password non corretti' : 'Accesso scaduto: entra di nuovo', { accesso: true });
}
export const entra = (email, password) => gettone('password', { email, password });
// Password dimenticata: l'email porta a questa pagina con un permesso temporaneo, che non viene mai salvato sul telefono.
export async function recupera(email) {
  const r = await rete(`${URL_BASE}/auth/v1/recover?redirect_to=${encodeURIComponent(location.origin + location.pathname)}`, { method: 'POST', headers: { apikey: CHIAVE, 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
  if (r.status === 429) throw new Errore('Troppe richieste: riprova più tardi'); if (!r.ok) throw new Errore('Invio non riuscito: riprova più tardi');
}
export async function nuovaPassword(permesso, password) {
  const r = await rete(`${URL_BASE}/auth/v1/user`, { method: 'PUT', headers: { apikey: CHIAVE, authorization: `Bearer ${permesso}`, 'content-type': 'application/json' }, body: JSON.stringify({ password }) }), d = await r.json().catch(() => ({}));
  if (r.ok) return entra(d.email, password);
  throw new Errore(d.error_code === 'same_password' ? 'È uguale alla password attuale: scegline un’altra, oppure entra con quella' : d.error_code === 'weak_password' ? 'Password troppo debole: scegline una più lunga' : r.status === 401 || r.status === 403 ? 'Link scaduto: chiedine uno nuovo' : 'Password non salvata: riprova');
}
export async function esci() {
  const s = sessione(); scrivi(PREFISSO + '.sessione', null); scrivi(PREFISSO + '.memoria', null);
  if (s) rete(`${URL_BASE}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: CHIAVE, authorization: `Bearer ${s.token}` } }).catch(() => {});
}
// Un solo rinnovo alla volta, anche con più schede aperte.
const rinnova = vecchio => navigator.locks.request(PREFISSO + '.rinnovo', async () => {
  const s = sessione(); if (!s) throw new Errore('Entra di nuovo', { accesso: true });
  if (s.token !== vecchio) return;
  try { await gettone('refresh_token', { refresh_token: s.rinnovo }); } catch (e) { if (e.accesso) scrivi(PREFISSO + '.sessione', null); throw e; }
});
async function chiama(via, o = {}, riprova = true) {
  let s = sessione(); if (!s) throw new Errore('Entra di nuovo', { accesso: true });
  if (s.scade - Date.now() < 60000) { await rinnova(s.token); s = sessione(); }
  const r = await rete(URL_BASE + via, { ...o, headers: { apikey: CHIAVE, authorization: `Bearer ${s.token}`, ...o.headers } });
  if (r.ok) return r;
  if (r.status === 401 && riprova) { await rinnova(s.token); return chiama(via, o, false); }
  const d = await r.json().catch(() => ({}));
  if (r.status === 401) throw new Errore('Accesso scaduto: entra di nuovo', { accesso: true });
  if (r.status === 429 || r.status >= 500) throw new Errore('Servizio momentaneamente non disponibile', { rete: true });
  const m = d.code === '23505' && /ingredienti/.test(d.message) ? 'Esiste già un ingrediente con questo nome e marchio' : /^(23|22)/.test(d.code || '') && !/presente con dati diversi/.test(d.message) ? 'Dati non validi: controlla i campi' : d.message || 'Operazione non riuscita';
  throw new Errore(m, { codice: d.code, stato: r.status, doppio: d.statusCode === '409' || d.error === 'Duplicate' });
}
export const rpc = async (nome, dati = {}) => {
  const t = await (await chiama(`/rest/v1/rpc/${nome}`, { method: 'POST', headers: { 'content-type': 'application/json', 'content-profile': 'food' }, body: JSON.stringify(dati) })).text();
  return t ? JSON.parse(t) : null;
};
export const tabella = async via => (await chiama(`/rest/v1/${via}`, { headers: { 'accept-profile': 'food' } })).json();
export const foto = async via => URL.createObjectURL(await (await chiama(`/storage/v1/object/authenticated/food-foto/${via}`)).blob());

// ── Elenchi tenuti sul telefono per lavorare senza rete (nessun importo) ──
export const memoria = () => { const m = leggi(PREFISSO + '.memoria'); return m && m.utente === sessione()?.utente ? m : null; };
export async function aggiornaMemoria() {
  const utente = sessione()?.utente, ruolo = await rpc('ruolo');
  if (!ruolo) { scrivi(PREFISSO + '.memoria', null); throw new Errore('Il tuo account non è abilitato a Food Control', { escluso: true }); }
  const [fornitori, ingredienti] = await Promise.all([rpc('elenco_fornitori'), tabella('ingredienti?select=*&order=nome')]);
  if (sessione()?.utente === utente) scrivi(PREFISSO + '.memoria', { utente, ruolo, fornitori, ingredienti, quando: Date.now() });
}

// ── Coda: ogni registrazione sta sul telefono finché il server non la conferma ──
const db = () => new Promise((ok, no) => { const r = indexedDB.open(PREFISSO, 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('coda', { keyPath: 'id' }); r.result.createObjectStore('bozza', { keyPath: 'utente' }); };
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
async function op(negozio, modo, f) { const d = await db(); try { return await new Promise((ok, no) => { const t = d.transaction(negozio, modo), r = f(t.objectStore(negozio)); t.oncomplete = () => ok(r?.result); t.onerror = t.onabort = () => no(t.error); }); } finally { d.close(); } }
export const coda = async () => (await op('coda', 'readonly', s => s.getAll())).filter(x => x.utente === sessione()?.utente).sort((a, b) => a.creato - b.creato);
export const accoda = (dati, foto) => op('coda', 'readwrite', s => s.put({ id: dati.id, utente: sessione().utente, dati, foto, stato: 'attesa', creato: Date.now() }));
export const togli = id => op('coda', 'readwrite', s => s.delete(id));
export const riprovaVoce = async v => op('coda', 'readwrite', s => s.put({ ...v, stato: 'attesa', errore: null }));
export const bozza = () => op('bozza', 'readonly', s => s.get(sessione().utente));
export const salvaBozza = m => op('bozza', 'readwrite', s => m ? s.put({ utente: sessione().utente, m }) : s.delete(sessione().utente));

// Un invio in sottofondo può aver già spedito la registrazione: l'esito si legge qui, non si deduce.
const fatti = {};
export async function esito(id) { if (fatti[id]) return fatti[id]; const v = (await coda()).find(x => x.id === id); return v ? (v.stato === 'errore' ? { errore: v.errore } : null) : { id }; }
// Ritorna gli esiti per codice. L'invio ripetuto è sicuro: il server riconosce il codice della registrazione.
export const invia = () => navigator.locks.request(PREFISSO + '.invio', async () => {
  const esiti = {}, io = sessione()?.utente;
  for (const v of await coda()) {
    if (v.stato !== 'attesa') continue;
    if (sessione()?.utente !== io) break;
    try {
      for (const [lotto, f] of Object.entries(v.foto || {})) {
        try { await chiama(`/storage/v1/object/food-foto/${v.utente}/${lotto}.jpg`, { method: 'POST', headers: { 'content-type': f.tipo }, body: f.byte, tempo: 60000 }); }
        catch (e) { if (!e.doppio) throw e; }
      }
      esiti[v.id] = fatti[v.id] = await rpc('registra_ricevimento', { p: v.dati });
      await togli(v.id);
    } catch (e) {
      if (e.rete || e.accesso) { esiti.fermo = e.message; break; }
      await op('coda', 'readwrite', s => s.put({ ...v, stato: 'errore', errore: e.message }));
      esiti[v.id] = { errore: e.message };
    }
  }
  return esiti;
});
