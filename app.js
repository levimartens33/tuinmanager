// UI. All user text goes into the DOM as text nodes (never innerHTML).
import * as L from './logic.js';
import * as db from './store.js';
import * as S from './sync.js';
import { invoicePdf } from './pdf.js';

let state = L.defaultState();
let today = L.todayStr();
const MODE_KEY = 'tuinplanner.planning';
let planDate = today;
let planMode = 'day';
try {
  const stored = localStorage.getItem(MODE_KEY);
  if (stored === 'week' || stored === 'month') planMode = stored;
} catch { /* private mode */ }
let selectedVisit = null;
let clientSearch = '';
let showArchived = false;
let billSelection = new Set();
let showAllBilled = false;
// The screen a werkbon was opened from.
let bonFrom = 'werkbonnen';
let lastRoute = '';
let invoiceStatusFilter = 'all';
let invoiceQuery = '';
let draggedVisit = null;
let brandLogoId;

// Same breakpoint as the desktop styles in style.css.
const wide = matchMedia('(min-width: 900px)');

const $main = document.getElementById('main');
const $title = document.getElementById('title');
const $kicker = document.getElementById('kicker');
const $toast = document.getElementById('toast');

/* ---------- DOM helpers ---------- */

function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.dataset.value = v;
    else if (k === 'checked' || k === 'disabled') el[k] = true;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  // Set after the children so a <select> has its options.
  if (attrs && attrs.value !== undefined && attrs.value !== null) el.value = attrs.value;
  return el;
}

const btn = (label, onclick, cls = 'btn', attrs = {}) => h('button', { type: 'button', class: cls, onclick, ...attrs }, label);
const card = (...children) => h('section', { class: 'card' }, ...children);
const muted = (...children) => h('p', { class: 'muted' }, ...children);
const badge = (text, kind = '') => h('span', { class: `badge ${kind}` }, text);

function field(label, control, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'label' }, label), control, hint ? h('span', { class: 'muted' }, hint) : null);
}
function input(value, attrs = {}) {
  return h('input', { type: 'text', value: value ?? '', autocomplete: 'off', ...attrs });
}
const decimalInput = (value, attrs = {}) => input(value, { inputmode: 'decimal', ...attrs });
const textarea = (value, attrs = {}) => h('textarea', { rows: '3', value: value ?? '', ...attrs });
function select(options, value, attrs = {}) {
  return h('select', { value, ...attrs }, options.map(([v, label]) => h('option', { value: v }, label)));
}

let toastTimer = null;
function toast(message) {
  $toast.textContent = message;
  $toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $toast.hidden = true; }, 6000);
}

// On narrow screens the column wrappers disappear (display: contents).
const columns = (left, right) => h('div', { class: 'cols' }, h('div', { class: 'col' }, left), h('div', { class: 'col' }, right));
const panel = (title, ...children) => h('section', { class: 'panel' }, h('h2', null, title), ...children);
/** rows: [{ href, cells }]. The first cell is the link, the whole row is clickable. */
function table(headers, rows) {
  return h('div', { class: 'table-wrap' }, h('table', { class: 'list' },
    h('thead', null, h('tr', null, headers.map((t) => h('th', { scope: 'col' }, t)))),
    h('tbody', null, rows.map(({ href, cells: [first, ...rest] }) => h('tr', {
      onclick: (e) => { if (!e.target.closest('a,button')) location.hash = href; },
    }, h('td', null, h('a', { href: `#${href}` }, first)), rest.map((c) => h('td', null, c)))))));
}

/* ---------- dialogs ---------- */

function closeDialogs() {
  for (const d of document.querySelectorAll('dialog')) { d.close(); d.remove(); }
}

/** actions: [{ label, cls, run }]. `run` returning false (or throwing) keeps the dialog open. */
function dialog(title, body, actions) {
  const error = h('p', { class: 'error', role: 'alert' });
  const dlg = h('dialog', { 'aria-label': title });
  const close = () => { dlg.close(); dlg.remove(); };
  const buttons = actions.map((a) => btn(a.label, async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      error.textContent = '';
      if (!a.run) { close(); return; }
      if (await a.run() !== false) close();
    } catch (err) {
      error.textContent = err.message;
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      button.disabled = false;
    }
  }, a.cls || 'btn'));
  const form = h('form', { onsubmit: (e) => { e.preventDefault(); buttons[0]?.click(); } },
    h('h2', null, title), body, error, h('div', { class: 'actions' }, buttons),
    h('button', { type: 'submit', hidden: true }));
  dlg.append(form);
  dlg.addEventListener('cancel', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return { close };
}

function confirmDialog(title, message, yesLabel, run, danger = false) {
  dialog(title, h('p', null, message), [
    { label: yesLabel, cls: danger ? 'btn danger' : 'btn primary', run },
    { label: 'Annuleren' },
  ]);
}

/* ---------- persistence ---------- */

let saving = null;
let dirty = false;

/** Writes the state; calls made while a write is running are merged into one next write. */
function persist() {
  dirty = true;
  saving ||= (async () => {
    try {
      while (dirty) {
        dirty = false;
        await db.save(state);
      }
      scheduleSync();
      return true;
    } catch (err) {
      dirty = false;
      await reload();
      dialog('Niet opgeslagen', h('p', null, `${err.message} De laatste wijziging is niet bewaard${err.conflict ? '; de nieuwste gegevens zijn geladen' : ''}.`), [{ label: 'Begrepen', cls: 'btn primary' }]);
      return false;
    } finally {
      saving = null;
    }
  })();
  return saving;
}

async function reload() {
  const stored = await db.load();
  state = stored ? L.normalizeState(stored) : L.defaultState();
  ensureMaterials();
  render();
}

function update(fn) {
  fn?.();
  persist();
  render();
}

/* ---------- synchronisation ---------- */

let syncAvailable = false;
let syncing = null;
let syncTimer = null;
let renderPending = false;

function scheduleSync() {
  if (!state.sync || syncing || !S.localChanges(state, state.sync.base).length && !state.sync.dismiss.length) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncNow(), 2000);
}

const typing = () => document.activeElement?.matches('input:not([type=checkbox]), textarea, select');

/** Screens with unsaved form fields are not rebuilt under the user's hands. */
function showRemote() {
  renderPending = renderPending && !!state.sync;
  const note = document.getElementById('sync-status');
  if (note) note.textContent = syncText();
  if (!renderPending || document.querySelector('dialog') || typing() || /view-(instellingen|concept)/.test($main.className)) return;
  renderPending = false;
  render();
}

/** Returns true when server and device are in step. Not while typing, so nothing changes under the cursor. */
function syncNow(force = false) {
  if (!state.sync || (!force && typing())) return Promise.resolve(false);
  syncing ||= (async () => {
    try {
      const at = state;
      const { changed, stale } = await S.exchange(at, () => state);
      if (stale) return false;
      renderPending ||= changed;
      Object.assign(S.status, { at: new Date(), error: '', auth: false });
      renderPending = ensureMaterials() || renderPending;
      await persist();
      await S.fetchPhotos(state);
      brandLogoId = undefined;
      renderBrand();
      return true;
    } catch (err) {
      Object.assign(S.status, { error: err.message, auth: err.status === 401 });
      return false;
    } finally {
      syncing = null;
      showRemote();
    }
  })();
  // Anything edited while this round was under way goes along in the next one.
  return syncing.then((ok) => { if (ok) scheduleSync(); return ok; });
}

function syncText() {
  if (!state.sync) return '';
  const waiting = S.localChanges(state, state.sync.base).length;
  const queue = waiting ? ` ${waiting === 1 ? '1 wijziging wacht' : `${waiting} wijzigingen wachten`}.` : '';
  if (S.status.error) return `${S.status.error}${queue}`;
  if (!S.status.at) return `Nog niet gesynchroniseerd.${queue}`;
  return `Gesynchroniseerd om ${S.status.at.toLocaleTimeString('nl-BE', { hour: '2-digit', minute: '2-digit' })}.${queue}`;
}

async function connect(name, password) {
  const label = wide.matches ? 'computer' : 'gsm';
  const { token, empty } = await S.login(name, password, label);
  // Signing in again keeps what is still waiting to be sent.
  if (state.sync) {
    state.sync.token = token;
    state.sync.user = name;
    await persist();
    await syncNow(true);
    render();
    return;
  }
  // Seeding the materials waits for the first answer of this connection.
  S.status.at = null;
  const finish = async () => {
    state.settings.welcomed = true;
    await persist();
    await syncNow(true);
    render();
    toast('Verbonden met de server.');
  };
  if (empty) {
    // Filling the server with nothing would later replace the real data on other devices.
    const bare = !state.clients.length && !state.invoices.length;
    confirmDialog(bare ? 'Leeg beginnen op de server?' : 'Server vullen?', bare
      ? 'De server en dit toestel zijn nog leeg. Staan je gegevens in een andere app, kies dan Annuleren, zet daar eerst de back-up van terug en verbind daarna.'
      : `De server is nog leeg. De gegevens van dit toestel (${state.clients.length} klanten, ${state.invoices.length} facturen) worden de gemeenschappelijke gegevens.`, bare ? 'Leeg beginnen' : 'Vullen', async () => {
      await S.upload(token, state);
      state.sync = S.connection(token, name, state);
      state.sync.uploaded = Object.keys(await db.allPhotos());
      await finish();
    });
  } else {
    confirmDialog('Gegevens van de server ophalen?', `Alles op dit toestel wordt vervangen door wat op de server staat (nu op dit toestel: ${state.clients.length} klanten, ${state.invoices.length} facturen). Maak eerst een back-up als je iets wilt houden.`, 'Vervangen', async () => {
      const fresh = L.defaultState();
      fresh.settings.welcomed = true;
      fresh.sync = S.connection(token, name, fresh);
      await db.replaceAll(fresh, {});
      await reload();
      billSelection = new Set();
      await finish();
    }, true);
  }
}

const FIELD_NAMES = { desc: 'omschrijving', date: 'datum', hours: 'geplande uren', minutes: 'gewerkte tijd (min)', remarks: 'opmerkingen', name: 'naam', phone: 'telefoon', street: 'straat', city: 'gemeente', zip: 'postcode', notes: 'notities', priceCents: 'prijs (cent)', rateCents: 'uurtarief (cent)', status: 'status', done: 'afgevinkt', qty: 'aantal' };
const shown = (x) => (x === null || x === '' ? '(leeg)' : typeof x === 'object' ? JSON.stringify(x).slice(0, 80) : String(x));

function conflictSubject(key) {
  const [type, id] = key.split(':');
  if (type === 'client') return clientName(id);
  if (type === 'settings') return 'Instellingen';
  const item = (type === 'visit' ? state.visits : state.tasks).find((x) => x.id === id);
  return item ? `${clientName(item.clientId)} – ${item.desc}${item.date ? ` (${L.fmtDate(item.date)})` : ''}` : 'Verwijderd item';
}

function dismissConflict(conflict) {
  state.sync.conflicts = state.sync.conflicts.filter((c) => c.id !== conflict.id);
  state.sync.dismiss.push(conflict.id);
}

function connectDialog() {
  const name = input('', { autocapitalize: 'none', autocomplete: 'username' });
  const password = input('', { type: 'password', autocomplete: 'current-password' });
  dialog('Verbinden met de server', h('div', { class: 'stack' }, field('Naam', name), field('Wachtwoord', password)), [
    { label: 'Verbinden', cls: 'btn primary', run: () => connect(name.value.trim(), password.value) },
    { label: 'Annuleren' },
  ]);
}

function syncCard() {
  if (!syncAvailable && !state.sync) return null;
  const name = input(state.sync?.user, { autocapitalize: 'none', autocomplete: 'username' });
  const password = input('', { type: 'password', autocomplete: 'current-password' });
  const signIn = btn(state.sync ? 'Opnieuw aanmelden' : 'Verbinden', async () => {
    try {
      await connect(name.value.trim(), password.value);
    } catch (err) {
      toast(err.message);
    }
  }, 'btn primary');
  const form = [field('Naam', name), field('Wachtwoord', password), signIn];
  if (!state.sync) return card(h('h2', null, 'Synchronisatie'), muted('Gebruik dezelfde gegevens op gsm en computer.'), form);
  const disconnect = () => confirmDialog('Loskoppelen?', 'De gegevens blijven op dit toestel staan, maar worden niet meer uitgewisseld.', 'Loskoppelen', async () => {
    await S.logout(state.sync.token).catch(() => {});
    delete state.sync;
    await persist();
    render();
  }, true);
  return card(
    h('h2', null, 'Synchronisatie'),
    h('p', { id: 'sync-status' }, syncText()),
    S.status.auth ? form : btn('Nu synchroniseren', async () => { await syncNow(true); render(); }),
    state.sync.conflicts.length ? [
      h('h2', null, 'Conflicten'),
      muted('Op twee toestellen verschillend aangepast. De laatst ontvangen waarde staat nu in de app.'),
      state.sync.conflicts.map((c) => h('div', { class: 'note' },
        h('p', null, h('strong', null, conflictSubject(c.key)), `: ${c.path.map((p) => FIELD_NAMES[p] || p).join(' › ')}`),
        muted(`Nu: ${shown(c.kept)}. Andere: ${shown(c.other)}.`),
        h('div', { class: 'row' },
          btn('Andere terugzetten', () => update(() => {
            if (S.restoreValue(state, c)) dismissConflict(c);
            else toast('Dit item bestaat niet meer.');
          })),
          btn('Zo laten', () => update(() => dismissConflict(c)))))),
    ] : null,
    btn('Loskoppelen', disconnect, 'btn link'));
}

/** Numbers come from the server, so this needs a connection. */
async function finaliseOnServer(draft) {
  draft.requestId ||= L.newId('r');
  await persist();
  if (!await syncNow(true)) throw new Error(`Een factuur definitief maken kan alleen online. ${S.status.error}`);
  const { id } = await S.finalise(state.sync.token, draft.requestId, draft);
  state.draft = null;
  await persist();
  await syncNow(true);
  history.replaceState(null, '', '#facturen');
  go(state.invoices.some((i) => i.id === id) ? `factuur/${id}` : 'facturen');
}

/* ---------- lookups ---------- */

