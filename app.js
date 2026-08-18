(function () {
'use strict';

/* =====================================================================
   Fanta Mantra Manager — app.js
   Richiede, caricati via CDN in index.html:
     - @supabase/supabase-js v2  (global: window.supabase)
     - SheetJS / xlsx            (global: window.XLSX)
   L'intero codice vive in una IIFE: nessuna variabile globale propria,
   così non collide con i global esposti dalle librerie CDN.
   ===================================================================== */

/* ---------------- Config ---------------- */
const LS_KEY = 'fantaMantraConfig';
const HARDCODED = window.FANTA_CONFIG || {}; // opzionale: configurazione statica

let config = { ...HARDCODED };
try {
  const stored = JSON.parse(localStorage.getItem(LS_KEY) || '{}');
  config = { ...HARDCODED, ...stored };
  // Le credenziali statiche (FANTA_CONFIG in index.html) hanno sempre la
  // precedenza: l'app parte sempre già configurata.
  if (HARDCODED.supabaseUrl) config.supabaseUrl = HARDCODED.supabaseUrl;
  if (HARDCODED.supabaseAnonKey) config.supabaseAnonKey = HARDCODED.supabaseAnonKey;
} catch (e) { /* ignora localStorage corrotto */ }

let supabaseClient = null;   // istanza del client Supabase (evita il nome globale "supabase")
let teams = [];                  // [{ id, nome }]
let playersById = new Map();     // id -> giocatore (stato editabile)
let dirtyIds = new Set();        // id con modifiche non salvate
let parsedRows = null;           // righe lette dal file xlsx
let parsedSheetName = null;      // nome del foglio da cui sono state lette
let currentUser = null;          // utente autenticato (admin)
let isAdmin = false;             // true se loggato come admin

const CONTRATTI = ['2ANNI', 'U21', '3ANNI', 'ESTERO', 'ACQ'];
const NUOVI_CONTRATTI = [...CONTRATTI, 'NOCONF'];

/* ---------------- Utility ---------------- */
const $  = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(s) {
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function fmtNum(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return isNaN(n) ? String(v) : n.toLocaleString('it-IT', { maximumFractionDigits: 2 });
}

function toast(msg, type = 'info') {
  const el = document.createElement('div');
  el.className = 'toast ' + type;
  el.textContent = msg;
  $('#toasts').appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => {
    el.classList.remove('show');
    setTimeout(() => el.remove(), 300);
  }, 3800);
}

function setStatus(text, ok) {
  const el = $('#conn-status');
  el.classList.toggle('online', !!ok);
  el.classList.toggle('offline', !ok);
  el.querySelector('.label').textContent = text;
}

function saveConfig() { localStorage.setItem(LS_KEY, JSON.stringify(config)); }

function hasConfig() { return !!(config.supabaseUrl && config.supabaseAnonKey); }

function getClient() {
  if (typeof window.supabase === 'undefined') {
    throw new Error('Libreria supabase-js non caricata (controlla la connessione).');
  }
  if (!hasConfig()) {
    throw new Error('Configura prima URL e anon key nella tab Impostazioni.');
  }
  if (!supabaseClient) {
    supabaseClient = window.supabase.createClient(config.supabaseUrl, config.supabaseAnonKey);
  }
  return supabaseClient;
}

function isAdminEmail(email) {
  const allowed = (config.adminEmail || '').trim().toLowerCase();
  return !!allowed && (email || '').trim().toLowerCase() === allowed;
}

/* ---------------- Mappatura colonne xlsx ---------------- */
const COLUMN_MAP = {
  id:                    ['Id'],
  ruolo:                 ['R'],
  ruolo_mantra:          ['RM'],
  nome:                  ['Nome'],
  squadra:               ['Squadra'],
  quotazione_attuale_m:  ['Qt.A M'],
  quotazione_iniziale_m: ['Qt.I M'],
  differenza_m:          ['Diff.M'],
  fvm_m:                 ['FVM M'],
};

// Normalizzazione tollerante: ignora spazi, maiuscole, punti ("Qt.A M" ≡ "qtam")
function normalizeHeader(h) {
  return String(h || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function clean(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === '' ? null : s;
}

function toNumber(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  let s = String(v).trim().replace(/\s/g, '');
  if (!s) return null;
  // separatore migliaia italiano: "1.234" -> 1234
  if (/^\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '');
  // decimale con virgola, anche con migliaia: "1.234,56" -> 1234.56
  if (s.includes(',') && s.includes('.')) s = s.replace(/\./g, '').replace(',', '.');
  else if (s.includes(',')) s = s.replace(',', '.');
  const n = parseFloat(s);
  return isNaN(n) ? null : n;
}

function toInt(v) {
  const n = toNumber(v);
  return n === null ? null : Math.round(n);
}

function parseWorkbook(data) {
  if (typeof XLSX === 'undefined') {
    throw new Error('Libreria SheetJS non caricata (controlla la connessione).');
  }
  const wb = XLSX.read(data, { type: 'array' });

  // Usa il foglio "Tutti" se presente, altrimenti il primo foglio.
  let sheetName = wb.SheetNames[0];
  const tutti = wb.SheetNames.find(n => normalizeHeader(n) === 'tutti');
  if (tutti) sheetName = tutti;

  // header:1 → righe grezze (array di array). Il listone ha una riga di
  // titolo sopra l'intestazione, quindi la riga intestazione va cercata.
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: null });
  if (!rows.length) throw new Error(`Il foglio "${sheetName}" è vuoto.`);

  // Trova la riga che matcha più colonne note (nel listone ufficiale è la 2ª).
  let headerIdx = -1;
  let bestScore = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i] || [];
    let score = 0;
    for (const names of Object.values(COLUMN_MAP)) {
      if (row.some(cell => names.some(n => normalizeHeader(n) === normalizeHeader(cell)))) score++;
    }
    if (score > bestScore) { bestScore = score; headerIdx = i; }
  }
  if (headerIdx < 0 || bestScore < 3) {
    throw new Error(`Impossibile trovare la riga di intestazione nel foglio "${sheetName}".`);
  }

  const headerRow = rows[headerIdx];
  const col = {};
  for (const [field, names] of Object.entries(COLUMN_MAP)) {
    const idx = headerRow.findIndex(cell => names.some(n => normalizeHeader(n) === normalizeHeader(cell)));
    col[field] = idx >= 0 ? idx : null;
  }
  const missing = Object.entries(col)
    .filter(([, i]) => i === null)
    .map(([f]) => COLUMN_MAP[f][0]);
  if (missing.length) {
    throw new Error('Colonne non trovate nel file: ' + missing.join(', '));
  }

  const get = (row, field) => (row && row[col[field]] !== undefined ? row[col[field]] : null);

  const out = [];
  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || !r.length) continue;
    const id = parseInt(get(r, 'id'), 10);
    const nome = clean(get(r, 'nome'));
    if (!id || !nome) continue;
    out.push({
      id,
      ruolo: clean(get(r, 'ruolo')),
      ruolo_mantra: clean(get(r, 'ruolo_mantra')),
      nome,
      squadra: clean(get(r, 'squadra')),
      quotazione_attuale_m: toNumber(get(r, 'quotazione_attuale_m')),
      quotazione_iniziale_m: toNumber(get(r, 'quotazione_iniziale_m')),
      differenza_m: toNumber(get(r, 'differenza_m')),
      fvm_m: toInt(get(r, 'fvm_m')),
    });
  }
  return { rows: out, sheetName };
}