const clientById = (id) => state.clients.find((c) => c.id === id);
const visitById = (id) => state.visits.find((v) => v.id === id);
const clientName = (id) => clientById(id)?.name || 'Onbekende klant';
const activeClients = () => state.clients.filter((c) => !c.archived).sort((a, b) => a.name.localeCompare(b.name, 'nl'));
const liveVisits = () => state.visits.filter((v) => v.status !== 'deleted');
const byName = (a, b) => clientName(a.clientId).localeCompare(clientName(b.clientId), 'nl');
const address = (c) => [c.street, [c.zip, c.city].filter(Boolean).join(' ')].filter(Boolean).join(', ');
const telHref = (phone) => `tel:${phone.replace(/[^\d+]/g, '')}`;

/** A connected device waits for the server first, so a removed standard material stays removed. */
function ensureMaterials() {
  if (state.sync && !S.status.at) return false;
  const added = L.addStandardMaterials(state);
  if (added) persist();
  return added;
}

function ensureVisits(until) {
  if (L.generateVisits(state, today, until)) persist();
}

/* ---------- routing ---------- */

const go = (route) => {
  if (location.hash === `#${route}`) render();
  else location.hash = route;
};

function render() {
  let [view, id] = (location.hash.slice(1) || 'planning').split('/');
  // Old addresses keep working.
  if (view === 'vandaag' || view === 'week') {
    setMode(view === 'week' ? 'week' : 'day', false);
    if (view === 'vandaag') planDate = today;
    view = 'planning';
    history.replaceState(null, '', '#planning');
  } else if (view === 'meer') {
    view = 'instellingen';
    history.replaceState(null, '', '#instellingen');
  }
  const route = `${view}/${id || ''}`;
  const views = {
    planning: viewPlanning, klanten: viewClients, klant: viewClient, werkbonnen: viewWorkOrders, bon: viewWorkOrder,
    materiaal: viewMaterials, offertes: viewQuotes, offerte: viewQuote, offertebewerk: viewQuoteEdit, facturen: viewInvoices, concept: viewDraft, factuur: viewInvoice, instellingen: viewSettings,
  };
  const scroll = route === lastRoute ? $main.scrollTop : 0;
  if (view === 'bon' && !lastRoute.startsWith('bon/')) bonFrom = lastRoute.startsWith('planning/') ? 'planning' : 'werkbonnen';
  const page = (views[view] || viewPlanning)(id);
  $title.textContent = page.title;
  $kicker.textContent = page.kicker || '';
  $main.className = `view-${views[view] ? view : 'planning'}`;
  $main.replaceChildren(...page.nodes.flat(Infinity).filter(Boolean));
  renderBrand();
  $main.scrollTop = scroll;
  lastRoute = route;
  const tab = { klant: 'klanten', bon: bonFrom, concept: 'facturen', factuur: 'facturen', offerte: 'offertes', offertebewerk: 'offertes' }[view] || (views[view] ? view : 'planning');
  for (const a of document.querySelectorAll('[data-tab]')) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = (view === 'factuur' || view === 'offerte') && page.docTitle ? page.docTitle : 'Tuinmanager';
}

/** Company name and logo above the desktop sidebar. */
function renderBrand() {
  const { name } = state.settings.company;
  const { logoId } = state.settings;
  const brandName = document.getElementById('brand-name');
  brandName.textContent = name || '';
  brandName.hidden = !name;
  document.getElementById('app-logo').hidden = Boolean(name || logoId);
  if (logoId === brandLogoId) return;
  brandLogoId = logoId;
  const img = document.getElementById('brand-logo');
  img.hidden = true;
  img.removeAttribute('src');
  if (logoId) {
    db.getPhoto(logoId).then((data) => {
      if (!data || brandLogoId !== logoId) return;
      img.src = data;
      img.hidden = false;
    });
  }
}

const backLink = (route, label) => h('a', { class: 'back', href: `#${route}` }, `← ${label}`);
const notFound = (route) => ({ title: 'Niet gevonden', nodes: [backLink(route, 'Terug')] });

/* ---------- Planning ---------- */

function timerVisit() {
  return state.timer ? visitById(state.timer.visitId) : null;
}

function visitCard(v) {
  const overdue = v.status === 'open' && v.date < today;
  const c = clientById(v.clientId);
  const running = state.timer?.visitId === v.id;
  return h('a', { class: 'card visit', href: `#bon/${v.id}` },
    h('span', { class: 'hours' }, `${L.decStr(v.hours)} u`),
    h('span', { class: 'grow' },
      h('strong', null, clientName(v.clientId)),
      h('span', { class: 'muted' }, v.desc),
      h('span', { class: 'muted' }, [c?.city, overdue ? `gepland ${L.fmtDay(v.date)}` : null].filter(Boolean).join(' · '))),
    running ? badge('Klok loopt', 'warn') : L.isClosed(state, v) ? badge('Afgesloten') : v.status === 'done' ? badge('Klaar', 'ok') : overdue ? badge('Te laat', 'warn') : badge('Open'));
}

function backupNudge() {
  if (!state.clients.length) return null;
  const last = state.settings.lastBackup;
  if (last && L.diffDays(last, today) <= 7) return null;
  return h('div', { class: 'note' },
    h('p', null, last ? `Je laatste back-up is van ${L.fmtDate(last)}.` : 'Je hebt nog geen back-up gemaakt. Alles staat enkel op dit toestel.'),
    btn('Back-up maken', makeBackup));
}

function welcomeCard() {
  const choice = (control, hint) => [control, muted(hint)];
  const loadExample = () => update(() => L.addExampleData(state, today));
  return card(
    h('h2', null, 'Welkom bij Tuinmanager'),
    h('p', null, syncAvailable
      ? 'Plan je onderhoud, vul werkbonnen in en maak facturen. Verbonden met de server delen gsm en computer dezelfde gegevens.'
      : 'Plan je onderhoud, vul werkbonnen in en maak facturen. Alles blijft op dit toestel.'),
    muted('Proefmodus staat aan: facturen krijgen het stempel PROEF tot je dat uitzet bij Instellingen.'),
    syncAvailable ? choice(btn('Verbinden met de server', connectDialog, 'btn primary'),
      'Aanmelden om gegevens te delen tussen je toestellen.') : null,
    choice(fileButton('Back-up terugzetten', { accept: '.json,application/json' }, restoreBackup),
      'Gegevens overnemen uit een andere of oude app.'),
    choice(btn('Bedrijfsgegevens invullen', () => { state.settings.welcomed = true; persist(); go('instellingen'); },
      syncAvailable ? 'btn' : 'btn primary'), 'Nieuw beginnen met je eigen zaak.'),
    choice(btn('Voorbeeldgegevens laden', loadExample), 'Uitproberen met verzonnen klanten.'),
    choice(btn('Leeg beginnen', () => update(() => { state.settings.welcomed = true; })),
      syncAvailable ? 'Zonder server: alles blijft op dit toestel.' : 'Zelf klanten toevoegen.'));
}

function rainPanel() {
  const rain = state.rain;
  if (!rain || rain.date !== today) return null;
  const perClient = new Map();
  for (const m of rain.moves) {
    const v = visitById(m.id);
    if (v && v.date === rain.to) perClient.set(v.clientId, clientById(v.clientId));
  }
  return card(
    h('h2', null, `Verschoven naar ${L.fmtDay(rain.to)}`),
    muted('Er wordt niets automatisch verstuurd. Tik om zelf een sms te sturen.'),
    [...perClient.values()].filter(Boolean).map((c) => {
      const body = `Dag ${c.contact || c.name}, door de regen verschuift het tuinwerk van vandaag naar ${L.fmtDay(rain.to)}. Groeten, ${state.settings.company.name || 'je tuinman'}`;
      return c.phone
        ? h('a', { class: 'btn', href: `sms:${c.phone.replace(/[^\d+]/g, '')}?&body=${encodeURIComponent(body)}` }, `Sms naar ${c.name}`)
        : muted(`${c.name}: geen telefoonnummer.`);
    }),
    h('div', { class: 'row' },
      btn('Ongedaan maken', () => update(() => { L.undoRain(state, rain); state.rain = null; })),
      btn('Sluiten', () => update(() => { state.rain = null; }))));
}

function rain() {
  if (!L.openVisitsOn(state, today).length) { toast('Er is geen open werk vandaag om te verschuiven.'); return; }
  update(() => {
    if (timerVisit()?.date === today) stopTimer();
    state.rain = L.rainMove(state, today);
  });
}

function setMode(mode, remember = true) {
  planMode = mode;
  selectedVisit = null;
  if (!remember) return;
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* private mode: not remembered */ }
}

function openDay(date) {
  planDate = date;
  // Looking at one day does not change the remembered view.
  setMode('day', false);
  go('planning');
}

const visitsOn = (date) => liveVisits().filter((v) => v.date === date)
  .sort((a, b) => (a.status === 'done') - (b.status === 'done') || byName(a, b));
const countText = (n) => (n === 1 ? '1 klus' : `${n} klussen`);

function viewPlanning() {
  if (!state.clients.length && !state.settings.welcomed) return { title: 'Planning', nodes: [welcomeCard()] };
  const month = planMode === 'month';
  const shift = (n) => () => {
    planDate = month ? L.addMonths(planDate, n) : L.addDays(planDate, planMode === 'week' ? n * 7 : n);
    selectedVisit = null;
    render();
  };
  const bar = h('div', { class: 'plan-bar' },
    h('div', { class: 'switch', role: 'group', 'aria-label': 'Weergave' }, [['day', 'Dag'], ['week', 'Week'], ['month', 'Maand']].map(([mode, label]) => btn(label,
      () => { setMode(mode); render(); }, 'toggle', { 'aria-pressed': String(planMode === mode) }))),
    h('div', { class: 'row plan-nav' },
      btn('‹ Vorige', shift(-1)),
      btn('Vandaag', () => { planDate = today; selectedVisit = null; render(); }),
      btn('Volgende ›', shift(1))));
  const view = month ? monthView() : planMode === 'week' ? weekView() : dayView();
  return { title: 'Planning', kicker: view.kicker, nodes: [bar, view.nodes] };
}

/* ----- day ----- */

const line = (href, title, sub, end) => h('a', { class: 'line', href: `#${href}` },
  h('span', { class: 'grow' }, h('strong', null, title), h('span', { class: 'muted' }, sub)), end);

function billingPanels() {
  const billable = L.billableVisits(state);
  const unpaid = L.unpaidInvoices(state, today);
  return [
    panel(`Nog te factureren (${billable.length})`,
      billable.length ? billable.map((v) => line(`bon/${v.id}`, clientName(v.clientId), `${L.fmtDay(v.date)} · ${v.desc}`)) : muted('Geen werkbonnen die nog gefactureerd moeten worden.'),
      billable.length ? h('a', { class: 'btn', href: '#werkbonnen' }, 'Naar werkbonnen') : null),
    panel(`Onbetaalde facturen (${unpaid.list.length})`,
      h('p', { class: 'amount' }, L.euro(unpaid.totalCents)),
      unpaid.overdue ? h('p', { class: 'load full' }, `${unpaid.overdue} vervallen`) : null,
      unpaid.list.map((i) => line(`factuur/${i.id}`, i.client.name, `${i.number} · ${L.euro(i.totalCents)}`, invoiceStatus(i))),
      state.settings.proef ? muted('Proeffacturen tellen niet mee.') : null),
  ];
}

function dayView() {
  ensureVisits(planDate);
  const isToday = planDate === today;
  const visits = visitsOn(planDate);
  const overdue = isToday ? liveVisits().filter((v) => v.status === 'open' && v.date < today).sort((a, b) => a.date.localeCompare(b.date)) : [];
  const running = timerVisit();
  const alerts = isToday ? [
    running && running.date !== today ? h('a', { class: 'note', href: `#bon/${running.id}` }, `De klok loopt nog bij ${clientName(running.clientId)}.`) : null,
    rainPanel(),
  ] : [];
  const rainButton = isToday ? btn('Regendag: schuif open werk door', rain, 'btn rain') : null;
  const jobButton = btn('+ Eenmalige klus', () => jobDialog({ date: planDate }));
  const hoursButton = planDate > today ? null : btn('+ Uren noteren', () => hoursDialog({ date: planDate }), 'btn primary');
  const list = visits.length ? visits.map(visitCard) : muted('Niets gepland.');
  const kicker = `${L.DAY_LONG[L.weekday(planDate)]} ${L.fmtDayYear(planDate).slice(3)}${state.settings.proef ? ' · proefmodus' : ''}`;
  if (wide.matches) {
    return {
      kicker,
      nodes: [alerts, h('div', { class: isToday ? 'dash' : 'dash single' },
        h('div', { class: 'col' }, panel(`${isToday ? 'Vandaag' : L.fmtDay(planDate)} (${visits.length})`, hoursButton, h('div', { class: 'row' }, jobButton, rainButton), list)),
        isToday ? [
          h('div', { class: 'col' }, panel(`Nog niet afgewerkt (${overdue.length})`, overdue.length ? overdue.map(visitCard) : muted('Niets blijven liggen.'))),
          h('div', { class: 'col' }, billingPanels()),
        ] : null), isToday ? backupNudge() : null],
    };
  }
  return {
    kicker,
    nodes: [
      alerts,
      hoursButton,
      rainButton,
      overdue.length ? [h('h2', null, 'Nog niet afgewerkt'), overdue.map(visitCard), h('h2', null, 'Vandaag')] : null,
      list,
      jobButton,
      isToday ? [billingPanels(), backupNudge()] : null,
    ],
  };
}

/* ----- moving visits ----- */

function moveTo(v, date) {
  if (!L.isDate(date)) return;
  update(() => {
    if (L.moveVisit(v, date)) toast(`${clientName(v.clientId)} verplaatst naar ${L.fmtDayYear(date)}.`);
    selectedVisit = null;
  });
}

function removeVisit(v, after) {
  confirmDialog('Klus verwijderen?', `${clientName(v.clientId)} – ${v.desc} op ${L.fmtDayYear(v.date)}. Alleen deze beurt wordt verwijderd, ingevulde gegevens en foto's gaan verloren.`, 'Verwijderen', async () => {
    if (state.timer?.visitId === v.id) state.timer = null;
    const photos = L.deleteVisit(v);
    selectedVisit = null;
    if (await persist()) await db.deletePhotos(photos);
    after?.();
    render();
  }, true);
}

function weekVisit(v) {
  const selected = selectedVisit === v.id;
  const chip = btn(
    `${clientName(v.clientId)} · ${v.desc} (${L.decStr(v.hours)} u)${v.status === 'done' ? ' · klaar' : ''}`,
    () => { selectedVisit = selected ? null : v.id; render(); },
    `chip${selected ? ' on' : ''}`, { 'aria-expanded': String(selected) });
  return selected ? [chip, movePanel(v, 6)] : chip;
}

function movePanel(v, dayCount) {
  const date = input(v.date, { type: 'date' });
  const monday = L.startOfWeek(v.date);
  return h('div', { class: 'move' },
    v.status === 'open' ? [
      h('div', { class: 'days' }, [0, 1, 2, 3, 4, 5, 6].slice(0, dayCount).map((i) => {
        const d = L.addDays(monday, i);
        return btn(L.DAY_NAMES[i], () => moveTo(v, d), 'btn small', { 'aria-label': `Verplaats naar ${L.fmtDay(d)}`, disabled: d === v.date });
      })),
      h('div', { class: 'row end' }, field('Andere datum', date), btn('Verplaats', () => moveTo(v, date.value))),
    ] : null,
    h('div', { class: 'row' },
      h('a', { class: 'btn', href: `#bon/${v.id}` }, 'Werkbon'),
      v.status === 'open' ? btn('Verwijderen', () => removeVisit(v), 'btn danger') : null));
}

/** Desktop card; open visits can be dragged to another day. `compact` is the month chip. */
function calendarCard(v, compact) {
  const open = v.status === 'open';
  const selected = selectedVisit === v.id;
  const toggle = () => { selectedVisit = selected ? null : v.id; render(); };
  const hours = `${L.decStr(v.hours)} u${open ? '' : ' · klaar'}`;
  // A div, because Firefox cannot drag a button.
  return h('div', {
    class: `event${compact ? ' compact' : ''}${selected ? ' on' : ''}${open ? '' : ' done'}`, role: 'button', tabindex: '0', 'aria-expanded': String(selected),
    title: compact ? `${clientName(v.clientId)} · ${v.desc} · ${hours}` : null,
    draggable: open ? 'true' : null,
    onclick: toggle,
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } },
    ondragstart: (e) => { draggedVisit = v.id; e.dataTransfer.setData('text/plain', v.id); e.dataTransfer.effectAllowed = 'move'; },
    ondragend: () => { draggedVisit = null; },
  },
    h('strong', null, clientName(v.clientId)),
    compact ? null : [h('span', null, v.desc), h('span', { class: 'muted' }, hours)]);
}

function dropTarget(el, date) {
  el.dataset.date = date;
  el.addEventListener('dragover', (e) => {
    if (!draggedVisit) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    el.classList.add('drop');
  });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('drop'); });
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('drop');
    const v = draggedVisit && visitById(draggedVisit);
    draggedVisit = null;
    if (v && v.date !== date) moveTo(v, date);
  });
  return el;
}

/** Move panel above a desktop calendar for the clicked visit. */
function selectedPanel(from, to) {
  const v = liveVisits().find((x) => x.id === selectedVisit && x.date >= from && x.date <= to);
  return v ? card(h('strong', null, `${clientName(v.clientId)} · ${v.desc} · ${L.fmtDay(v.date)}`), movePanel(v, 7)) : null;
}

/* ----- week ----- */

function calendarDay(date, i, visits, hours) {
  return dropTarget(h('section', { class: `day${date === today ? ' today' : ''}`, 'aria-label': `${L.DAY_LONG[i]} ${L.fmtDay(date).slice(3)}` },
    h('h2', null, h('button', { type: 'button', class: 'day-open', onclick: () => openDay(date) },
      L.DAY_LONG[i], h('span', { class: 'muted' }, L.fmtDay(date).slice(3)))),
    h('span', { class: hours > 8 ? 'load full' : 'load' }, hours ? `${L.decStr(hours)} u${hours > 8 ? ' · te vol' : ''}` : 'vrij'),
    visits.map((v) => calendarCard(v)),
    btn('+ klus', () => jobDialog({ date }), 'btn link', { 'aria-label': `Klus toevoegen op ${L.fmtDay(date)}` })), date);
}

function weekView() {
  const start = L.startOfWeek(planDate);
  const end = L.addDays(start, 6);
  // Far-ahead weeks are filled when you browse to them.
  ensureVisits(end);
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const date = L.addDays(start, i);
    const visits = liveVisits().filter((v) => v.date === date).sort(byName);
    const hours = visits.reduce((t, v) => t + v.hours, 0);
    if (wide.matches) return calendarDay(date, i, visits, hours);
    if (i === 6 && !visits.length) return null;
    return h('section', { class: `card${date === today ? ' today' : ''}` },
      h('div', { class: 'between' },
        h('h2', null, h('button', { type: 'button', class: 'day-open', onclick: () => openDay(date) }, `${L.DAY_LONG[i]} ${L.fmtDay(date).slice(3)}`)),
        h('span', { class: hours > 8 ? 'load full' : 'load' }, hours ? `${L.decStr(hours)} u${hours > 8 ? ' · te vol' : ''}` : 'vrij')),
      visits.map(weekVisit),
      btn('+ klus', () => jobDialog({ date }), 'btn link', { 'aria-label': `Klus toevoegen op ${L.fmtDay(date)}` }));
  });
  return {
    kicker: `${L.fmtDay(start)} tot ${L.fmtDayYear(end)}`,
    nodes: wide.matches ? [
      muted('Sleep een klus naar een andere dag, of klik erop voor meer opties.'),
      selectedPanel(start, end),
      h('div', { class: 'calendar' }, days),
    ] : [muted('Tik op een klus om ze te verplaatsen.'), days],
  };
}

/* ----- month ----- */

const MONTH_CHIPS = 3;

function monthCell(date, inMonth) {
  const visits = visitsOn(date);
  const cls = `${date === today ? ' today' : ''}${inMonth ? '' : ' outside'}`;
  const number = String(Number(date.slice(8)));
  const label = `${L.fmtDay(date)}: ${visits.length ? countText(visits.length) : 'niets gepland'}`;
  if (!wide.matches) {
    const late = date < today && visits.some((v) => v.status === 'open');
    const open = visits.some((v) => v.status === 'open');
    return h('button', { type: 'button', class: `mcell${cls}`, 'aria-label': label, onclick: () => openDay(date) },
      h('span', null, number),
      visits.length ? h('span', { class: `count${late ? ' late' : open ? '' : ' done'}` }, visits.length) : null);
  }
  const more = visits.length - MONTH_CHIPS;
  return dropTarget(h('div', { class: `mday${cls}` },
    h('button', { type: 'button', class: 'day-open', 'aria-label': label, onclick: () => openDay(date) }, number),
    visits.slice(0, MONTH_CHIPS).map((v) => calendarCard(v, true)),
    more > 0 ? btn(`+${more}`, () => openDay(date), 'btn link more', { 'aria-label': `Nog ${more} op ${L.fmtDay(date)}` }) : null), date);
}

function monthView() {
  const weeks = L.monthGrid(planDate);
  const first = weeks[0][0];
  const last = weeks.at(-1)[6];
  ensureVisits(last);
  const month = planDate.slice(0, 7);
  return {
    kicker: `${L.MONTH_LONG[Number(planDate.slice(5, 7)) - 1]} ${planDate.slice(0, 4)}`,
    nodes: [
      wide.matches ? [muted('Sleep een klus naar een andere dag. Klik op een dagnummer voor de dag.'), selectedPanel(first, last)] : null,
      h('div', { class: 'month' },
        L.DAY_NAMES.map((d) => h('div', { class: 'mhead' }, d)),
        weeks.flat().map((date) => monthCell(date, date.startsWith(month)))),
    ],
  };
}

/* ---------- billing fields shared by task and job dialogs ---------- */

function billingFields(item, clientId) {
  const billing = select([['fixed', 'Vaste prijs per beurt'], ['hourly', 'Uurtarief']], item.billing || 'fixed');
  const price = decimalInput(item.priceCents != null && item.billing !== 'hourly' ? L.centsStr(item.priceCents) : '');
  // Left empty, an hourly price follows the client's rate.
  const rate = decimalInput(item.billing === 'hourly' && item.priceCents != null ? L.centsStr(item.priceCents) : '');
  const setClient = (id) => { rate.placeholder = L.centsStr(L.clientRate(state, id)); };
  setClient(clientId);
  const priceField = field('Prijs per beurt, excl. btw (€)', price);
  const rateField = field('Uurtarief, excl. btw (€)', rate, 'Leeg = het tarief van de klant.');
  const sync = () => {
    priceField.hidden = billing.value !== 'fixed';
    rateField.hidden = billing.value !== 'hourly';
  };
  billing.addEventListener('change', sync);
  sync();
  return {
    nodes: [field('Aanrekenen', billing), priceField, rateField],
    setClient,
    read() {
      if (billing.value === 'hourly' && !rate.value.trim()) return { billing: 'hourly', priceCents: null };
      const cents = L.parseCents(billing.value === 'hourly' ? rate.value : price.value);
      if (Number.isNaN(cents) || cents < 0) throw new Error('Vul een geldige prijs in.');
      return { billing: billing.value, priceCents: cents };
    },
  };
}

function readHours(el) {
  const n = L.parseDecimal(el.value);
  if (Number.isNaN(n) || n <= 0 || n > 24) throw new Error('Vul het geschatte aantal uren in (bv. 1,5).');
  return n;
}

/** A new one-off job, or with `visit` the planning data of an open one. */
function jobDialog({ date, clientId, visit }) {
  const clients = activeClients();
  // The client of a job may have been archived since it was planned.
  const own = visit && clientById(visit.clientId);
  if (own?.archived) clients.push(own);
  if (!clients.length) {
    toast('Voeg eerst een klant toe.');
    go('klanten');
    return;
  }
  const recurring = Boolean(visit?.taskId);
  const client = select(clients.map((c) => [c.id, c.name]), visit?.clientId || clientId || clients[0].id, { disabled: recurring });
  const desc = input(visit?.desc);
  const when = input(visit?.date || date, { type: 'date' });
  const hours = decimalInput(L.decStr(visit?.hours ?? 1));
  const billing = billingFields(visit || {}, client.value);
  client.addEventListener('change', () => billing.setClient(client.value));
  const title = visit ? 'Klus bewerken' : 'Eenmalige klus';
  dialog(title, h('div', { class: 'stack' },
    recurring ? h('div', { class: 'note' }, 'Deze beurt komt uit terugkerend onderhoud. Je wijzigt alleen deze beurt. De reeks pas je aan op de klantfiche.') : null,
    field('Klant', client), field('Omschrijving', desc), field('Datum', when), field('Geschatte uren', hours), billing.nodes), [
    {
      label: visit ? 'Bewaren' : 'Inplannen', cls: 'btn primary', run() {
        if (!desc.value.trim()) throw new Error('Vul een omschrijving in.');
        if (!L.isDate(when.value)) throw new Error('Kies een datum.');
        const data = {
          clientId: client.value, desc: desc.value.trim(), date: when.value, hours: readHours(hours),
          ...billing.read(),
        };
        if (visit) {
          update(() => { L.editVisit(visit, data); });
          return;
        }
        const added = L.makeVisit({ ...data, touched: true });
        added.checklist = [{ text: added.desc, done: false }];
        update(() => state.visits.push(added));
        toast(`Klus ingepland op ${L.fmtDayYear(added.date)}.`);
      },
    },
    { label: 'Annuleren' },
  ]);
}

/* ---------- uren noteren ---------- */

/** Work done, entered in one go: client, hours, material. It lands with the werkbonnen to invoice. */
function hoursDialog({ date = today, clientId } = {}) {
  const clients = activeClients();
  if (!clients.length) {
    toast('Voeg eerst een klant toe.');
    go('klanten');
    return;
  }
  // Nothing preselected, so hours never land with the wrong client by accident.
  const client = select([['', 'Kies een klant'], ...clients.map((c) => [c.id, c.name])], clientId || (clients.length === 1 ? clients[0].id : ''));
  const when = input(date > today ? today : date, { type: 'date', max: today });
  const hours = decimalInput('', { placeholder: 'bv. 3,5' });
  const desc = input('Tuinwerk');
  const catalogue = L.pricedMaterials(state);
  const amounts = catalogue.map((m) => [m, decimalInput('', { class: 'qty', placeholder: '0', 'aria-label': `Aantal ${m.name} (${m.unit})` })]);
  const other = input('');
  const otherPrice = decimalInput('');
  const planned = h('div', { class: 'note' });
  const showPlanned = () => {
    const open = liveVisits().filter((v) => v.clientId === client.value && v.date === when.value && v.status === 'open');
    planned.hidden = !open.length;
    planned.replaceChildren(
      h('span', null, 'Voor deze klant staat die dag al een klus gepland. Vul die werkbon in, anders staat het werk er twee keer.'),
      ...open.map((v) => btn(`Werkbon "${v.desc}" openen`, () => { closeDialogs(); go(`bon/${v.id}`); })));
  };
  for (const el of [client, when]) el.addEventListener('change', showPlanned);
  showPlanned();
  dialog('Uren noteren', h('div', { class: 'stack' },
    field('Klant', client), field('Datum', when), planned, field('Gewerkte uren', hours), field('Omschrijving', desc),
    catalogue.length ? h('h3', null, 'Materiaal (aantal)') : null,
    amounts.map(([m, el]) => h('div', { class: 'item' }, h('span', { class: 'grow' }, `${m.name} (${m.unit})`), el)),
    h('div', { class: 'two' }, field('Ander materiaal', other), field('Prijs excl. btw (€)', otherPrice))), [
    {
      label: 'Klaar', cls: 'btn primary', run() {
        if (!clientById(client.value)) throw new Error('Kies een klant.');
        if (!L.isDate(when.value) || when.value > today) throw new Error('Kies de dag waarop je gewerkt hebt.');
        const worked = L.parseDecimal(hours.value);
        if (!(worked > 0 && worked <= 24)) throw new Error('Vul de gewerkte uren in (bv. 3,5).');
        const materials = [];
        for (const [m, el] of amounts) {
          if (!el.value.trim()) continue;
          const qty = L.parseDecimal(el.value);
          if (!(qty >= 0)) throw new Error(`${m.name}: vul een geldig aantal in.`);
          if (qty) materials.push({ name: m.name, unit: m.unit, qty, priceCents: L.materialPrice(state, client.value, m) });
        }
        if (other.value.trim() || otherPrice.value.trim()) {
          const priceCents = L.parseCents(otherPrice.value);
          if (!other.value.trim() || Number.isNaN(priceCents)) throw new Error('Ander materiaal: vul een omschrijving en een prijs in.');
          materials.push({ name: other.value.trim(), unit: 'stuk', qty: 1, priceCents });
        }
        const added = L.loggedVisit({
          clientId: client.value, date: when.value, hours: worked, desc: desc.value.trim() || 'Tuinwerk', materials,
        });
        update(() => state.visits.push(added));
        toast(`${L.decStr(worked)} u genoteerd bij ${clientName(added.clientId)}. Staat bij Werkbonnen, nog te factureren.`);
      },
    },
    { label: 'Annuleren' },
  ]);
}