/* ---------------- Upload xlsx ---------------- */
function handleFile(file) {
  if (!file) return;
  if (!/\.(xlsx|xls)$/i.test(file.name)) {
    toast('Formato non supportato: scegli un file .xlsx o .xls', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = e => {
    try {
      const parsed = parseWorkbook(new Uint8Array(e.target.result));
      parsedRows = parsed.rows;
      parsedSheetName = parsed.sheetName;
      showPreview(parsedRows);
      toast(`Letto ${parsedRows.length} giocatori da "${file.name}" (foglio "${parsedSheetName}")`, 'success');
    } catch (err) {
      parsedRows = null;
      parsedSheetName = null;
      toast('Errore durante la lettura: ' + err.message, 'error');
      console.error(err);
    }
  };
  reader.onerror = () => toast('Impossibile leggere il file.', 'error');
  reader.readAsArrayBuffer(file);
}

function showPreview(rows) {
  $('#preview-count').textContent = rows.length;
  $('#preview-sheet').textContent = parsedSheetName ? ` — foglio "${parsedSheetName}"` : '';
  const tbody = $('#preview-body');
  tbody.innerHTML = '';
  for (const r of rows.slice(0, 10)) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      `<td class="num">${r.id}</td>` +
      `<td>${esc(r.ruolo_mantra || '')}</td>` +
      `<td><strong>${esc(r.nome)}</strong></td>` +
      `<td>${esc(r.squadra || '')}</td>` +
      `<td class="num">${fmtNum(r.quotazione_attuale_m)}</td>` +
      `<td class="num">${fmtNum(r.quotazione_iniziale_m)}</td>` +
      `<td class="num">${fmtNum(r.differenza_m)}</td>` +
      `<td class="num">${r.fvm_m ?? ''}</td>`;
    tbody.appendChild(tr);
  }
  $('#preview').hidden = false;
  $('#upload-status').textContent = '';
}

async function uploadParsedRows() {
  if (!isAdmin) return;
  if (!parsedRows || !parsedRows.length) return;
  const btn = $('#btn-upload');
  const original = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'Caricamento…';
  $('#upload-status').textContent = '';
  try {
    const client = getClient();
    const chunkSize = 500;
    let done = 0;
    for (let i = 0; i < parsedRows.length; i += chunkSize) {
      const chunk = parsedRows.slice(i, i + chunkSize);
      const { error } = await client.from('players').upsert(chunk, { onConflict: 'id' });
      if (error) throw error;
      done += chunk.length;
      $('#upload-status').textContent = `Caricati ${done} / ${parsedRows.length} giocatori…`;
    }
    toast(`Upsert completato: ${done} giocatori inseriti o aggiornati`, 'success');
    await refreshPlayers();
  } catch (err) {
    toast("Errore durante l'upload: " + err.message, 'error');
    console.error(err);
  } finally {
    btn.disabled = false;
    btn.textContent = original;
    $('#upload-status').textContent = '';
  }
}

/* ---------------- Dati da Supabase ---------------- */
async function refreshTeams() {
  try {
    const client = getClient();
    const { data, error } = await client.from('fanta_teams').select('id, nome').order('nome');
    if (error) throw error;
    teams = data || [];
    renderTeams();
    populateTeamFilter();
  } catch (err) {
    toast('Errore caricamento squadre: ' + err.message, 'error');
  }
}

async function refreshPlayers() {
  try {
    const client = getClient();
    const { data, error } = await client.from('players').select('*').order('nome');
    if (error) throw error;
    playersById = new Map();
    for (const p of (data || [])) playersById.set(p.id, p);
    dirtyIds.clear();
    populateFiltersFromPlayers();
    renderPlayers();
    updateStats();
  } catch (err) {
    toast('Errore caricamento giocatori: ' + err.message, 'error');
  }
}

/* ---------------- Filtri ---------------- */
function currentFilters() {
  return {
    q: $('#filter-q').value.trim().toLowerCase(),
    rm: $('#filter-rm').value,
    sq: $('#filter-squadra').value,
    team: $('#filter-team').value,
    contratto: $('#filter-contratto').value,
    senzaTeam: $('#filter-senza-team').checked,
  };
}

function filteredPlayers() {
  const f = currentFilters();
  return [...playersById.values()].filter(p => {
    if (f.q) {
      const hay = `${p.nome} ${p.squadra || ''} ${p.ruolo_mantra || ''}`.toLowerCase();
      if (!hay.includes(f.q)) return false;
    }
    if (f.rm && p.ruolo_mantra !== f.rm) return false;
    if (f.sq && p.squadra !== f.sq) return false;
    if (f.team && (p.fanta_team_id == null || String(p.fanta_team_id) !== f.team)) return false;
    if (f.contratto && (p.tipo_contratto || '') !== f.contratto) return false;
    if (f.senzaTeam && p.fanta_team_id != null) return false;
    return true;
  });
}

function fillSelect(sel, values, placeholder) {
  const cur = sel.value;
  sel.innerHTML = `<option value="">${esc(placeholder)}</option>` +
    values.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
  sel.value = cur;
}

function populateFiltersFromPlayers() {
  const rm = new Set();
  const sq = new Set();
  for (const p of playersById.values()) {
    if (p.ruolo_mantra) rm.add(p.ruolo_mantra);
    if (p.squadra) sq.add(p.squadra);
  }
  fillSelect($('#filter-rm'), [...rm].sort(), 'Ruolo (RM): tutti');
  fillSelect($('#filter-squadra'), [...sq].sort(), 'Squadra: tutte');
}

function populateTeamFilter() {
  const sel = $('#filter-team');
  const cur = sel.value;
  sel.innerHTML = '<option value="">Fanta squadra: tutte</option>' +
    teams.map(t => `<option value="${t.id}">${esc(t.nome)}</option>`).join('');
  sel.value = cur;
}

/* ---------------- Tabella giocatori ---------------- */
function contractOptions(current, list) {
  let out = '<option value="">—</option>';
  for (const c of list) {
    out += `<option value="${c}" ${current === c ? 'selected' : ''}>${c}</option>`;
  }
  return out;
}

function teamOptions(current) {
  let out = '<option value="">— nessuna —</option>';
  for (const t of teams) {
    out += `<option value="${t.id}" ${String(current) === String(t.id) ? 'selected' : ''}>${esc(t.nome)}</option>`;
  }
  return out;
}

function renderPlayers() {
  const list = filteredPlayers();
  const tbody = $('#players-body');
  tbody.innerHTML = '';
  if (!list.length) {
    tbody.innerHTML = '<tr><td colspan="13" class="empty">Nessun giocatore trovato.</td></tr>';
    return;
  }
  for (const p of list) {
    const tr = document.createElement('tr');
    tr.dataset.id = p.id;
    if (!isAdmin) {
      // Modalità sola lettura (ospite): nessun campo modificabile.
      const team = teams.find(t => t.id === p.fanta_team_id);
      tr.innerHTML =
        `<td class="num">${p.id}</td>` +
        `<td><strong>${esc(p.nome)}</strong></td>` +
        `<td>${esc(p.squadra || '—')}</td>` +
        `<td>${esc(p.ruolo_mantra || '—')}</td>` +
        `<td class="num">${fmtNum(p.quotazione_attuale_m)}</td>` +
        `<td class="num">${p.fvm_m ?? ''}</td>` +
        `<td>${esc(team ? team.nome : '—')}</td>` +
        `<td class="num">${p.costo_asta == null ? '—' : fmtNum(p.costo_asta)}</td>` +
        `<td>${esc(p.tipo_contratto || '—')}</td>` +
        `<td class="num">${p.legge_balde == null ? '—' : p.legge_balde}</td>` +
        `<td>${p.clausola ? '✔ sì' : '—'}</td>` +
        `<td>${esc(p.nuovo_contratto || '—')}</td>` +
        `<td></td>`;
    } else {
      tr.innerHTML =
        `<td class="num">${p.id}</td>` +
        `<td><strong>${esc(p.nome)}</strong></td>` +
        `<td>${esc(p.squadra || '—')}</td>` +
        `<td>${esc(p.ruolo_mantra || '—')}</td>` +
        `<td class="num">${fmtNum(p.quotazione_attuale_m)}</td>` +
        `<td class="num">${p.fvm_m ?? ''}</td>` +
        `<td><select class="edit" data-field="fanta_team_id">${teamOptions(p.fanta_team_id)}</select></td>` +
        `<td><input type="number" step="0.5" min="0" class="edit" data-field="costo_asta" value="${p.costo_asta ?? ''}"></td>` +
        `<td><select class="edit" data-field="tipo_contratto">${contractOptions(p.tipo_contratto, CONTRATTI)}</select></td>` +
        `<td><input type="number" step="1" class="edit" data-field="legge_balde" value="${p.legge_balde ?? ''}"></td>` +
        `<td><input type="checkbox" class="edit" data-field="clausola" ${p.clausola ? 'checked' : ''}></td>` +
        `<td><select class="edit" data-field="nuovo_contratto">${contractOptions(p.nuovo_contratto, NUOVI_CONTRATTI)}</select></td>` +
        `<td><button class="btn btn-small btn-save" ${dirtyIds.has(p.id) ? '' : 'disabled'}>Salva</button></td>`;
    }
    tbody.appendChild(tr);
  }
}

function markDirty(id, tr) {
  dirtyIds.add(id);
  const btn = tr ? tr.querySelector('.btn-save') : null;
  if (btn) btn.disabled = false;
  updateDirtyUI();
}

function updateDirtyUI() {
  const btn = $('#btn-save-all');
  btn.disabled = dirtyIds.size === 0;
  btn.textContent = `Salva modifiche (${dirtyIds.size})`;
}

function onRowInput(e) {
  if (!isAdmin) return;
  const tr = e.target.closest('tr');
  if (!tr) return;
  const p = playersById.get(Number(tr.dataset.id));
  if (!p) return;
  const field = e.target.dataset.field;
  if (!field) return;
  const raw = e.target.value;
  if (field === 'costo_asta' || field === 'legge_balde') {
    const n = Number(raw);
    p[field] = (raw === '' || isNaN(n)) ? null : n;
  } else {
    p[field] = raw;
  }
  markDirty(p.id, tr);
}

function onRowChange(e) {
  if (!isAdmin) return;
  const tr = e.target.closest('tr');
  if (!tr) return;
  const p = playersById.get(Number(tr.dataset.id));
  if (!p) return;
  const field = e.target.dataset.field;
  if (!field) return;
  const t = e.target;
  if (t.type === 'checkbox') {
    p[field] = t.checked;
  } else if (field === 'fanta_team_id') {
    p[field] = t.value === '' ? null : Number(t.value);
  } else {
    p[field] = t.value === '' ? null : t.value;
  }
  markDirty(p.id, tr);
}

async function onRowClick(e) {
  if (!isAdmin) return;
  const btn = e.target.closest('.btn-save');
  if (!btn) return;
  const tr = btn.closest('tr');
  const id = Number(tr.dataset.id);
  btn.disabled = true;
  try {
    await savePlayers([id]);
    toast('Giocatore salvato', 'success');
  } catch (err) {
    toast('Errore salvataggio: ' + err.message, 'error');
    btn.disabled = false;
  }
}

async function saveAllDirty() {
  if (!isAdmin) return;
  if (!dirtyIds.size) return;
  const ids = [...dirtyIds];
  const btn = $('#btn-save-all');
  btn.disabled = true;
  try {
    await savePlayers(ids);
    toast(`Salvati ${ids.length} giocatori`, 'success');
  } catch (err) {
    toast('Errore salvataggio: ' + err.message, 'error');
  }
  updateDirtyUI();
}

async function savePlayers(ids) {
  const client = getClient();
  const payload = ids.map(id => {
    const p = playersById.get(id);
    return {
      id: p.id,
      fanta_team_id: p.fanta_team_id ?? null,
      costo_asta: p.costo_asta ?? null,
      tipo_contratto: p.tipo_contratto || null,
      legge_balde: p.legge_balde ?? null,
      clausola: !!p.clausola,
      nuovo_contratto: p.nuovo_contratto || null,
    };
  });
  const { error } = await client.from('players').upsert(payload, { onConflict: 'id' });
  if (error) throw error;
  ids.forEach(id => dirtyIds.delete(id));
  renderPlayers();
  updateStats();
  renderTeams();
}

/* ---------------- Stats ---------------- */
function updateStats() {
  const list = [...playersById.values()];
  const withTeam = list.filter(p => p.fanta_team_id != null);
  const totalAsta = list.reduce((s, p) => s + (p.costo_asta || 0), 0);
  $('#stat-players').textContent = list.length;
  $('#stat-with-team').textContent = withTeam.length;
  $('#stat-without-team').textContent = list.length - withTeam.length;
  $('#stat-asta').textContent = totalAsta.toLocaleString('it-IT');
}

/* ---------------- Fanta Squadre ---------------- */
async function addTeam() {
  if (!isAdmin) return;
  const input = $('#new-team-name');
  const nome = input.value.trim();
  if (!nome) { toast('Inserisci un nome per la squadra', 'error'); return; }
  try {
    const client = getClient();
    const { error } = await client.from('fanta_teams').insert({ nome });
    if (error) throw error;
    input.value = '';
    await refreshTeams();
    toast(`Fanta squadra "${nome}" creata`, 'success');
  } catch (err) {
    toast('Errore: ' + err.message, 'error');
  }
}

function renderTeams() {
  const tbody = $('#teams-body');
  tbody.innerHTML = '';
  if (!teams.length) {
    tbody.innerHTML = '<tr><td colspan="4" class="empty">Nessuna squadra. Aggiungine una qui sopra.</td></tr>';
    return;
  }
  const counts = new Map();
  for (const p of playersById.values()) {
    if (p.fanta_team_id != null) counts.set(p.fanta_team_id, (counts.get(p.fanta_team_id) || 0) + 1);
  }
  for (const t of teams) {
    const tr = document.createElement('tr');
    tr.innerHTML =
      `<td><strong>${esc(t.nome)}</strong></td>` +
      `<td class="num">${counts.get(t.id) || 0}</td>` +
      `<td><button class="btn btn-small btn-rename" data-id="${t.id}">Rinomina</button></td>` +
      `<td><button class="btn btn-small btn-danger btn-del" data-id="${t.id}">Elimina</button></td>`;
    tbody.appendChild(tr);
  }
}

async function onTeamAction(e) {
  if (!isAdmin) return;
  const btn = e.target.closest('button');
  if (!btn) return;
  const id = Number(btn.dataset.id);
  try {
    const client = getClient();
    if (btn.classList.contains('btn-del')) {
      if (!confirm('Eliminare la squadra? I suoi giocatori resteranno senza fanta squadra.')) return;
      const { error } = await client.from('fanta_teams').delete().eq('id', id);
      if (error) throw error;
      await refreshTeams();
      await refreshPlayers();
      toast('Squadra eliminata', 'success');
    } else if (btn.classList.contains('btn-rename')) {
      const team = teams.find(t => t.id === id);
      const nome = prompt('Nuovo nome:', team ? team.nome : '');
      if (!nome || !nome.trim() || nome.trim() === (team && team.nome)) return;
      const { error } = await client.from('fanta_teams').update({ nome: nome.trim() }).eq('id', id);
      if (error) throw error;
      await refreshTeams();
      toast('Squadra rinominata', 'success');
    }
  } catch (err) {
    toast('Errore: ' + err.message, 'error');
  }
}

/* ---------------- Impostazioni ---------------- */
function saveAdminEmail() {
  config.adminEmail = $('#cfg-admin-email').value.trim();
  if (!config.adminEmail) {
    toast("Inserisci un'email admin.", 'error');
    return;
  }
  saveConfig();
  toast('Email admin salvata', 'success');
  initAuth();
}

async function testConnection() {
  try {
    const client = getClient();
    const { error } = await client.from('fanta_teams').select('id').limit(1);
    if (error) throw error;
    setStatus('Connesso', true);
    updateConnInfo(true, null);
    await refreshTeams();
    await refreshPlayers();
  } catch (err) {
    const msg = String((err && err.message) || err);
    setStatus('Errore di connessione', false);
    updateConnInfo(false, msg);
    toast('Connessione fallita: ' + msg, 'error');
  }
}

// Mostra nella tab Supabase il progetto attivo e l'esito della connessione.
function updateConnInfo(ok, msg) {
  const el = $('#conn-info-text');
  if (!el) return;
  const project = (config.supabaseUrl || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  el.innerHTML = ok
    ? `Connesso al progetto <code>${esc(project)}</code> — API raggiungibile.`
    : `Errore di connessione: <code>${esc(msg)}</code><br>` +
      `Controlla che la pagina sia servita via <code>http(s)://</code> (non <code>file://</code>)` +
      ` e che il dispositivo raggiunga <code>supabase.co</code> (nessun firewall/ADB che la blocchi).`;
}

/* ---------------- Autenticazione admin ---------------- */
function openLoginModal() {
  $('#login-email').value = '';
  $('#login-password').value = '';
  hideLoginError();
  $('#login-modal').hidden = false;
  setTimeout(() => $('#login-email').focus(), 50);
}

function closeLoginModal() {
  $('#login-modal').hidden = true;
  hideLoginError();
}

function showLoginError(msg) {
  const el = $('#login-error');
  el.textContent = msg;
  el.hidden = false;
}

function hideLoginError() { $('#login-error').hidden = true; }

async function loginAdmin() {
  const email = $('#login-email').value.trim();
  const password = $('#login-password').value;
  if (!email || !password) { showLoginError('Inserisci email e password.'); return; }
  const btn = $('#btn-login');
  btn.disabled = true;
  try {
    const client = getClient();
    const { data, error } = await client.auth.signInWithPassword({ email, password });
    if (error) throw error;

    // Primo accesso: se l'email admin non è ancora configurata, il primo
    // account autenticato con successo diventa l'admin (e viene salvato).
    if (!(config.adminEmail || '').trim()) {
      config.adminEmail = data.user.email;
      saveConfig();
      currentUser = data.user;
      isAdmin = true;
      closeLoginModal();
      updateAuthUI();
      toast(`Primo accesso: "${data.user.email}" impostato come admin`, 'success');
      await refreshTeams();
      await refreshPlayers();
      return;
    }

    if (!isAdminEmail(data.user.email)) {
      await client.auth.signOut();
      showLoginError('Questo account non è autorizzato come admin.');
      return;
    }
    currentUser = data.user;
    isAdmin = true;
    closeLoginModal();
    updateAuthUI();
    toast('Accesso admin effettuato', 'success');
    await refreshTeams();
    await refreshPlayers();
  } catch (err) {
    showLoginError('Login fallito: ' + err.message);
    console.error(err);
  } finally {
    btn.disabled = false;
  }
}

async function logoutAdmin() {
  try {
    const client = getClient();
    await client.auth.signOut();
  } catch (e) { /* ignora */ }
  currentUser = null;
  isAdmin = false;
  updateAuthUI();
  toast('Disconnesso', 'info');
}

async function initAuth() {
  try {
    const client = getClient();
    const { data: { session } } = await client.auth.getSession();
    if (session && isAdminEmail(session.user.email)) {
      currentUser = session.user;
      isAdmin = true;
    } else if (session) {
      // Sessione presente ma non admin → rimuovila
      await client.auth.signOut();
    }
  } catch (e) { /* non ancora configurato / offline */ }
  updateAuthUI();
}

function updateAuthUI() {
  // Topbar: bottone login oppure info admin + logout
  $('#btn-login-open').hidden = isAdmin;
  $('#admin-info').hidden = !isAdmin;
  if (isAdmin && currentUser) {
    $('#admin-email').textContent = '👤 ' + currentUser.email;
  }

  // Tab visibili: senza admin solo "Giocatori". Eccezione: finché Supabase
  // non è configurata, resta visibile la tab "Supabase" per il setup iniziale.
  const needSetup = !hasConfig();
  $$('.tab-btn').forEach(btn => {
    const visible = isAdmin ||
      btn.dataset.tab === 'players' ||
      (needSetup && btn.dataset.tab === 'supabase');
    btn.hidden = !visible;
  });
  if (!isAdmin) switchTab('players');

  // Solo admin: hint upload e salvataggio in blocco
  $('#upload-hint').hidden = !isAdmin;
  $('#btn-save-all').hidden = !isAdmin;
  renderPlayers();
}

/* ---------------- Tabs ---------------- */
function switchTab(name) {
  $$('.tab-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + name));
  // Ricarica solo se i dati non sono ancora in memoria:
  // evita di cancellare modifiche non salvate cambiando tab.
  if (name === 'teams' && hasConfig() && teams.length === 0) refreshTeams();
  if (name === 'players' && hasConfig() && playersById.size === 0) refreshPlayers();
}

/* ---------------- Eventi ---------------- */
function bindEvents() {
  // Tabs
  $$('.tab-btn').forEach(btn => btn.addEventListener('click', () => switchTab(btn.dataset.tab)));

  // Upload
  const dz = $('#dropzone');
  const fileInput = $('#file-input');
  dz.addEventListener('click', e => {
    if (e.target.tagName !== 'LABEL') fileInput.click();
  });
  ['dragover', 'dragenter'].forEach(ev =>
    dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.add('dragover'); })
  );
  ['dragleave', 'drop'].forEach(ev =>
    dz.addEventListener(ev, e => { e.preventDefault(); dz.classList.remove('dragover'); })
  );
  dz.addEventListener('drop', e => handleFile(e.dataTransfer.files && e.dataTransfer.files[0]));
  fileInput.addEventListener('change', e => { handleFile(e.target.files[0]); fileInput.value = ''; });
  $('#btn-upload').addEventListener('click', uploadParsedRows);

  // Filtri giocatori
  $('#filter-q').addEventListener('input', renderPlayers);
  ['filter-rm', 'filter-squadra', 'filter-team', 'filter-contratto']
    .forEach(id => $(`#${id}`).addEventListener('change', renderPlayers));
  $('#filter-senza-team').addEventListener('change', renderPlayers);
  $('#btn-save-all').addEventListener('click', saveAllDirty);

  // Tabella giocatori (delegazione)
  const body = $('#players-body');
  body.addEventListener('input', onRowInput);
  body.addEventListener('change', onRowChange);
  body.addEventListener('click', onRowClick);

  // Fanta squadre
  $('#btn-add-team').addEventListener('click', addTeam);
  $('#new-team-name').addEventListener('keydown', e => { if (e.key === 'Enter') addTeam(); });
  $('#teams-body').addEventListener('click', onTeamAction);

  // Impostazioni
  $('#btn-save-admin-email').addEventListener('click', saveAdminEmail);

  // Autenticazione admin
  $('#btn-login-open').addEventListener('click', openLoginModal);
  $('#btn-login-cancel').addEventListener('click', closeLoginModal);
  $('#btn-login').addEventListener('click', loginAdmin);
  $('#login-password').addEventListener('keydown', e => { if (e.key === 'Enter') loginAdmin(); });
  $('#login-modal').addEventListener('click', e => { if (e.target === $('#login-modal')) closeLoginModal(); });
  $('#btn-logout').addEventListener('click', logoutAdmin);
}

/* ---------------- Init ---------------- */
document.addEventListener('DOMContentLoaded', () => {
  bindEvents();
  $('#cfg-admin-email').value = config.adminEmail || '';
  initAuth();
  if (hasConfig()) testConnection();
});

})();