/* ---------- Klanten ---------- */

const CLIENT_FIELDS = [
  ['name', 'Naam'], ['contact', 'Contactpersoon'], ['street', 'Straat en nummer'], ['zip', 'Postcode', { inputmode: 'numeric' }],
  ['city', 'Gemeente'], ['phone', 'Telefoon', { type: 'tel' }], ['email', 'E-mail', { type: 'email' }],
  ['vat', 'Btw-nummer (optioneel)'],
];

function clientDialog(client) {
  const inputs = Object.fromEntries(CLIENT_FIELDS.map(([key, , attrs]) => [key, input(client?.[key], attrs)]));
  const notes = textarea(client?.notes);
  const priceInput = (own, standard) => decimalInput(own != null ? L.centsStr(own) : '', { placeholder: L.centsStr(standard) });
  const rate = priceInput(client?.rateCents, state.settings.rateCents);
  const materials = L.pricedMaterials(state).map((m) => [m, priceInput(client?.materialPrices?.[m.id], m.priceCents)]);
  // Empty means: use the default.
  const readPrice = (el, label) => {
    if (!el.value.trim()) return null;
    const cents = L.parseCents(el.value);
    if (!(cents >= 0)) throw new Error(`${label}: vul een geldige prijs in of laat leeg.`);
    return cents;
  };
  dialog(client ? 'Klant bewerken' : 'Nieuwe klant', h('div', { class: 'stack' },
    CLIENT_FIELDS.map(([key, label]) => field(label, inputs[key])),
    field('Notities (hond, poortcode, sleutel)', notes),
    h('h3', null, 'Tarieven voor deze klant'),
    muted('Excl. btw. Leeg = de standaardprijs uit Instellingen.'),
    field('Uurtarief (€)', rate),
    materials.map(([m, el]) => field(`${m.name}, per ${m.unit} (€)`, el))), [
    {
      label: 'Bewaren', cls: 'btn primary', run() {
        const data = Object.fromEntries(CLIENT_FIELDS.map(([key]) => [key, inputs[key].value.trim()]));
        data.notes = notes.value.trim();
        if (!data.name) throw new Error('Vul een naam in.');
        data.rateCents = readPrice(rate, 'Uurtarief');
        // Prices of materials no longer in the catalogue are kept.
        data.materialPrices = { ...client?.materialPrices };
        for (const [m, el] of materials) {
          const cents = readPrice(el, m.name);
          if (cents === null) delete data.materialPrices[m.id];
          else data.materialPrices[m.id] = cents;
        }
        if (client) update(() => Object.assign(client, data));
        else {
          const created = { id: L.newId('c'), archived: false, ...data };
          state.clients.push(created);
          state.settings.welcomed = true;
          persist();
          go(`klant/${created.id}`);
        }
      },
    },
    { label: 'Annuleren' },
  ]);
}

function viewClients() {
  const list = h('div', { class: 'stack' });
  const fill = () => {
    const found = L.clientRows(state, clientSearch, showArchived, today);
    const label = (c) => `${c.name}${c.archived ? ' (gearchiveerd)' : ''}`;
    list.replaceChildren(...(!wide.matches ? found.map(({ client: c }) => h('a', { class: 'card', href: `#klant/${c.id}` },
      h('strong', null, label(c)),
      h('span', { class: 'muted' }, address(c) || 'Geen adres')))
      : found.length ? [table(['Naam', 'Gemeente', 'Telefoon', 'Taken', 'Volgend bezoek'], found.map(({ client: c, tasks, next }) => ({
        href: `klant/${c.id}`,
        cells: [label(c), c.city, c.phone, tasks, next ? L.fmtDayYear(next) : '–'],
      })))] : []));
    if (!found.length) list.append(muted(state.clients.length ? 'Geen klanten gevonden.' : 'Nog geen klanten.'));
  };
  fill();
  const search = input(clientSearch, { type: 'search', placeholder: 'Naam, gemeente, telefoon', oninput: (e) => { clientSearch = e.target.value; fill(); } });
  return {
    title: 'Klanten',
    kicker: `${activeClients().length} actief`,
    nodes: [
      btn('+ Nieuwe klant', () => clientDialog(null), 'btn primary'),
      field('Zoeken', search),
      list,
      state.clients.some((c) => c.archived)
        ? btn(showArchived ? 'Verberg gearchiveerde' : 'Toon gearchiveerde', () => { showArchived = !showArchived; render(); }, 'btn link')
        : null,
    ],
  };
}

function freqText(task) {
  const freq = L.FREQS.find((f) => f[0] === task.freq)?.[1] || '';
  const price = task.billing === 'hourly' ? `${L.euro(L.visitPrice(state, task))} per uur` : `${L.euro(task.priceCents)} per beurt`;
  return `${freq.toLowerCase()} · ${L.decStr(task.hours)} u · ${price}`;
}

function monthsText(task) {
  const possible = L.slotMonths(task.freq, task.start);
  const active = possible.filter((m) => task.months.includes(m));
  return active.length === 12 ? 'Het hele jaar' : active.map((m) => L.MONTH_NAMES[m - 1]).join(', ');
}

function taskDialog(clientId, task) {
  const desc = input(task?.desc);
  const freq = select(L.FREQS, task?.freq || 'w2');
  const start = input(task?.start || today, { type: 'date' });
  const end = input(task?.end || '', { type: 'date' });
  const hours = decimalInput(L.decStr(task?.hours ?? 1));
  const billing = billingFields(task || {}, clientId);
  const chosen = new Set(task?.months || [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  const preview = h('p', { class: 'preview' });
  const startLabel = h('span');
  // Only weekly tasks have a season. For the others the start date says it all.
  const seasonal = () => L.slotMonths(freq.value, start.value).length === 12;
  const activeMonths = () => (seasonal() ? [...chosen].sort((a, b) => a - b) : L.slotMonths('', ''));
  // Older quarterly and half-yearly tasks can skip months; saving drops that, so say so first.
  const skipped = task ? L.slotMonths(task.freq, task.start).filter((m) => !task.months.includes(m)) : [];
  const skippedNote = skipped.length && L.slotMonths(task.freq, task.start).length < 12
    ? h('p', { class: 'note' }, `Deze taak slaat nu ${skipped.map((m) => L.MONTH_NAMES[m - 1]).join(' en ')} over. Als je bewaart, wordt ze elke keer ingepland.`)
    : null;
  const showPreview = () => {
    const from = L.isDate(start.value) && start.value > today ? start.value : today;
    const all = L.taskSlots({ start: start.value, end: end.value, freq: freq.value, months: activeMonths() }, from, L.addDays(from, 800));
    const next = all.slice(0, 4).map(L.fmtDayYear).join(', ');
    if (!all.length) preview.textContent = 'Geen beurten: kijk de datums en maanden na.';
    else if (!L.isDate(end.value)) preview.textContent = `Volgende: ${next}, … en zo verder, zonder einde.`;
    else preview.textContent = `Volgende: ${next}${all.length > 4 ? ', …' : ''} (tot en met ${L.fmtDayYear(end.value)}).`;
  };
  const months = h('div', { class: 'months', role: 'group', 'aria-label': 'Actieve maanden' }, L.MONTH_NAMES.map((name, i) => {
    const b = btn(name, () => {
      if (chosen.has(i + 1)) chosen.delete(i + 1);
      else chosen.add(i + 1);
      b.setAttribute('aria-pressed', String(chosen.has(i + 1)));
      showPreview();
    }, 'toggle', { 'aria-pressed': String(chosen.has(i + 1)) });
    return b;
  }));
  const season = h('div', { class: 'stack' }, h('span', { class: 'label' }, 'In welke maanden?'), months);
  const showFields = () => {
    season.hidden = !seasonal();
    startLabel.textContent = seasonal() ? 'Startdatum (bepaalt de weekdag)' : 'Startdatum (bepaalt de maanden en de dag)';
    showPreview();
  };
  for (const el of [freq, start, end]) el.addEventListener('change', showFields);
  showFields();
  dialog(task ? 'Onderhoud bewerken' : 'Nieuw terugkerend onderhoud', h('div', { class: 'stack' },
    field('Omschrijving', desc), field('Hoe vaak?', freq), field(startLabel, start),
    field('Einddatum (optioneel)', end, 'Leeg laten: het onderhoud loopt door.'), skippedNote, season, preview,
    field('Geschatte uren per beurt', hours), billing.nodes,
    task ? muted('Wijzigingen gelden voor toekomstige beurten die je nog niet verplaatst, ingevuld of verwijderd hebt.') : null), [
    {
      label: 'Bewaren', cls: 'btn primary', run() {
        if (!desc.value.trim()) throw new Error('Vul een omschrijving in.');
        if (!L.isDate(start.value)) throw new Error('Kies een startdatum.');
        if (end.value && end.value < start.value) throw new Error('De einddatum ligt voor de startdatum.');
        if (!activeMonths().length) throw new Error('Kies minstens één maand.');
        const data = {
          desc: desc.value.trim(), freq: freq.value, start: start.value, end: end.value, months: activeMonths(),
          hours: readHours(hours), ...billing.read(),
        };
        update(() => {
          if (task) {
            Object.assign(task, data);
            L.regenerateTask(state, task.id, today);
          } else {
            state.tasks.push({ id: L.newId('t'), clientId, checklist: [], since: today, ...data });
            L.generateVisits(state, today);
          }
        });
      },
    },
    { label: 'Annuleren' },
  ]);
}

function deleteClient(client) {
  const invoiced = state.invoices.some((i) => i.client.id === client.id);
  const message = invoiced
    ? `${client.name} heeft facturen en wordt daarom gearchiveerd. Geplande beurten verdwijnen, facturen en werkbonnen blijven.`
    : `${client.name} wordt verwijderd, samen met alle afspraken, werkbonnen, offertes en foto's. Dit kan niet ongedaan gemaakt worden.`;
  confirmDialog(invoiced ? 'Klant archiveren?' : 'Klant verwijderen?', message, invoiced ? 'Archiveren' : 'Verwijderen', async () => {
    const mine = state.visits.filter((v) => v.clientId === client.id);
    const gone = mine.filter((v) => !invoiced || (v.status === 'open' && !L.hasWork(v)));
    const goneIds = new Set(gone.map((v) => v.id));
    const photos = gone.flatMap((v) => [...v.photos.before, ...v.photos.after]);
    state.visits = state.visits.filter((v) => !goneIds.has(v.id));
    if (state.timer && goneIds.has(state.timer.visitId)) state.timer = null;
    if (state.draft?.clientId === client.id) state.draft = null;
    if (invoiced) client.archived = true;
    else {
      state.clients = state.clients.filter((c) => c.id !== client.id);
      state.tasks = state.tasks.filter((t) => t.clientId !== client.id);
      state.quotes = state.quotes.filter((q) => q.clientId !== client.id);
    }
    if (await persist()) await db.deletePhotos(photos);
    go('klanten');
  }, true);
}

function viewClient(id) {
  const client = clientById(id);
  if (!client) return notFound('klanten');
  const tasks = state.tasks.filter((t) => t.clientId === id);
  const upcoming = liveVisits().filter((v) => v.clientId === id && v.status === 'open').sort((a, b) => a.date.localeCompare(b.date)).slice(0, 4);
  const done = liveVisits().filter((v) => v.clientId === id && v.status === 'done').sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  const where = address(client);
  return {
    title: client.name,
    kicker: client.archived ? 'Gearchiveerde klant' : 'Klant',
    nodes: [
      backLink('klanten', 'Klanten'),
      columns([card(
        client.contact ? h('p', null, client.contact) : null,
        where ? h('p', null, where) : null,
        client.phone ? h('p', null, client.phone) : null,
        client.email ? h('p', null, client.email) : null,
        client.vat ? h('p', null, `Btw ${client.vat}`) : null,
        client.rateCents != null ? h('p', null, `Eigen uurtarief ${L.euro(client.rateCents)}`) : null,
        state.settings.materials.filter((m) => client.materialPrices[m.id] !== undefined)
          .map((m) => h('p', null, `Eigen prijs ${m.name}: ${L.euro(client.materialPrices[m.id])} per ${m.unit}`)),
        h('div', { class: 'row' },
          client.phone ? h('a', { class: 'btn', href: telHref(client.phone) }, 'Bellen') : null,
          where ? h('a', { class: 'btn', href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Route') : null,
          btn('Bewerken', () => clientDialog(client)))),
      client.notes ? h('div', { class: 'note pre' }, client.notes) : null,
      ], [
      client.archived
        ? btn('Terug actief maken', () => update(() => {
          client.archived = false;
          for (const t of tasks) L.regenerateTask(state, t.id, today);
        }), 'btn primary')
        : [
          h('h2', null, 'Terugkerend onderhoud'),
          tasks.map((t) => card(
            h('strong', null, t.desc),
            h('span', { class: 'muted' }, freqText(t)),
            h('span', { class: 'muted' }, t.end ? `${monthsText(t)} · tot en met ${L.fmtDayYear(t.end)}` : monthsText(t)),
            h('div', { class: 'row' },
              btn('Bewerken', () => taskDialog(id, t)),
              btn('Stoppen', () => confirmDialog('Onderhoud stoppen?', `"${t.desc}" wordt niet meer ingepland. Afgewerkte en ingevulde werkbonnen blijven.`, 'Stoppen', () => update(() => {
                L.removeTask(state, t.id);
                if (state.timer && !visitById(state.timer.visitId)) state.timer = null;
              }), true), 'btn danger')))),
          btn('+ Onderhoud toevoegen', () => taskDialog(id, null), 'btn primary'),
          btn('+ Eenmalige klus', () => jobDialog({ date: today, clientId: id })),
          btn('+ Uren noteren', () => hoursDialog({ clientId: id })),
          btn('+ Offerte', () => quoteDialog(id)),
        ],
      state.quotes.some((q) => q.clientId === id) ? [h('h2', null, 'Offertes'), state.quotes.filter((q) => q.clientId === id).reverse().map(quoteCard)] : null,
      upcoming.length ? [h('h2', null, 'Gepland'), upcoming.map(visitCard)] : null,
      done.length ? [h('h2', null, 'Laatst afgewerkt'), done.map((v) => h('a', { class: 'card', href: `#bon/${v.id}` }, h('strong', null, L.fmtDayYear(v.date)), h('span', { class: 'muted' }, v.desc)))] : null,
      client.archived ? null : btn(state.invoices.some((i) => i.client.id === id) ? 'Klant archiveren' : 'Klant verwijderen', () => deleteClient(client), 'btn danger'),
      ]),
    ],
  };
}

/* ---------- images ---------- */

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Dit bestand kan niet als afbeelding gelezen worden.')); };
    img.src = url;
  });
}

async function downscale(file, max, type) {
  const img = await loadImage(file);
  // Some SVG files have no intrinsic size.
  const w = img.naturalWidth || max;
  const ht = img.naturalHeight || max;
  const scale = file.type === 'image/svg+xml' ? max / Math.max(w, ht) : Math.min(1, max / Math.max(w, ht));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(ht * scale));
  const ctx = canvas.getContext('2d');
  if (type === 'image/jpeg') {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL(type, 0.8);
}

function storedImage(id, alt) {
  const img = h('img', { alt });
  db.getPhoto(id).then((data) => { if (data) img.src = data; });
  return img;
}

function fileButton(label, attrs, onFile, cls = 'btn file') {
  const el = h('input', {
    type: 'file', ...attrs,
    onchange: async () => {
      const file = el.files[0];
      el.value = '';
      if (!file) return;
      try { await onFile(file); } catch (err) { toast(err.message); }
    },
  });
  return h('label', { class: cls }, label, el);
}

/* ---------- Werkbon ---------- */

/** Adds the running time to its visit. Does not save. */
function stopTimer() {
  const timer = state.timer;
  if (!timer) return;
  state.timer = null;
  const v = visitById(timer.visitId);
  if (!v) return;
  const minutes = L.timerMinutes(Date.now() - timer.start);
  v.minutes += minutes;
  v.touched = true;
  toast(minutes ? `${L.decStr(minutes / 60)} u bijgeteld bij ${clientName(v.clientId)}.` : 'Minder dan een minuut: niets bijgeteld.');
}

function elapsedText() {
  const secs = Math.max(0, Math.floor((Date.now() - state.timer.start) / 1000));
  const two = (n) => String(n).padStart(2, '0');
  return `Stop · ${Math.floor(secs / 3600)}:${two(Math.floor(secs / 60) % 60)}:${two(secs % 60)}`;
}

function startDraft(clientId, visitIds, quoteId, draft) {
  const make = () => {
    state.draft = draft || (quoteId ? L.makeQuoteDraft(state, quoteId, visitIds, today) : L.makeDraft(state, clientId, visitIds, today));
    billSelection = new Set();
    persist();
    go('concept');
  };
  if (state.draft) confirmDialog('Concept vervangen?', `Er staat nog een niet-afgewerkte factuur klaar voor ${clientName(state.draft.clientId)}.`, 'Vervangen', make, true);
  else make();
}

function finishVisit(v, workDate) {
  if (state.timer?.visitId === v.id) stopTimer();
  if (v.billing === 'hourly' && !v.minutes) { persist(); render(); toast('Vul eerst de gewerkte tijd in.'); return; }
  if (!L.isDate(workDate)) { toast('Kies wanneer het werk is uitgevoerd.'); return; }
  update(() => {
    v.status = 'done';
    v.touched = true;
    v.date = workDate;
    delete v.workDate;
    // Remember the checklist for the next visits of this task.
    const task = state.tasks.find((t) => t.id === v.taskId);
    if (task) {
      task.checklist = L.taskChecklist(task, v);
      for (const other of state.visits) {
        if (other.taskId === task.id && other.status === 'open' && !other.touched) {
          other.checklist = task.checklist.map((text) => ({ text, done: false }));
        }
      }
    }
  });
  dialog('Werk is klaar', h('p', null, `${clientName(v.clientId)} – ${v.desc}`), [
    { label: 'Factuur maken', cls: 'btn primary', run: () => { startDraft(v.clientId, [v.id]); } },
    { label: 'Later factureren', run: () => { go('planning'); } },
  ]);
}

/** A werkbon closes once everything on it is on an invoice, charged or for nothing. */
function closeDialog(v) {
  const amount = L.euro(L.partsAmount(L.openParts(state, v)));
  dialog('Werkbon afsluiten', h('p', null, `Nog ${amount} excl. btw staat niet op een factuur. De werkbon sluit zodra alles op een factuur staat.`), [
    { label: 'Factuur maken', cls: 'btn primary', run: () => { startDraft(v.clientId, [v.id]); } },
    { label: 'Gratis op de factuur zetten', run: () => { startDraft(v.clientId, [v.id], null, L.makeFreeDraft(state, v.id, today)); } },
    { label: 'Annuleren' },
  ]);
}

function viewWorkOrder(id) {
  const v = visitById(id);
  if (!v || v.status === 'deleted') return notFound('planning');
  const client = clientById(v.clientId);
  const locked = v.status === 'done';
  const touch = () => { v.touched = true; persist(); };
  const change = (fn) => { fn(); touch(); render(); };
  const running = state.timer?.visitId === v.id;

  const time = card(
    h('div', { class: 'between' }, h('h2', null, 'Gewerkte tijd'), h('span', { class: 'muted' }, `${L.decStr(v.hours)} u gepland`)),
    locked ? null : btn(running ? elapsedText() : 'Start de klok', () => {
      if (running) stopTimer();
      else {
        stopTimer();
        state.timer = { visitId: v.id, start: Date.now() };
        v.workDate = today;
        v.touched = true;
      }
      persist();
      render();
    }, running ? 'btn timer running' : 'btn timer primary', running ? { id: 'timer' } : {}),
    h('div', { class: 'between' },
      locked ? null : btn('−', () => change(() => { v.minutes = Math.max(0, v.minutes - 15); }), 'btn step', { 'aria-label': 'Kwartier minder' }),
      h('span', { class: 'big' }, `${L.decStr(v.minutes / 60)} u`),
      locked ? null : btn('+', () => change(() => { v.minutes += 15; }), 'btn step', { 'aria-label': 'Kwartier meer' })));

  const newCheck = input('', { 'aria-label': 'Nieuw punt', placeholder: 'Nieuw punt' });
  const addCheck = () => {
    if (newCheck.value.trim()) change(() => v.checklist.push({ text: newCheck.value.trim(), done: false }));
  };
  newCheck.addEventListener('keydown', (e) => { if (e.key === 'Enter') addCheck(); });
  const checks = card(
    h('h2', null, 'Gedaan'),
    v.checklist.map((c, i) => h('div', { class: 'item' },
      btn(`${c.done ? '✓' : '○'} ${c.text}`, () => change(() => { c.done = !c.done; }), `chip grow${c.done ? ' on' : ''}`, { 'aria-pressed': String(c.done), disabled: locked }),
      locked ? null : btn('×', () => change(() => v.checklist.splice(i, 1)), 'btn step', { 'aria-label': `${c.text} verwijderen` }))),
    locked ? null : h('div', { class: 'item' }, newCheck, btn('Toevoegen', addCheck)));

  const addMaterial = (m) => change(() => {
    const same = v.materials.find((x) => x.name === m.name && x.unit === m.unit && x.priceCents === m.priceCents);
    if (same) same.qty += m.qty;
    else v.materials.push(m);
  });
  const catalogue = L.pricedMaterials(state);
  const priceFor = (m) => L.materialPrice(state, v.clientId, m);
  const picker = select(catalogue.map((m) => [m.id, `${m.name} · ${L.euro(priceFor(m))} per ${m.unit}`]), catalogue[0]?.id, { 'aria-label': 'Materiaal uit de lijst' });
  const freeLine = () => {
    const name = input('');
    const unit = input('stuk');
    const qty = decimalInput('1');
    const price = decimalInput('');
    dialog('Vrije lijn', h('div', { class: 'stack' }, field('Omschrijving', name), field('Aantal', qty), field('Eenheid', unit), field('Prijs per eenheid, excl. btw (€)', price)), [
      {
        label: 'Toevoegen', cls: 'btn primary', run() {
          const n = L.parseDecimal(qty.value);
          const cents = L.parseCents(price.value);
          if (!name.value.trim()) throw new Error('Vul een omschrijving in.');
          if (!(n > 0)) throw new Error('Vul een aantal in.');
          if (Number.isNaN(cents)) throw new Error('Vul een geldige prijs in.');
          addMaterial({ name: name.value.trim(), unit: unit.value.trim(), qty: n, priceCents: cents });
        },
      },
      { label: 'Annuleren' },
    ]);
  };
  const materials = card(
    h('h2', null, 'Materiaal'),
    v.materials.map((m, i) => {
      const qty = decimalInput(L.decStr(m.qty), { class: 'qty', 'aria-label': `Aantal ${m.name}`, disabled: locked });
      qty.addEventListener('change', () => {
        const n = L.parseDecimal(qty.value);
        change(() => { if (n > 0) m.qty = n; });
      });
      return h('div', { class: 'material' },
        h('span', null, `${m.name} · ${L.euro(m.priceCents)}/${m.unit}`),
        h('div', { class: 'item end' },
        locked ? null : btn('−', () => change(() => { if (m.qty > 1) m.qty -= 1; else v.materials.splice(i, 1); }), 'btn step', { 'aria-label': `${m.name} minder` }),
        qty,
        locked ? null : btn('+', () => change(() => { m.qty += 1; }), 'btn step', { 'aria-label': `${m.name} meer` })));
    }),
    locked && !v.materials.length ? muted('Geen materiaal.') : null,
    locked ? null : [
      catalogue.length
        ? h('div', { class: 'item' }, picker, btn('Toevoegen', () => {
          const m = catalogue.find((x) => x.id === picker.value);
          if (m) addMaterial({ name: m.name, unit: m.unit, priceCents: priceFor(m), qty: 1 });
        }))
        : muted('Vul bij Materiaal een prijs in, dan kan je het hier kiezen.'),
      btn('+ Vrije lijn', freeLine),
    ]);

  const photoBlock = (kind, label) => h('div', { class: 'photos' },
    h('h3', null, label),
    v.photos[kind].map((pid, i) => h('figure', null,
      storedImage(pid, `${label} ${i + 1}`),
      locked ? null : btn('Verwijder', () => confirmDialog('Foto verwijderen?', 'De foto is daarna weg.', 'Verwijderen', async () => {
        v.photos[kind] = v.photos[kind].filter((x) => x !== pid);
        if (await persist()) await db.deletePhotos([pid]);
        render();
      }, true), 'btn link'))),
    locked ? null : fileButton(`+ Foto ${label.toLowerCase()}`, { accept: 'image/*', capture: 'environment' }, async (file) => {
      const data = await downscale(file, 1280, 'image/jpeg');
      const pid = L.newId('p');
      await db.putPhoto(pid, data);
      // The state may have been reloaded while the photo was processed.
      const current = visitById(v.id);
      if (!current) return;
      current.photos[kind].push(pid);
      current.touched = true;
      persist();
      render();
    }));

  const remarks = textarea(v.remarks, { disabled: locked, oninput: (e) => { v.remarks = e.target.value; touch(); } });
  const workDate = input(v.workDate || today, { type: 'date', onchange: (e) => { v.workDate = e.target.value; touch(); } });

  const sum = L.totals(L.visitParts(state, v), state.settings.vatMode);
  const invoices = L.visitInvoices(state, v);
  const open = locked ? L.openParts(state, v) : [];
  const summary = card(
    muted(v.billing === 'hourly' ? `Uurtarief ${L.euro(L.visitPrice(state, v))}` : `Vaste prijs ${L.euro(L.visitPrice(state, v))} per beurt`),
    h('div', { class: 'between' }, h('span', null, 'Excl. btw'), h('span', null, L.euro(sum.subtotalCents))),
    h('div', { class: 'between' }, h('span', null, `Btw ${sum.rate}%`), h('span', null, L.euro(sum.vatCents))),
    h('div', { class: 'between total' }, h('span', null, 'Totaal'), h('span', null, L.euro(sum.totalCents))));
  const rest = invoices.length && open.length ? card(
    h('h2', null, 'Nog te factureren'),
    open.map((p) => h('div', { class: 'between' }, h('span', null, `${L.decStr(p.qty)} ${p.unit} · ${p.desc}`), h('span', null, L.euro(L.lineAmount(p.qty, p.priceCents))))),
    h('div', { class: 'between total' }, h('span', null, 'Excl. btw'), h('span', null, L.euro(L.partsAmount(open))))) : null;
  const invoiceLinks = invoices.map((i) => h('a', { class: 'btn', href: `#factuur/${i.id}` }, `Factuur ${i.number} bekijken`));
  // A released proef invoice can still be looked up.
  const released = !invoices.length && state.invoices.find((i) => i.id === v.invoiceId);
  return {
    title: clientName(v.clientId),
    kicker: `Werkbon · ${v.desc} · ${L.fmtDayYear(v.date)}`,
    nodes: [
      backLink(bonFrom, bonFrom === 'planning' ? 'Planning' : 'Werkbonnen'),
      muted('Werkbon: wat je echt gedaan hebt. Een prijs vooraf voorstellen doe je met een offerte.'),
      v.invoiceId ? null : L.billableQuotes(state, v.clientId).map((q) => h('div', { class: 'note' },
        h('span', null, `Goedgekeurde offerte ${q.number}${q.title ? ` (${q.title})` : ''}. Hoort dit werk daarbij, vink deze werkbon dan aan wanneer je de offerte factureert.`),
        btn('Offerte bekijken', () => go(`offerte/${q.id}`)))),
      columns([
      client?.notes ? h('div', { class: 'note pre' }, client.notes) : null,
      client ? h('div', { class: 'row' },
        h('a', { class: 'btn', href: `#klant/${client.id}` }, 'Klantfiche'),
        client.phone ? h('a', { class: 'btn', href: telHref(client.phone) }, 'Bellen') : null) : null,
      locked ? null : btn('Klus bewerken', () => jobDialog({ visit: v })),
      time, checks, materials,
      ], [
      card(h('h2', null, "Foto's"), photoBlock('before', 'Voor'), photoBlock('after', 'Na')),
      card(field('Opmerkingen', remarks), locked ? null : field('Uitgevoerd op', workDate, `Gepland op ${L.fmtDayYear(v.date)}.`)),
      summary,
      rest,
      !locked ? [
        btn('Werk is klaar', () => finishVisit(v, workDate.value), 'btn primary big-action'),
        btn('Deze beurt verwijderen', () => removeVisit(v, () => go(bonFrom)), 'btn danger'),
      ] : [
        open.length ? btn(invoices.length ? 'Factuur maken voor de rest' : 'Factuur maken', () => startDraft(v.clientId, [v.id]), 'btn primary big-action') : null,
        open.length ? btn('Afsluiten', () => closeDialog(v)) : h('div', { class: 'note' }, 'Afgesloten: alles staat op een factuur.'),
        // Once something is invoiced the werkbon stays as it is.
        invoices.length ? invoiceLinks : [
          btn('Werkbon heropenen', () => update(() => { v.status = 'open'; v.invoiceId = null; })),
          btn('Werkbon verwijderen', () => removeVisit(v, () => go(bonFrom)), 'btn danger'),
        ],
        released ? h('a', { class: 'btn', href: `#factuur/${released.id}` }, 'Bekijk de factuur') : null,
      ],
      ]),
    ],
  };
}

/* ---------- Facturen ---------- */

const INVOICE_BADGES = { paid: ['Betaald', 'ok'], overdue: ['Vervallen', 'warn'], open: ['Open'] };
const invoiceStatus = (inv) => badge(...INVOICE_BADGES[L.invoiceStatusKey(inv, today)]);

function invoiceTable() {
  const list = h('div', { class: 'stack' });
  const fill = () => {
    const found = L.filterInvoices(state.invoices, { status: invoiceStatusFilter, query: invoiceQuery }, today);
    list.replaceChildren(found.length
      ? table(['Nummer', 'Datum', 'Klant', 'Totaal', 'Status'], found.map((i) => ({
        href: `factuur/${i.id}`,
        cells: [i.number, L.fmtDate(i.date), i.client.name, L.euro(i.totalCents), [invoiceStatus(i), i.proef ? badge('Proef') : null]],
      })))
      : muted(state.invoices.length ? 'Geen facturen gevonden.' : 'Nog geen facturen.'));
  };
  fill();
  const status = select([['all', 'Alle'], ['open', 'Onbetaald'], ['overdue', 'Vervallen'], ['paid', 'Betaald']], invoiceStatusFilter,
    { onchange: (e) => { invoiceStatusFilter = e.target.value; fill(); } });
  const search = input(invoiceQuery, { type: 'search', placeholder: 'Nummer, klant, datum', oninput: (e) => { invoiceQuery = e.target.value; fill(); } });
  return [h('div', { class: 'filters' }, field('Zoeken', search), field('Status', status)), list];
}

function manualInvoice() {
  const clients = activeClients();
  if (!clients.length) { toast('Voeg eerst een klant toe.'); go('klanten'); return; }
  const client = select(clients.map((c) => [c.id, c.name]), clients[0].id);
  dialog('Losse factuur', field('Klant', client), [
    { label: 'Verder', cls: 'btn primary', run: () => { startDraft(client.value, []); } },
    { label: 'Annuleren' },
  ]);
}

const BILLED_SHOWN = 10;

const partlyBilled = (v) => L.visitInvoices(state, v).length > 0;

function toInvoiceCards(billable) {
  const groups = new Map();
  for (const v of billable) groups.set(v.clientId, [...(groups.get(v.clientId) || []), v]);
  return h('div', { class: 'cards' }, [...groups].map(([clientId, visits]) => card(
    h('strong', null, clientName(clientId)),
    visits.map((v) => {
      const box = h('input', {
        type: 'checkbox', checked: billSelection.has(v.id),
        onchange: () => { if (box.checked) billSelection.add(v.id); else billSelection.delete(v.id); },
      });
      return h('div', { class: 'item' },
        h('label', { class: 'check grow' }, box, h('span', null, `${L.fmtDay(v.date)} · ${v.desc}`,
          h('span', { class: 'muted block' }, `${partlyBilled(v) ? 'Rest: ' : ''}${L.euro(L.partsAmount(L.openParts(state, v)))} excl. btw`))),
        h('a', { class: 'btn link', href: `#bon/${v.id}`, 'aria-label': `Werkbon van ${L.fmtDay(v.date)} bekijken` }, 'Bekijk'));
    }),
    btn('Factuur maken', () => {
      const ids = visits.filter((v) => billSelection.has(v.id)).map((v) => v.id);
      startDraft(clientId, ids.length ? ids : visits.map((v) => v.id));
    }, 'btn primary'),
    visits.length > 1 ? muted('Niets aangevinkt = alle werkbonnen van deze klant.') : null)));
}

const draftNote = () => (state.draft ? h('a', { class: 'note', href: '#concept' }, `Concept voor ${clientName(state.draft.clientId)}: verder afwerken →`) : null);

function viewWorkOrders() {
  const todo = liveVisits().filter((v) => v.status === 'open' && (v.date <= today || state.timer?.visitId === v.id))
    .sort((a, b) => a.date.localeCompare(b.date) || byName(a, b));
  const billable = L.billableVisits(state);
  const billed = liveVisits().filter((v) => v.status === 'done' && !L.isBillable(state, v))
    .sort((a, b) => b.date.localeCompare(a.date));
  return {
    title: 'Werkbonnen',
    kicker: 'Wat je echt gedaan hebt',
    nodes: [
      draftNote(),
      btn('+ Uren noteren', () => hoursDialog(), 'btn primary'),
      h('h2', null, `Nog af te werken (${todo.length})`),
      todo.length ? h('div', { class: 'cards' }, todo.map(visitCard)) : muted('Niets open tot en met vandaag. Latere klussen staan bij Planning.'),
      h('h2', null, `Nog te factureren (${billable.length})`),
      billable.length ? toInvoiceCards(billable) : muted('Geen werkbonnen die nog gefactureerd moeten worden.'),
      billed.length ? [
        h('h2', null, `Afgesloten (${billed.length})`),
        h('div', { class: 'cards' }, (showAllBilled ? billed : billed.slice(0, BILLED_SHOWN)).map((v) => h('a', { class: 'card', href: `#bon/${v.id}` },
          h('strong', null, clientName(v.clientId)),
          h('span', { class: 'muted' }, `${L.fmtDayYear(v.date)} · ${v.desc}`)))),
        billed.length > BILLED_SHOWN
          ? btn(showAllBilled ? 'Toon minder' : 'Toon alle', () => { showAllBilled = !showAllBilled; render(); }, 'btn link')
          : null,
      ] : null,
    ],
  };
}

function viewInvoices() {
  const billable = L.billableVisits(state);
  const invoices = [...state.invoices].reverse();
  const open = invoices.filter((i) => !i.paid && !i.proef).reduce((t, i) => t + i.totalCents, 0);
  return {
    title: 'Facturen',
    kicker: state.settings.proef ? 'Proefmodus: nog geen geldige facturen' : `Openstaand ${L.euro(open)}`,
    nodes: [
      draftNote(),
      L.billableQuotes(state).length ? [h('h2', null, 'Goedgekeurde offertes'), L.billableQuotes(state).map(quoteCard)] : null,
      billable.length
        ? h('a', { class: 'btn', href: '#werkbonnen' }, `${billable.length === 1 ? '1 werkbon' : `${billable.length} werkbonnen`} nog te factureren →`)
        : null,
      btn('+ Losse factuur', manualInvoice),
      h('h2', null, 'Facturen'),
      wide.matches ? invoiceTable() : invoices.length ? invoices.map((i) => h('a', { class: 'card', href: `#factuur/${i.id}` },
        h('span', { class: 'between' }, h('strong', null, i.number), invoiceStatus(i)),
        h('span', null, i.client.name),
        h('span', { class: 'muted' }, `${L.fmtDate(i.date)} · ${L.euro(i.totalCents)}${i.proef ? ' · proef' : ''}`))) : muted('Nog geen facturen.'),
    ],
  };
}

function peppolWarning(vat) {
  return vat?.trim() ? h('div', { class: 'note warn no-print' },
    'Deze klant heeft een btw-nummer. Sinds 2026 moeten facturen tussen btw-plichtige ondernemingen via Peppol verstuurd worden. Dat kan deze app niet: verstuur deze factuur via Odoo of andere Peppol-software.') : null;
}

/** Line cards with live amounts and totals. `list()` is looked up again on every keystroke. */
function lineEditor(list, vatMode, onInput) {
  const sums = h('div', { class: 'stack' });
  const amounts = [];
  const recalc = () => {
    const valid = [];
    list().forEach((l, i) => {
      const qty = L.parseDecimal(l.qty);
      const priceCents = L.parseCents(l.price);
      const ok = !Number.isNaN(qty) && !Number.isNaN(priceCents);
      if (ok) valid.push({ qty, priceCents });
      if (amounts[i]) amounts[i].textContent = ok ? L.euro(L.lineAmount(qty, priceCents)) : '–';
    });
    const t = L.totals(valid, vatMode);
    sums.replaceChildren(
      h('div', { class: 'between' }, h('span', null, 'Subtotaal'), h('span', null, L.euro(t.subtotalCents))),
      h('div', { class: 'between' }, h('span', null, `Btw ${t.rate}%`), h('span', null, L.euro(t.vatCents))),
      h('div', { class: 'between total' }, h('span', null, 'Totaal'), h('span', null, L.euro(t.totalCents))));
  };
  const bind = (i, key) => ({ oninput: (e) => { const l = list()[i]; if (l) l[key] = e.target.value; persist(); recalc(); onInput?.(); } });
  const cards = list().map((l, i) => {
    amounts[i] = h('strong', null);
    return card(
      field('Omschrijving', input(l.desc, bind(i, 'desc'))),
      h('div', { class: 'three' },
        field('Aantal', decimalInput(l.qty, bind(i, 'qty'))),
        field('Eenheid', input(l.unit, bind(i, 'unit'))),
        field('Prijs excl. (€)', decimalInput(l.price, bind(i, 'price')))),
      h('div', { class: 'between' }, amounts[i], btn(onInput && l.visitId ? 'Later factureren' : 'Lijn verwijderen', () => update(() => list().splice(i, 1)), 'btn link')));
  });
  recalc();
  return { cards, sums };
}

/** Adds hours, a material from the list or an empty line to a draft or an offerte. */
function lineButtons(list, clientId) {
  const add = (line) => update(() => {
    // An untouched empty line makes way.
    const lines = list();
    if (lines.length === 1 && !lines[0].desc.trim() && !String(lines[0].price).trim()) lines.pop();
    lines.push({ id: L.newId('l'), ...line });
  });
  const material = () => {
    const catalogue = L.pricedMaterials(state);
    if (!catalogue.length) {
      toast('Vul eerst bij Materiaal een prijs in.');
      return;
    }
    const picker = select(catalogue.map((m) => [m.id, `${m.name} · ${L.euro(L.materialPrice(state, clientId, m))} per ${m.unit}`]), catalogue[0].id);
    const qty = decimalInput('1');
    dialog('Materiaal toevoegen', h('div', { class: 'stack' }, field('Materiaal', picker), field('Aantal', qty)), [
      {
        label: 'Toevoegen', cls: 'btn primary', run() {
          const m = catalogue.find((x) => x.id === picker.value);
          const n = L.parseDecimal(qty.value);
          if (!(n > 0)) throw new Error('Vul een aantal in.');
          add({ desc: m.name, qty: L.decStr(n), unit: m.unit, price: L.centsStr(L.materialPrice(state, clientId, m)) });
        },
      },
      { label: 'Annuleren' },
    ]);
  };
  return h('div', { class: 'row add-lines' },
    btn('+ Materiaal', material),
    btn('+ Werkuren', () => add({ desc: 'Werkuren', qty: '1', unit: 'uur', price: L.centsStr(L.clientRate(state, clientId)) })),
    btn('+ Vrije lijn', () => add({ desc: '', qty: '1', unit: 'stuk', price: '' })));
}

function viewDraft() {
  const draft = state.draft;
  if (!draft) return notFound('facturen');
  const client = clientById(draft.clientId);
  // What the chosen lines leave open, kept up to date while quantities are typed.
  const restBox = h('div', { class: 'stack' });
  const showRest = () => {
    const rest = L.draftRest(state, draft);
    restBox.replaceChildren(...(rest.length ? [card(
      h('h2', null, 'Blijft nog te factureren'),
      rest.map((r) => h('div', { class: 'item' },
        h('span', { class: 'grow' }, `${L.decStr(r.qty)} ${r.unit} · ${r.desc}`, r.part === 'work' ? null : h('span', { class: 'muted' }, L.fmtDay(r.date))),
        btn('Toch nu', () => update(() => L.addRest(state, draft, r)), 'btn link', { 'aria-label': `${r.desc} op deze factuur zetten` }))),
      h('div', { class: 'between total' }, h('span', null, 'Excl. btw'), h('span', null, L.euro(L.partsAmount(rest)))))] : []));
  };
  const fromVisits = draft.parts && !draft.quoteId && draft.visitIds.length > 0;
  const { cards: lines, sums } = lineEditor(() => draft.lines, draft.vatMode, fromVisits ? showRest : null);
  showRest();
  const bind = (obj, key) => ({ oninput: (e) => { obj[key] = e.target.value; persist(); } });
  const quote = state.quotes.find((q) => q.id === draft.quoteId);
  const other = quote ? [] : L.billableQuotes(state, draft.clientId);
  const due = input(draft.dueDate, { type: 'date', onchange: (e) => { draft.dueDate = e.target.value; draft.dueEdited = true; persist(); } });
  const date = input(draft.date, {
    type: 'date',
    onchange: (e) => {
      draft.date = e.target.value;
      if (!draft.dueEdited && L.isDate(draft.date)) { draft.dueDate = L.addDays(draft.date, state.settings.paymentDays); due.value = draft.dueDate; }
      persist();
    },
  });
  const finalise = () => {
    let number = state.sync ? '' : state.settings.proef ? L.proefNumber(state.settings.proefNext) : '';
    if (!state.sync && !number && L.isDate(draft.date)) {
      const year = Number(draft.date.slice(0, 4));
      number = L.invoiceNumber(year, L.nextSeq(state, year));
    }
    confirmDialog('Factuur definitief maken?', `${number ? `De factuur krijgt nummer ${number}. ` : ''}Daarna kan je ze niet meer wijzigen of verwijderen.`, 'Definitief maken', async () => {
      if (state.draft !== draft) throw new Error('Het concept is ondertussen gewijzigd.');
      if (state.sync) { await finaliseOnServer(draft); return; }
      const invoice = L.finaliseInvoice(state, draft);
      state.draft = null;
      if (await persist()) {
        history.replaceState(null, '', '#facturen');
        go(`factuur/${invoice.id}`);
      }
    });
  };
  return {
    title: 'Conceptfactuur',
    kicker: clientName(draft.clientId),
    nodes: [
      backLink('facturen', 'Facturen'),
      state.settings.proef ? h('div', { class: 'note' }, 'Proefmodus: deze factuur krijgt het stempel PROEF en is niet geldig.') : null,
      peppolWarning(client?.vat),
      quote ? h('div', { class: 'note' }, `Volgens offerte ${quote.number}. De lijnen en prijzen komen uit de offerte; voeg alleen extra werk toe.${draft.visitIds.length ? ` ${draft.visitIds.length === 1 ? '1 werkbon valt' : `${draft.visitIds.length} werkbonnen vallen`} hieronder en ${draft.visitIds.length === 1 ? 'wordt' : 'worden'} niet apart aangerekend.` : ''}`) : null,
      other.map((q) => h('div', { class: 'note warn' },
        h('span', null, `Deze klant heeft een goedgekeurde offerte (${q.number}${q.title ? `, ${q.title}` : ''}). Zit dit werk daarin, factureer dan de offerte en niet de werkbonnen, anders betaalt de klant dubbel.`),
        btn('Offerte bekijken', () => go(`offerte/${q.id}`)))),
      fromVisits ? muted('Niet alles nu aanrekenen? Verlaag het aantal of tik op "Later factureren": de rest blijft bij nog te factureren. Iets gratis geven? Laat de lijn staan en zet de prijs op 0.') : null,
      columns([
      card(
        field('Factuurdatum', date),
        field('Vervaldag', due),
        draft.visitIds.length ? null : field('Datum van het werk (optioneel)', input(draft.workDate, { type: 'date', ...bind(draft, 'workDate') })),
        field('Btw', select(L.VAT_MODES, draft.vatMode, { onchange: (e) => update(() => { draft.vatMode = e.target.value; }) }))),
      lines,
      lineButtons(() => draft.lines, draft.clientId),
      ], [
      card(sums),
      restBox,
      btn('Factuur definitief maken', finalise, 'btn primary big-action'),
      btn('Concept verwijderen', () => confirmDialog('Concept verwijderen?', 'De werkbonnen blijven te factureren.', 'Verwijderen', () => {
        state.draft = null;
        persist();
        go('facturen');
      }, true), 'btn danger'),
      ]),
    ],
  };
}

/** The printable page of an invoice or offerte. */
function paper(doc, logoId) {
  const lines = (items) => items.map((x) => h('div', null, x));
  const row = (label, value, cls = '') => h('div', { class: `between ${cls}` }, h('span', null, label), h('span', null, value));
  return h('article', { class: 'a4' },
    doc.watermark ? h('div', { class: 'watermark' }, doc.watermark) : null,
    h('header', { class: 'inv-head' },
      h('div', null, logoId ? storedImage(logoId, `Logo ${doc.company.name}`) : null),
      h('div', { class: 'supplier' }, h('strong', null, doc.company.name), lines(doc.company.lines))),
    h('div', { class: 'inv-meta' },
      h('div', null, h('h2', null, doc.heading), doc.meta.map(([label, value]) => row(label, value))),
      h('div', { class: 'customer' }, h('strong', null, doc.customer.name), lines(doc.customer.lines))),
    doc.subject ? h('h2', null, doc.subject) : null,
    h('table', null,
      h('thead', null, h('tr', null, doc.head.map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', null, doc.rows.map((cells) => h('tr', null, cells.map((c) => h('td', null, c)))))),
    h('div', { class: 'inv-totals' },
      doc.totals.map(([label, value], i) => row(label, value, i === doc.totals.length - 1 ? 'total' : ''))),
    doc.vatText ? h('p', null, doc.vatText) : null,
    doc.payment ? h('p', null, doc.payment.before, h('strong', null, doc.payment.ogm), '.')
      : [doc.closing.map((x) => h('p', null, x)), h('div', { class: 'sign' })],
    doc.footer ? h('p', { class: 'pre footer' }, doc.footer) : null);
}

/** The stored logo as JPEG bytes on white, the only image form the PDF writer takes. */
async function logoJpeg(id) {
  const data = await db.getPhoto(id);
  if (!data) return null;
  const img = new Image();
  img.src = data;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0);
  const base64 = canvas.toDataURL('image/jpeg', 0.92).split(',')[1];
  return { bytes: Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), width: canvas.width, height: canvas.height };
}

async function pdfFile(doc, logoId) {
  // A broken logo must not keep the document from being sent.
  const logo = logoId ? await logoJpeg(logoId).catch(() => null) : null;
  return new File([invoicePdf(doc, logo)], `${doc.title.replace(' ', '-')}.pdf`, { type: 'application/pdf' });
}

function downloadFile(file) {
  const url = URL.createObjectURL(file);
  const a = h('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

/**
 * Share and save buttons for one invoice or offerte. The file is made beforehand, because a phone only lets
 * the app share right after a tap.
 */
function pdfActions(doc, logoId) {
  let file = null;
  const share = btn('Delen via WhatsApp of mail', () => {
    navigator.share({ files: [file] }).catch((err) => {
      if (err.name !== 'AbortError') toast('Delen lukt niet. Kies "Pdf bewaren" en voeg het bestand zelf toe.');
    });
  }, 'btn primary', { disabled: true });
  const save = btn('Pdf bewaren', () => downloadFile(file), 'btn', { disabled: true });
  const hint = h('p', { class: 'muted', hidden: true });
  pdfFile(doc, logoId).then((made) => {
    file = made;
    save.disabled = false;
    if (navigator.canShare?.({ files: [file] })) share.disabled = false;
    else {
      share.hidden = true;
      save.className = 'btn primary';
      hint.textContent = 'Dit toestel kan niet rechtstreeks delen. Bewaar de pdf en voeg ze toe in WhatsApp of je mail.';
      hint.hidden = false;
    }
  }).catch(() => {
    share.hidden = true;
    save.hidden = true;
    hint.textContent = 'De pdf maken lukt niet. Gebruik "Afdrukken" en kies "Bewaar als PDF".';
    hint.hidden = false;
  });
  return [share, h('div', { class: 'row' }, save, btn('Afdrukken', () => window.print())), hint];
}

function viewInvoice(id) {
  const inv = state.invoices.find((i) => i.id === id);
  if (!inv) return notFound('facturen');
  return {
    title: inv.number,
    kicker: inv.client.name,
    docTitle: `${inv.number} ${inv.client.name}`,
    nodes: [
      backLink('facturen', 'Facturen'),
      peppolWarning(inv.client.vat),
      h('div', { class: 'stack no-print' },
        pdfActions(L.invoiceText(inv), inv.company.logoId),
        btn(inv.paid ? 'Toch niet betaald' : 'Markeer als betaald', () => update(() => { inv.paid = inv.paid ? null : today; })),
        inv.paid ? muted(`Betaald gemarkeerd op ${L.fmtDate(inv.paid)}.`) : null),
      paper(L.invoiceText(inv), inv.company.logoId),
    ],
  };
}

/* ---------- Offertes ---------- */

const QUOTE_BADGES = { open: ['Wacht op akkoord'], expired: ['Verlopen', 'warn'], accepted: ['Goedgekeurd', 'ok'], invoiced: ['Gefactureerd', 'ok'], declined: ['Niet doorgegaan'] };
const quoteStatus = (q) => badge(...QUOTE_BADGES[L.quoteStatusKey(state, q, today)]);

function quoteTotal(q) {
  try {
    return L.euro(L.totals(L.parseLines(q.lines), q.vatMode).totalCents);
  } catch {
    return 'nog niet volledig';
  }
}

function quoteCard(q) {
  return h('a', { class: 'card', href: `#offerte/${q.id}` },
    h('span', { class: 'between' }, h('strong', null, q.title || q.number), quoteStatus(q)),
    h('span', null, clientName(q.clientId)),
    h('span', { class: 'muted' }, `${q.number} · ${L.fmtDate(q.date)} · ${quoteTotal(q)}`));
}

function quoteDialog(clientId) {
  const clients = activeClients();
  if (!clients.length) { toast('Voeg eerst een klant toe.'); go('klanten'); return; }
  const client = select([['', 'Kies een klant'], ...clients.map((c) => [c.id, c.name])], clientId || (clients.length === 1 ? clients[0].id : ''));
  const title = input('', { placeholder: 'bv. Aanleg terras' });
  dialog('Nieuwe offerte', h('div', { class: 'stack' },
    muted('Een prijsvoorstel vóór je aan het werk begint.'), field('Klant', client), field('Waarvoor?', title)), [
    {
      label: 'Verder', cls: 'btn primary', run() {
        if (!clientById(client.value)) throw new Error('Kies een klant.');
        const quote = L.newQuote(state, { clientId: client.value, title: title.value.trim(), today });
        state.quotes.push(quote);
        persist();
        go(`offertebewerk/${quote.id}`);
      },
    },
    { label: 'Annuleren' },
  ]);
}

function viewQuotes() {
  const all = [...state.quotes].reverse();
  const group = (title, keys) => {
    const found = all.filter((q) => keys.includes(L.quoteStatusKey(state, q, today)));
    return found.length ? [h('h2', null, title), h('div', { class: 'cards' }, found.map(quoteCard))] : null;
  };
  return {
    title: 'Offertes',
    kicker: 'Prijsvoorstel vóór het werk',
    nodes: [
      h('div', { class: 'note explain' },
        h('p', null, h('strong', null, 'Offerte'), ': vóór het werk. Wat je denkt te doen en wat het zal kosten. De klant zegt ja of nee.'),
        h('p', null, h('strong', null, 'Werkbon'), ': tijdens of na het werk. Wat je echt deed: uren, materiaal, foto\'s. Die vind je bij Werkbonnen.'),
        h('p', { class: 'muted' }, 'Offerte → klant akkoord → werk uitvoeren → factuur')),
      btn('+ Nieuwe offerte', () => quoteDialog(), 'btn primary'),
      group('Wacht op akkoord', ['open', 'expired']),
      group('Goedgekeurd, nog te factureren', ['accepted']),
      group('Afgehandeld', ['invoiced', 'declined']),
      all.length ? null : muted('Nog geen offertes.'),
    ],
  };
}

function viewQuoteEdit(id) {
  const quote = state.quotes.find((q) => q.id === id);
  if (!quote || quote.status !== 'open') return notFound('offertes');
  const current = () => state.quotes.find((q) => q.id === id);
  const { cards, sums } = lineEditor(() => current().lines, quote.vatMode);
  const set = (key) => ({ oninput: (e) => { current()[key] = e.target.value; persist(); } });
  return {
    title: 'Offerte opstellen',
    kicker: `${quote.number} · ${clientName(quote.clientId)}`,
    nodes: [
      backLink('offertes', 'Offertes'),
      columns([
        card(
          field('Waarvoor?', input(quote.title, set('title'))),
          h('div', { class: 'two even' },
            field('Datum', input(quote.date, { type: 'date', ...set('date') })),
            field('Geldig tot', input(quote.validUntil, { type: 'date', ...set('validUntil') }))),
          field('Btw', select(L.VAT_MODES, quote.vatMode, { onchange: (e) => update(() => { current().vatMode = e.target.value; }) }))),
        cards.length ? cards : muted('Nog geen lijnen. Voeg hieronder materiaal, uren of een vrije lijn toe.'),
        lineButtons(() => current().lines, quote.clientId),
      ], [
        card(sums),
        btn('Klaar, bekijk de offerte', () => go(`offerte/${id}`), 'btn primary big-action'),
      ]),
    ],
  };
}

/** Invoices an approved offerte. Werkbonnen done for it are attached, so they are not billed twice. */
function invoiceQuote(quote) {
  const visits = L.billableVisits(state).filter((v) => v.clientId === quote.clientId);
  if (!visits.length) { startDraft(quote.clientId, [], quote.id); return; }
  const boxes = visits.map((v) => [v, h('input', { type: 'checkbox' })]);
  dialog('Factuur maken van offerte', h('div', { class: 'stack' },
    h('p', null, 'Van deze klant zijn er werkbonnen die nog niet gefactureerd zijn. Vink aan welke bij deze offerte horen.'),
    boxes.map(([v, box]) => h('label', { class: 'check' }, box, h('span', null, `${L.fmtDay(v.date)} · ${v.desc}`))),
    muted('Aangevinkt: zit in de offerteprijs. Niet aangevinkt: ander werk, dat factureer je apart.')), [
    { label: 'Verder', cls: 'btn primary', run: () => { startDraft(quote.clientId, boxes.filter(([, box]) => box.checked).map(([v]) => v.id), quote.id); } },
    { label: 'Annuleren' },
  ]);
}

function viewQuote(id) {
  const quote = state.quotes.find((q) => q.id === id);
  if (!quote) return notFound('offertes');
  const key = L.quoteStatusKey(state, quote, today);
  let doc = null;
  let problem = '';
  try {
    doc = L.quoteText(state, quote);
    if (!state.settings.company.name.trim()) throw new Error('Vul eerst je bedrijfsgegevens in bij Instellingen.');
  } catch (err) {
    problem = err.message;
  }
  const set = (status) => update(() => Object.assign(quote, { status, decided: status === 'open' ? '' : today }));
  const remove = () => confirmDialog('Offerte verwijderen?', `${quote.number} voor ${clientName(quote.clientId)}.`, 'Verwijderen', () => {
    state.quotes = state.quotes.filter((q) => q.id !== quote.id);
    persist();
    go('offertes');
  }, true);
  const invoice = state.invoices.find((i) => i.id === quote.invoiceId);
  return {
    title: quote.title || quote.number,
    kicker: `Offerte voor ${clientName(quote.clientId)}`,
    docTitle: `${quote.number} ${clientName(quote.clientId)}`,
    nodes: [
      backLink('offertes', 'Offertes'),
      h('div', { class: 'stack no-print' },
        h('div', null, quoteStatus(quote)),
        problem ? h('div', { class: 'note warn' }, problem) : pdfActions(doc, state.settings.logoId),
        key === 'open' || key === 'expired' ? [
          h('h2', null, 'Wat zei de klant?'),
          h('div', { class: 'row' },
            btn('Akkoord', () => set('accepted'), 'btn primary', { disabled: !doc }),
            btn('Gaat niet door', () => set('declined'))),
          btn('Offerte aanpassen', () => go(`offertebewerk/${quote.id}`)),
          btn('Verwijderen', remove, 'btn danger'),
        ] : null,
        key === 'accepted' ? [
          muted(`Akkoord op ${L.fmtDate(quote.decided)}. Plan het werk bij Planning en noteer op de werkbon wat je doet. Is het klaar, maak dan de factuur.`),
          btn('Factuur maken', () => invoiceQuote(quote), 'btn primary big-action'),
          btn('Toch nog niet goedgekeurd', () => set('open'), 'btn link'),
        ] : null,
        key === 'declined' ? [btn('Toch nog open', () => set('open')), btn('Verwijderen', remove, 'btn danger')] : null,
        invoice ? btn(`Factuur ${invoice.number} bekijken`, () => go(`factuur/${invoice.id}`)) : null),
      doc ? paper(doc, state.settings.logoId) : null,
    ],
  };
}

/* ---------- back-up ---------- */

async function makeBackup() {
  if (saving) await saving;
  const photos = await db.allPhotos();
  const data = { app: 'tuinplanner', version: 1, exportedAt: today, state: { ...state, sync: undefined, settings: { ...state.settings, lastBackup: today } }, photos };
  const file = new File([JSON.stringify(data)], `tuinmanager-backup-${today}.json`, { type: 'application/json' });
  const saved = () => update(() => { state.settings.lastBackup = today; });
  const download = () => {
    downloadFile(file);
    saved();
  };
  const actions = [{ label: 'Download', cls: 'btn primary', run: download }];
  // Sharing needs a fresh tap, hence this second step.
  if (navigator.canShare?.({ files: [file] })) {
    actions.push({
      label: 'Delen / bewaren in Bestanden', async run() {
        try {
          await navigator.share({ files: [file] });
          saved();
        } catch (err) {
          if (err.name === 'AbortError') return false;
          throw new Error('Delen lukt niet, gebruik Download.');
        }
        return true;
      },
    });
  }
  actions.push({ label: 'Annuleren' });
  dialog('Back-up klaar', h('p', null, `${file.name} (${L.decStr(Math.round(file.size / 104857.6) / 10)} MB). Bewaar het buiten dit toestel, bv. in je cloudopslag.`), actions);
}

async function restoreBackup(file) {
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    throw new Error('Dit is geen geldige back-up (geen leesbaar JSON-bestand).');
  }
  const backup = L.readBackup(parsed);
  const n = backup.state;
  confirmDialog('Alles overschrijven?', `De back-up bevat ${n.clients.length} klanten en ${n.invoices.length} facturen. Alle gegevens op dit toestel worden vervangen (nu: ${state.clients.length} klanten, ${state.invoices.length} facturen).`, 'Terugzetten', async () => {
    await db.replaceAll(n, backup.photos);
    await reload();
    toast('Back-up teruggezet.');
  }, true);
}

/* ---------- Materiaal ---------- */

function viewMaterials() {
  const s = state.settings;
  const sorted = [...s.materials].sort((a, b) => a.name.localeCompare(b.name, 'nl'));
  const row = (m) => h('div', { class: 'item' },
    btn(m.priceCents == null ? `${m.name} · per ${m.unit}` : `${m.name} · ${L.euro(m.priceCents)} per ${m.unit}`,
      () => materialDialog(m), 'chip grow', { 'aria-label': `${m.name} bewerken` }),
    btn('×', () => confirmDialog('Materiaal verwijderen?', m.name, 'Verwijderen', () => update(() => { s.materials = s.materials.filter((x) => x.id !== m.id); }), true), 'btn step', { 'aria-label': `${m.name} verwijderen` }));
  const priced = sorted.filter((m) => m.priceCents != null);
  const unpriced = sorted.filter((m) => m.priceCents == null);
  return {
    title: 'Materiaal',
    kicker: 'Prijzen excl. btw',
    nodes: [
      btn('+ Materiaal', () => materialDialog(null), 'btn primary'),
      columns(
        card(h('h2', null, 'Met prijs'),
          priced.length ? priced.map(row) : muted('Nog niets. Tik op een materiaal en vul je prijs in.')),
        unpriced.length ? card(h('h2', null, 'Nog zonder prijs'),
          muted('Zodra je een prijs invult, kan je het kiezen bij uren noteren en op werkbonnen.'),
          unpriced.map(row)) : null),
    ],
  };
}

function materialDialog(material) {
  const name = input(material?.name);
  const unit = input(material?.unit || 'stuk');
  const price = decimalInput(material?.priceCents == null ? '' : L.centsStr(material.priceCents));
  dialog(material ? 'Materiaal bewerken' : 'Nieuw materiaal', h('div', { class: 'stack' },
    field('Naam', name), field('Eenheid', unit), field('Prijs per eenheid, excl. btw (€)', price)), [
    {
      label: 'Bewaren', cls: 'btn primary', run() {
        const priceCents = price.value.trim() ? L.parseCents(price.value) : null;
        if (!name.value.trim()) throw new Error('Vul een naam in.');
        if (Number.isNaN(priceCents)) throw new Error('Vul een geldige prijs in of laat leeg.');
        const data = { name: name.value.trim(), unit: unit.value.trim(), priceCents };
        update(() => {
          // Looked up again: synchronisation may have replaced the list meanwhile.
          const current = material && state.settings.materials.find((x) => x.id === material.id);
          if (current) Object.assign(current, data);
          else state.settings.materials.push({ id: L.newId('m'), ...data });
        });
      },
    },
    { label: 'Annuleren' },
  ]);
}

/* ---------- Instellingen ---------- */

const COMPANY_FIELDS = [
  ['name', 'Bedrijfsnaam'], ['street', 'Straat en nummer'], ['zip', 'Postcode'], ['city', 'Gemeente'], ['vat', 'Btw-nummer'],
  ['iban', 'IBAN'], ['bic', 'BIC'], ['phone', 'Telefoon', { type: 'tel' }], ['email', 'E-mail', { type: 'email' }],
];

async function setLogo(file) {
  if (!['image/png', 'image/jpeg', 'image/svg+xml'].includes(file.type)) throw new Error('Kies een PNG-, JPG- of SVG-bestand.');
  const data = await downscale(file, 600, 'image/png');
  const id = L.newId('logo');
  await db.putPhoto(id, data);
  await dropLogo(id);
}

/** Switches the logo; the old one stays stored while an invoice uses it. */
async function dropLogo(nextId) {
  const old = state.settings.logoId;
  state.settings.logoId = nextId;
  if (await persist() && old && !state.invoices.some((i) => i.company.logoId === old)) await db.deletePhotos([old]);
  render();
}

function viewSettings() {
  const s = state.settings;
  const company = Object.fromEntries(COMPANY_FIELDS.map(([key, , attrs]) => [key, input(s.company[key], attrs)]));
  const year = Number(today.slice(0, 4));
  const rate = decimalInput(L.centsStr(s.rateCents));
  const days = input(String(s.paymentDays), { inputmode: 'numeric' });
  const vat = select(L.VAT_MODES, s.vatMode);
  const footer = textarea(s.footer);
  const next = input(String(L.nextSeq(state, year)), { inputmode: 'numeric' });

  const saveCompany = () => {
    const data = Object.fromEntries(COMPANY_FIELDS.map(([key]) => [key, company[key].value.trim()]));
    // Unchanged example data keeps its flag, so it can never end up on a real invoice.
    const changed = ['name', 'vat', 'iban'].every((key) => data[key] !== s.company[key]);
    update(() => {
      s.company = { ...data, example: s.company.example && !changed };
      s.welcomed = true;
    });
    toast(s.company.example ? 'Bewaard. Vervang ook naam, btw-nummer en IBAN van het voorbeeld.' : 'Bedrijfsgegevens bewaard.');
  };
  const saveInvoicing = () => {
    const cents = L.parseCents(rate.value);
    const term = L.parseDecimal(days.value);
    const seq = L.parseDecimal(next.value);
    try {
      if (!(cents >= 0)) throw new Error('Vul een geldig uurtarief in.');
      if (!Number.isInteger(term) || term < 0 || term > 365) throw new Error('Vul een betaaltermijn in dagen in.');
      if (seq !== L.nextSeq(state, year)) L.setNextSeq(state, year, seq);
    } catch (err) {
      toast(err.message);
      return;
    }
    update(() => Object.assign(s, { rateCents: cents, paymentDays: term, vatMode: vat.value, footer: footer.value.trim() }));
    toast('Instellingen bewaard.');
  };
  const proef = h('input', {
    type: 'checkbox', checked: s.proef,
    onchange: () => {
      if (proef.checked) { update(() => { s.proef = true; }); return; }
      proef.checked = true;
      confirmDialog('Proefmodus uitzetten?', `Vanaf nu maak je echte facturen, genummerd vanaf ${L.invoiceNumber(year, L.nextSeq(state, year))}. Controleer eerst je gegevens, het volgende nummer en de btw-keuze. Werkbonnen die enkel op een proeffactuur staan, kan je opnieuw factureren.`, 'Uitzetten', () => update(() => { s.proef = false; }));
    },
  });
  const restore = fileButton('Back-up terugzetten', { accept: '.json,application/json' }, restoreBackup);
  const example = () => {
    const load = () => { update(() => L.addExampleData(state, today)); toast('Voorbeeldgegevens toegevoegd.'); };
    if (state.clients.length) confirmDialog('Voorbeeldgegevens toevoegen?', 'Er komen 4 voorbeeldklanten bij je bestaande klanten.', 'Toevoegen', load);
    else load();
  };
  const wipe = () => confirmDialog('Alles wissen?', state.sync
    ? 'Alles op dit toestel wordt gewist en het toestel wordt losgekoppeld. De gegevens op de server blijven staan.'
    : 'Alle klanten, planning, werkbonnen, facturen, foto\'s en instellingen op dit toestel worden definitief gewist. Maak eerst een back-up.', 'Alles wissen', async () => {
    await db.replaceAll(L.defaultState(), {});
    billSelection = new Set();
    await reload();
    planDate = today;
    go('planning');
  }, true);

  return {
    title: 'Instellingen',
    kicker: 'Gegevens en back-up',
    nodes: [
      columns([
      card(h('h2', null, 'Bedrijfsgegevens'),
        s.company.example ? h('div', { class: 'note' }, 'Dit zijn voorbeeldgegevens.') : null,
        COMPANY_FIELDS.map(([key, label]) => field(label, company[key])),
        btn('Bedrijfsgegevens bewaren', saveCompany, 'btn primary')),
      card(h('h2', null, 'Logo'),
        s.logoId ? h('div', { class: 'logo-preview' }, storedImage(s.logoId, 'Huidig logo')) : muted('Nog geen logo.'),
        fileButton(s.logoId ? 'Ander logo kiezen' : 'Logo kiezen', { accept: 'image/png,image/jpeg,image/svg+xml' }, setLogo),
        s.logoId ? btn('Logo verwijderen', () => dropLogo(null), 'btn danger') : null),
      ], [
      card(h('h2', null, 'Facturatie'),
        field('Uurtarief excl. btw (€)', rate),
        field('Betaaltermijn (dagen)', days),
        field('Standaard btw', vat),
        field(`Volgend factuurnummer voor ${year}`, next, 'Alleen aanpassen om verder te nummeren na een ander programma. Sla je nummers over, dan zit er een gat in je reeks.'),
        field('Voettekst op de factuur (optioneel)', footer),
        btn('Facturatie bewaren', saveInvoicing, 'btn primary')),
      card(h('h2', null, 'Proefmodus'),
        h('label', { class: 'check' }, proef, h('span', null, 'Proefmodus aan (facturen zijn niet geldig)'))),
      syncCard(),
      card(h('h2', null, 'Back-up'),
        h('p', null, s.lastBackup ? `Laatste back-up: ${L.fmtDate(s.lastBackup)}` : 'Nog geen back-up gemaakt.'),
        s.lastBackup && L.diffDays(s.lastBackup, today) > 7 ? h('div', { class: 'note warn' }, 'Ouder dan 7 dagen: maak een nieuwe.') : null,
        btn('Back-up maken', makeBackup, 'btn primary'),
        // Restoring would overwrite what other devices share.
        state.sync ? muted('Terugzetten kan niet zolang dit toestel gekoppeld is.') : restore),
      card(h('h2', null, 'Gegevens'),
        state.sync ? null : btn('Voorbeeldgegevens laden', example),
        btn('Alles wissen', wipe, 'btn danger')),
      ]),
    ],
  };
}

/* ---------- start ---------- */

async function start() {
  try {
    const stored = await db.load();
    state = stored ? L.normalizeState(stored) : L.defaultState();
  } catch (err) {
    $main.replaceChildren(h('div', { class: 'note warn' }, `De opslag van de browser is niet beschikbaar (${err?.message || 'onbekende fout'}). Gebruik geen privévenster.`));
    return;
  }
  navigator.storage?.persist?.().catch(() => {});
  ensureMaterials();
  ensureVisits();
  window.addEventListener('hashchange', () => {
    closeDialogs();
    selectedVisit = null;
    render();
  });
  // These screens are built differently for phone and desktop width.
  wide.addEventListener('change', () => {
    if (/^view-(planning|klanten|facturen)$/.test($main.className)) render();
  });
  setInterval(() => {
    const el = document.getElementById('timer');
    if (el && state.timer) el.textContent = elapsedText();
  }, 1000);
  S.available().then((yes) => {
    syncAvailable = yes;
    if (yes && (!state.clients.length || $main.className === 'view-instellingen')) render();
  });
  syncNow();
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, 20000);
  window.addEventListener('online', () => syncNow());
  document.addEventListener('focusout', () => setTimeout(showRemote, 100));
  // Coming back to the app: pick up a new day or changes from another window.
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState !== 'visible' || document.querySelector('dialog')) return;
    syncNow();
    const stored = await db.load();
    const changed = stored && stored.rev !== state.rev && !saving;
    const now = L.todayStr();
    if (now !== today) {
      if (planDate === today) planDate = now;
      today = now;
    } else if (!changed) return;
    if (changed) state = L.normalizeState(stored);
    ensureMaterials();
    ensureVisits();
    render();
  });
  render();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
}

start();
