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
// Planning filter: '' everyone, 'none' nobody assigned, otherwise a staff id.
let planStaff = '';
// Finished groups opened completely, and the chosen status, per step of Opvolging.
const showAll = new Set();
const openColumns = new Set();
const stepFilter = {};
// The chosen client holds for all three steps.
let followClient = '';
let followStep = 'offertes';
// Showing the invented example set: nothing is saved then.
let demo = false;
// The screen a werkbon was opened from.
let bonFrom = 'werkbonnen';
let lastRoute = '';
let draggedVisit = null;
// What is typed on the first screen, kept while that screen is rebuilt.
const setupDraft = {};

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
/** Shows a hint under IBAN or btw-nummer while it looks wrong. Nothing is refused. */
function watchCompanyField(key, el, box) {
  if (key !== 'iban' && key !== 'vat') return;
  const hint = h('span', { class: 'hint', id: `hint-${key}`, 'aria-live': 'polite' });
  const show = () => {
    hint.textContent = L.companyHint(key, el.value);
    if (hint.textContent) el.setAttribute('aria-describedby', hint.id);
    else el.removeAttribute('aria-describedby');
  };
  // Not while the number is still being typed for the first time.
  el.addEventListener('change', show);
  el.addEventListener('input', () => { if (hint.textContent) show(); });
  if (el.value || el.dataset.value) show();
  box.append(hint);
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
  toastTimer = setTimeout(() => { $toast.hidden = true; }, 4000);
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

/** An error that belongs to one field: it is shown right under it. */
const invalid = (control, message) => Object.assign(new Error(message), { control });

/** actions: [{ label, cls, run }]. `run` returning false (or throwing) keeps the dialog open. */
function dialog(title, body, actions) {
  const error = h('p', { class: 'error', role: 'alert', id: 'dialog-error' });
  let faulty = null;
  const dlg = h('dialog', { 'aria-label': title });
  const close = () => { dlg.close(); dlg.remove(); };
  const buttons = actions.map((a) => btn(a.label, async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      error.textContent = '';
      faulty?.removeAttribute('aria-invalid');
      faulty?.removeAttribute('aria-describedby');
      faulty = null;
      form.insertBefore(error, actionBar);
      if (!a.run) { close(); return; }
      if (await a.run() !== false) close();
    } catch (err) {
      error.textContent = err.message;
      if (err.control) {
        err.control.closest('details')?.setAttribute('open', '');
        const box = err.control.closest('.field, .item');
        if (box?.classList.contains('field')) box.append(error);
        else (box || err.control).after(error);
        faulty = err.control;
        faulty.setAttribute('aria-invalid', 'true');
        faulty.setAttribute('aria-describedby', error.id);
        (faulty.matches('input, select, textarea') ? faulty : faulty.querySelector('button, canvas, input') || faulty).focus();
      }
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      button.disabled = false;
    }
  }, a.cls || 'btn'));
  const actionBar = h('div', { class: 'actions' }, buttons);
  const form = h('form', { onsubmit: (e) => { e.preventDefault(); buttons[0]?.click(); } },
    h('h2', null, title), body, error, actionBar,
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
  if (demo) return Promise.resolve(true);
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
  if (!renderPending || document.querySelector('dialog') || typing() || /view-(instellingen|bedrijf|setup|concept)/.test($main.className)) return;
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
      await finish();
    }, true);
  }
}

const FIELD_NAMES = { desc: 'omschrijving', date: 'datum', hours: 'geplande uren', minutes: 'gewerkte tijd (min)', remarks: 'opmerkingen', name: 'naam', phone: 'telefoon', street: 'straat', city: 'gemeente', zip: 'postcode', notes: 'notities', priceCents: 'prijs (cent)', rateCents: 'uurtarief (cent)', status: 'status', done: 'afgevinkt', qty: 'aantal', signature: 'handtekening', reminded: 'herinnerd op' };
const shown = (x) => (x === null || x === '' ? '(leeg)' : x.path && x.of ? `handtekening van ${x.name}` : typeof x === 'object' ? JSON.stringify(x).slice(0, 80) : String(x));

function conflictSubject(key) {
  const [type, id] = key.split(':');
  if (type === 'client') return clientName(id);
  if (type === 'settings') return 'Instellingen';
  if (type === 'staff') return state.staff.find((p) => p.id === id)?.name || 'Medewerker';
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
  if (demo || (!syncAvailable && !state.sync)) return null;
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
const routeLink = (where) => h('a', { class: 'btn', href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(where)}`, target: '_blank', rel: 'noopener noreferrer' }, 'Route');

async function startDemo() {
  if (syncing) await syncing;
  if (saving) await saving;
  demo = true;
  state = L.demoState(today);
  Object.assign(stepFilter, { offertes: 'all', werkbonnen: 'all', facturen: 'all' });
  followClient = '';
  planStaff = '';
  planDate = today;
  go('offertes');
}

async function stopDemo() {
  demo = false;
  followClient = '';
  planStaff = '';
  await reload();
  go('planning');
}

/** True, with a message, for actions that would touch the real data on this device. */
function inDemo() {
  if (demo) toast('Stop eerst het voorbeeld.');
  return demo;
}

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

/* ---------- wie ---------- */

// Set as a property: the content security policy blocks style attributes.
function dot(p) {
  const el = h('span', { class: 'dot', 'aria-hidden': 'true' });
  el.style.background = p.color;
  return el;
}
/** The names with their colour, or nothing when nobody is assigned. */
function who(item) {
  const people = L.staffOn(state, item);
  return people.length ? h('span', { class: 'who' }, people.map((p) => h('span', null, dot(p), p.name))) : null;
}
const whoText = (item) => L.staffOn(state, item).map((p) => p.name).join(', ');

/** Tappable names. Returns null when there is nobody to choose, so a gardener on their own sees nothing. */
function staffPicker(selected = [], onChange) {
  const options = [...L.activeStaff(state), ...L.staffOn(state, { staff: selected }).filter((p) => !p.active)];
  if (!options.length) return null;
  const chosen = new Set(selected);
  const node = h('div', { class: 'stack' }, h('span', { class: 'label' }, 'Wie? (optioneel)'),
    h('div', { class: 'status-bar', role: 'group', 'aria-label': 'Wie' }, options.map((p) => {
      const b = btn([dot(p), p.name], () => {
        if (chosen.has(p.id)) chosen.delete(p.id);
        else chosen.add(p.id);
        b.setAttribute('aria-pressed', String(chosen.has(p.id)));
        onChange?.([...chosen]);
      }, 'status-chip person', { 'aria-pressed': String(chosen.has(p.id)) });
      return b;
    })));
  return { node, read: () => [...chosen] };
}

/** The staff a new job starts with: the person the planning is filtered on. */
const filteredStaff = () => (L.activeStaff(state).some((p) => p.id === planStaff) ? [planStaff] : []);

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
  } else if (view === 'opvolging') {
    view = followStep;
    history.replaceState(null, '', `#${view}`);
  }
  if (['offertes', 'werkbonnen', 'facturen'].includes(view)) followStep = view;
  const route = `${view}/${id || ''}`;
  const views = {
    planning: viewPlanning, klanten: viewClients, klant: viewClient, werkbonnen: viewWorkOrders, bon: viewWorkOrder, bonblad: viewWorkOrderPaper,
    personeel: viewStaff, materiaal: viewMaterials, offertes: viewQuotes, offerte: viewQuote, offertebewerk: viewQuoteEdit, facturen: viewInvoices, concept: viewDraft, factuur: viewInvoice, instellingen: viewSettings, bedrijf: viewCompany, meer: viewMore,
  };
  const scroll = route === lastRoute ? $main.scrollTop : 0;
  if (view === 'bon' && !/^bon(blad)?\//.test(lastRoute)) bonFrom = lastRoute.startsWith('planning/') ? 'planning' : 'werkbonnen';
  const setup = needsSetup();
  document.body.classList.toggle('setup', setup);
  const page = setup ? viewSetup() : (views[view] || viewPlanning)(id);
  $title.textContent = page.title;
  $kicker.textContent = page.kicker || '';
  $main.className = `view-${setup ? 'setup' : views[view] ? view : 'planning'}`;
  const banner = demo ? h('div', { class: 'demo no-print' },
    h('span', null, h('strong', null, 'Voorbeeld'), ': verzonnen gegevens, niets wordt bewaard.'),
    btn('Stoppen', stopDemo, 'btn')) : null;
  $main.replaceChildren(...[banner, page.nodes].flat(Infinity).filter(Boolean));
  renderBrand();
  $main.scrollTop = scroll;
  lastRoute = route;
  const follow = 'opvolging';
  const tab = { klant: 'klanten', bon: bonFrom === 'planning' ? 'planning' : follow, bonblad: bonFrom === 'planning' ? 'planning' : follow, concept: follow, factuur: follow, offerte: follow, offertebewerk: follow, offertes: follow, werkbonnen: follow, facturen: follow }[view] || (views[view] ? view : 'planning');
  for (const a of document.querySelectorAll('[data-tab]')) {
    // On a phone these four live behind "Meer".
    if (a.dataset.tab === tab || (a.dataset.tab === 'meer' && ['personeel', 'materiaal', 'instellingen', 'bedrijf'].includes(tab))) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  document.title = ['factuur', 'offerte', 'bonblad'].includes(view) && page.docTitle ? page.docTitle : 'Tuinmanager';
}

const companyName = () => state.settings.company.name || 'Mijn bedrijf';

/** The company name at the bottom of the desktop sidebar. */
function renderBrand() {
  document.getElementById('company-name').textContent = companyName();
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
      who(v),
      h('span', { class: 'muted' }, [c?.city, overdue ? `gepland ${L.fmtDay(v.date)}` : null].filter(Boolean).join(' · '))),
    running ? badge('Klok loopt', 'ok') : L.isClosed(state, v) ? badge('Afgesloten') : v.status === 'done' ? badge('Uitgevoerd', 'ok') : overdue ? badge('Te laat', 'warn') : null);
}

/** One quiet line: it stays until there is a recent back-up. */
function backupNudge() {
  if (demo || !state.clients.length) return null;
  const last = state.settings.lastBackup;
  if (last && L.diffDays(last, today) <= 7) return null;
  return h('div', { class: 'backup' },
    h('span', null, last ? `Laatste back-up: ${L.fmtDate(last)}.` : 'Nog geen back-up: alles staat enkel op dit toestel.'),
    btn('Back-up maken', makeBackup, 'btn link'));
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

const visitsOn = (date) => plannedVisits().filter((v) => v.date === date)
  .sort((a, b) => (a.status === 'done') - (b.status === 'done') || byName(a, b));
const countText = (n) => (n === 1 ? '1 werkbon' : `${n} werkbonnen`);

/** The day, week or month on screen. The date field lies on top, so a tap opens the phone's own picker. */
function periodPicker() {
  const month = `${L.MONTH_LONG[Number(planDate.slice(5, 7)) - 1]} ${planDate.slice(0, 4)}`;
  let label = L.fmtDayYear(planDate);
  if (planMode === 'month') label = month;
  if (planMode === 'week') {
    const start = L.startOfWeek(planDate);
    const end = L.addDays(start, 6);
    const short = (d) => L.fmtDay(d).slice(3);
    label = `${start.slice(0, 7) === end.slice(0, 7) ? Number(start.slice(8)) : short(start)} – ${short(end)} ${end.slice(0, 4)}`;
  }
  const date = input(planDate, {
    type: 'date', 'aria-label': `Kies een datum, nu ${label}`,
    // Computer browsers only open the calendar from its small icon.
    onclick: () => { try { date.showPicker(); } catch { /* the field itself still works */ } },
    onchange: () => {
      if (!L.isDate(date.value)) return;
      planDate = date.value;
      selectedVisit = null;
      render();
    },
  });
  return h('span', { class: 'period' }, h('span', { 'aria-hidden': 'true' }, `${label} ▾`), date);
}

function viewPlanning() {
  const month = planMode === 'month';
  const shift = (n) => () => {
    planDate = month ? L.addMonths(planDate, n) : L.addDays(planDate, planMode === 'week' ? n * 7 : n);
    selectedVisit = null;
    render();
  };
  const filter = staffFilter();
  const view = month ? monthView() : planMode === 'week' ? weekView() : dayView();
  const bar = h('div', { class: 'plan-bar' },
    h('div', { class: 'switch', role: 'group', 'aria-label': 'Weergave' }, [['day', 'Dag'], ['week', 'Week'], ['month', 'Maand']].map(([mode, label]) => btn(label,
      () => { setMode(mode); render(); }, 'toggle', { 'aria-pressed': String(planMode === mode) }))),
    h('div', { class: 'plan-nav' },
      btn('‹', shift(-1), 'btn', { 'aria-label': 'Vorige' }),
      periodPicker(),
      btn('›', shift(1), 'btn', { 'aria-label': 'Volgende' }),
      btn('Vandaag', () => { planDate = today; selectedVisit = null; render(); })));
  return { title: 'Planning', kicker: state.settings.proef ? 'Proefmodus' : '', nodes: [bar, filter, view.nodes] };
}

/** Shown once there are staff. Also resets a filter on someone who is gone. */
function staffFilter() {
  const people = L.activeStaff(state);
  if (planStaff !== 'none' && !people.some((p) => p.id === planStaff)) planStaff = '';
  if (!people.length) { planStaff = ''; return null; }
  return h('div', { class: 'status-bar staff-filter', role: 'group', 'aria-label': 'Toon de planning van' },
    [{ id: '', name: 'Iedereen' }, ...people, { id: 'none', name: 'Niemand' }].map((p) => btn([p.color ? dot(p) : null, p.name],
      () => { planStaff = p.id; selectedVisit = null; render(); }, 'status-chip person', { 'aria-pressed': String(planStaff === p.id) })));
}

/** The visits of the planning, narrowed to the chosen person. */
const plannedVisits = () => liveVisits().filter((v) => !planStaff
  || (planStaff === 'none' ? !L.staffOn(state, v).length : v.staff?.includes(planStaff)));

/* ----- day ----- */

/** The next planned visits after `date`, so an empty day still says where to go. */
const comingAfter = (date) => plannedVisits().filter((v) => v.status === 'open' && v.date > date && v.date >= today)
  .sort((a, b) => a.date.localeCompare(b.date) || byName(a, b)).slice(0, 3);

const visitLine = (v, sub) => h('a', { class: 'line', href: `#bon/${v.id}` },
  h('span', { class: 'grow' }, h('strong', null, clientName(v.clientId)), h('span', { class: 'muted' }, sub)));

function dayView() {
  ensureVisits(planDate);
  const isToday = planDate === today;
  const visits = visitsOn(planDate);
  const overdue = isToday ? plannedVisits().filter((v) => v.status === 'open' && v.date < today).sort((a, b) => a.date.localeCompare(b.date)) : [];
  const running = timerVisit();
  const hours = visits.reduce((t, v) => t + v.hours, 0);
  const name = isToday ? 'vandaag' : `op ${L.fmtDay(planDate)}`;
  const next = visits.length ? [] : comingAfter(planDate);
  const empty = h('div', { class: 'empty' },
    h('p', null, h('strong', null, `Geen werkbonnen ${name}.`)),
    next.length ? [h('p', { class: 'muted' }, 'Eerstvolgende:'), next.map((v) => visitLine(v, `${L.fmtDay(v.date)} · ${v.desc}`))] : null);
  return {
    nodes: [
      running && running.date !== today && isToday ? h('a', { class: 'note', href: `#bon/${running.id}` }, `De klok loopt nog bij ${clientName(running.clientId)}.`) : null,
      isToday ? rainPanel() : null,
      h('section', { class: isToday ? 'agenda today' : 'agenda' },
        h('div', { class: 'agenda-head' },
          h('h2', null, isToday ? 'Vandaag' : L.DAY_LONG[L.weekday(planDate)]),
          visits.length ? h('span', { class: hours > 8 ? 'load full' : 'load' }, `${countText(visits.length)} · ${L.decStr(hours)} u`) : null),
        visits.length ? visits.map(visitCard) : empty),
      h('div', { class: 'agenda-actions' }, btn('+ Werkbon', () => newWorkorder({ date: planDate }), 'btn primary')),
      isToday && !planStaff && visits.some((v) => v.status === 'open') ? btn('Regendag: schuif open werk door', rain, 'btn rain') : null,
      overdue.length ? h('section', { class: 'overdue' },
        h('h2', null, `Nog niet uitgevoerd (${overdue.length})`),
        overdue.map((v) => visitLine(v, `gepland ${L.fmtDay(v.date)} · ${v.desc}`))) : null,
      isToday ? backupNudge() : null,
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

/** A date on a werkbon with its button beside it. `set` also gets '' when the date is emptied. */
function dateField(label, value, set, button, hint, attrs = {}) {
  const control = input(value, { type: 'date', 'aria-label': label, ...attrs });
  // A typed date passes through half-filled values, and an iPhone fills in today as soon as its calendar
  // opens. In both cases the date counts when you leave the field (or press Enter).
  const touch = matchMedia('(pointer: coarse)').matches;
  let typing = false;
  const typed = () => { if (typing) { typing = false; set(control.value); } };
  control.addEventListener('pointerdown', () => { if (!touch) typing = false; });
  control.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); typed(); } else if (e.key !== 'Tab') typing = true; });
  control.addEventListener('change', () => { if (touch) typing = true; else if (!typing) set(control.value); });
  control.addEventListener('blur', typed);
  return h('div', { class: 'field' }, h('span', { class: 'label' }, label),
    h('div', { class: 'date-row' }, control, button), hint ? h('span', { class: 'muted' }, hint) : null);
}

function removeVisit(v, after) {
  confirmDialog('Werkbon verwijderen?', `${clientName(v.clientId)} – ${v.desc} op ${L.fmtDayYear(v.date)}. Alleen deze werkbon wordt verwijderd, ingevulde gegevens en foto's gaan verloren.`, 'Verwijderen', async () => {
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
    `${clientName(v.clientId)} · ${v.desc} (${L.decStr(v.hours)} u)${whoText(v) ? ` · ${whoText(v)}` : ''}${v.status === 'done' ? ' · uitgevoerd' : ''}`,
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
  const hours = `${L.decStr(v.hours)} u${open ? '' : ' · uitgevoerd'}`;
  // A div, because Firefox cannot drag a button.
  return h('div', {
    class: `event${compact ? ' compact' : ''}${selected ? ' on' : ''}${open ? '' : ' done'}`, role: 'button', tabindex: '0', 'aria-expanded': String(selected),
    title: compact ? [clientName(v.clientId), v.desc, hours, whoText(v)].filter(Boolean).join(' · ') : null,
    draggable: open ? 'true' : null,
    onclick: toggle,
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } },
    ondragstart: (e) => { draggedVisit = v.id; e.dataTransfer.setData('text/plain', v.id); e.dataTransfer.effectAllowed = 'move'; },
    ondragend: () => { draggedVisit = null; },
  },
    compact ? L.staffOn(state, v).map(dot) : null,
    h('strong', null, clientName(v.clientId)),
    compact ? null : [h('span', null, v.desc), h('span', { class: 'muted' }, hours), who(v)]);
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
  const v = plannedVisits().find((x) => x.id === selectedVisit && x.date >= from && x.date <= to);
  return v ? card(h('strong', null, `${clientName(v.clientId)} · ${v.desc} · ${L.fmtDay(v.date)}`), movePanel(v, 7)) : null;
}

/* ----- week ----- */

function calendarDay(date, i, visits, hours) {
  return dropTarget(h('section', { class: `day${date === today ? ' today' : ''}`, 'aria-label': `${L.DAY_LONG[i]} ${L.fmtDay(date).slice(3)}` },
    h('h2', null, h('button', { type: 'button', class: 'day-open', onclick: () => openDay(date) },
      L.DAY_LONG[i], h('span', { class: 'muted' }, `${L.fmtDay(date).slice(3)}${date === today ? ' · vandaag' : ''}`))),
    h('span', { class: hours > 8 ? 'load full' : 'load' }, hours ? `${L.decStr(hours)} u${hours > 8 ? ' · te vol' : ''}` : 'vrij'),
    visits.map((v) => calendarCard(v)),
    btn('+', () => newWorkorder({ date }), 'btn link add-day', { 'aria-label': `Werkbon toevoegen op ${L.fmtDay(date)}`, title: 'Werkbon toevoegen' })), date);
}

function weekView() {
  const start = L.startOfWeek(planDate);
  const end = L.addDays(start, 6);
  // Far-ahead weeks are filled when you browse to them.
  ensureVisits(end);
  const days = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const date = L.addDays(start, i);
    const visits = plannedVisits().filter((v) => v.date === date).sort(byName);
    const hours = visits.reduce((t, v) => t + v.hours, 0);
    if (wide.matches) return calendarDay(date, i, visits, hours);
    if (i === 6 && !visits.length) return null;
    // An empty day takes one line.
    if (!visits.length) {
      return h('section', { class: `card free${date === today ? ' today' : ''}` },
        h('h2', null, h('button', { type: 'button', class: 'day-open', onclick: () => openDay(date) }, `${L.DAY_LONG[i]} ${L.fmtDay(date).slice(3)}`), date === today ? ' · vandaag' : null),
        h('span', { class: 'load' }, 'vrij'),
        btn('+ werkbon', () => newWorkorder({ date }), 'btn link', { 'aria-label': `Werkbon toevoegen op ${L.fmtDay(date)}` }));
    }
    return h('section', { class: `card${date === today ? ' today' : ''}` },
      h('div', { class: 'between' },
        h('h2', null, h('button', { type: 'button', class: 'day-open', onclick: () => openDay(date) }, `${L.DAY_LONG[i]} ${L.fmtDay(date).slice(3)}`), date === today ? ' · vandaag' : null),
        h('span', { class: hours > 8 ? 'load full' : 'load' }, hours ? `${L.decStr(hours)} u${hours > 8 ? ' · te vol' : ''}` : 'vrij')),
      visits.map(weekVisit),
      btn('+ werkbon', () => newWorkorder({ date }), 'btn link', { 'aria-label': `Werkbon toevoegen op ${L.fmtDay(date)}` }));
  });
  return {
    nodes: wide.matches ? [
      selectedPanel(start, end),
      h('div', { class: 'calendar' }, days),
    ] : days,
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
    const status = !visits.length ? '' : late ? ', te laat' : open ? '' : ', uitgevoerd';
    return h('button', { type: 'button', class: `mcell${cls}`, 'aria-label': `${label}${status}`, onclick: () => openDay(date) },
      h('span', null, number),
      visits.length ? h('span', { class: `count${late ? ' late' : open ? '' : ' done'}` }, late ? `${visits.length} !` : open ? visits.length : `✓ ${visits.length}`) : null);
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
    nodes: [
      wide.matches ? selectedPanel(first, last) : null,
      h('div', { class: 'month' },
        L.DAY_NAMES.map((d) => h('div', { class: 'mhead' }, d)),
        weeks.flat().map((date) => monthCell(date, date.startsWith(month)))),
    ],
  };
}

/* ---------- billing fields shared by task and job dialogs ---------- */

function billingFields(item, clientId) {
  const billing = select([['fixed', 'Vaste prijs per werkbon'], ['hourly', 'Uurtarief']], item.billing || 'hourly');
  const price = decimalInput(item.priceCents != null && item.billing !== 'hourly' ? L.centsStr(item.priceCents) : '');
  // Left empty, an hourly price follows the client's rate.
  const rate = decimalInput(item.billing === 'hourly' && item.priceCents != null ? L.centsStr(item.priceCents) : '');
  const setClient = (id) => { rate.placeholder = L.centsStr(L.clientRate(state, id)); };
  setClient(clientId);
  const priceField = field('Prijs per werkbon, excl. btw (€)', price);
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
      if (Number.isNaN(cents) || cents < 0) throw invalid(billing.value === 'hourly' ? rate : price, 'Vul een geldige prijs in.');
      return { billing: billing.value, priceCents: cents };
    },
  };
}

function readHours(el) {
  const n = L.parseDecimal(el.value);
  if (Number.isNaN(n) || n <= 0 || n > 24) throw invalid(el, 'Vul het geschatte aantal uren in (bv. 1,5).');
  return n;
}

/** A new one-off job, or with `visit` the planning data of an open one. With `quote` the work of an offerte. */
function jobDialog({ date, clientId, visit, quote }) {
  const clients = activeClients();
  // The client of a job may have been archived since it was planned.
  const own = visit && clientById(visit.clientId);
  if (own?.archived) clients.push(own);
  if (!clients.length) {
    quickClient((c) => jobDialog({ date, clientId: c.id, visit, quote }));
    return;
  }
  const recurring = Boolean(visit?.taskId);
  const client = select(clients.map((c) => [c.id, c.name]), visit?.clientId || clientId || clients[0].id, { disabled: recurring || Boolean(quote) });
  const desc = input(visit?.desc ?? quote?.title);
  // The price of work for an offerte is in the offerte.
  const inQuote = Boolean(quote || (visit && L.coveringQuote(state, visit)));
  const when = input(visit?.date || date, { type: 'date' });
  const hours = decimalInput(L.decStr(visit?.hours ?? 1));
  const billing = billingFields(visit || {}, client.value);
  const people = staffPicker(visit ? visit.staff : filteredStaff());
  client.addEventListener('change', () => billing.setClient(client.value));
  const title = visit ? 'Werkbon aanpassen' : 'Werkbon inplannen';
  dialog(title, h('div', { class: 'stack' },
    recurring ? h('div', { class: 'note' }, 'Deze werkbon komt uit terugkerend onderhoud. Je wijzigt alleen deze werkbon. De reeks pas je aan op de klantfiche.') : null,
    quote ? muted(`Voor offerte ${quote.number}. De prijs staat in de offerte.`) : null,
    clientField(client), field('Omschrijving', desc), field('Datum', when), field('Geschatte uren', hours), people?.node, inQuote ? null : billing.nodes), [
    {
      label: visit ? 'Bewaren' : 'Inplannen', cls: 'btn primary', run() {
        if (!desc.value.trim()) throw invalid(desc, 'Vul een omschrijving in.');
        if (!L.isDate(when.value)) throw invalid(when, 'Kies een datum.');
        const data = {
          clientId: client.value, desc: desc.value.trim(), date: when.value, hours: readHours(hours),
          ...(!inQuote ? billing.read() : visit ? {} : { billing: 'hourly', priceCents: null }),
        };
        const staff = people?.read() ?? [];
        // Only a real change may mark the job as edited.
        if (visit ? people && !L.sameStaff(staff, visit.staff) : staff.length) data.staff = staff;
        if (visit) {
          update(() => { L.editVisit(visit, data); });
          return;
        }
        const added = L.makeVisit({ ...data, touched: true, ...(quote ? { quoteId: quote.id } : {}) });
        added.checklist = [{ text: added.desc, done: false }];
        update(() => state.visits.push(added));
        toast(`Werkbon ingepland op ${L.fmtDayYear(added.date)}.`);
        if (quote) render();
      },
    },
    { label: 'Annuleren' },
  ]);
}

/* ---------- nieuwe werkbon ---------- */

/** One button for a new werkbon: still to be planned, or work already done. A future day can only be planned. */
function newWorkorder({ date, clientId, quote } = {}) {
  const plan = () => jobDialog({ date: date || today, clientId, quote });
  if (date > today) { plan(); return; }
  dialog('Nieuwe werkbon', h('p', null, 'Moet het werk nog gebeuren, of is het al gedaan?'), [
    { label: 'Nog inplannen', cls: 'btn primary', run: () => { plan(); } },
    { label: 'Al uitgevoerd', cls: 'btn primary', run: () => { hoursDialog({ date: date || today, clientId, quoteId: quote?.id }); } },
    { label: 'Annuleren' },
  ]);
}

/* ---------- uitgevoerd werk ---------- */

/** Work done, entered in one go: client, hours, material. It lands with the werkbonnen to invoice. */
function hoursDialog({ date = today, clientId, quoteId } = {}) {
  const clients = activeClients();
  if (!clients.length) {
    quickClient((c) => hoursDialog({ date, clientId: c.id, quoteId }));
    return;
  }
  // Nothing preselected, so hours never land with the wrong client by accident.
  const client = select([['', 'Kies een klant'], ...clients.map((c) => [c.id, c.name])], clientId || (clients.length === 1 ? clients[0].id : ''));
  const when = input(date > today ? today : date, { type: 'date', max: today });
  const hours = decimalInput('', { placeholder: 'bv. 3,5' });
  const desc = input('Tuinwerk');
  const people = staffPicker(filteredStaff());
  const catalogue = L.pricedMaterials(state);
  const amounts = catalogue.map((m) => [m, decimalInput('', { class: 'qty', placeholder: '0', 'aria-label': `Aantal ${m.name} (${m.unit})` })]);
  const other = input('');
  const otherPrice = decimalInput('');
  const planned = h('div', { class: 'note' });
  const quotePick = select([], '');
  const quoteField = field('Hoort bij offerte?', quotePick, 'Kies de offerte als dit werk in die prijs zit.');
  const showQuotes = () => {
    const found = client.value ? L.billableQuotes(state, client.value) : [];
    quotePick.replaceChildren(h('option', { value: '' }, 'Nee, apart aanrekenen'),
      ...found.map((q) => h('option', { value: q.id }, `${q.number}${q.title ? ` · ${q.title}` : ''}`)));
    quotePick.value = found.some((q) => q.id === quoteId) ? quoteId : '';
    quoteField.hidden = !found.length;
  };
  client.addEventListener('change', showQuotes);
  showQuotes();
  const showPlanned = () => {
    const open = liveVisits().filter((v) => v.clientId === client.value && v.date === when.value && v.status === 'open');
    planned.hidden = !open.length;
    planned.replaceChildren(
      h('span', null, 'Voor deze klant staat die dag al een werkbon gepland. Vul die in, anders staat het werk er twee keer.'),
      ...open.map((v) => btn(`Werkbon "${v.desc}" openen`, () => { closeDialogs(); go(`bon/${v.id}`); })));
  };
  for (const el of [client, when]) el.addEventListener('change', showPlanned);
  showPlanned();
  dialog('Uitgevoerde werkbon', h('div', { class: 'stack' },
    clientField(client), quoteField, field('Datum', when), planned, field('Gewerkte uren', hours),
    people ? [people.node, muted('Uren tellen één keer, ook met twee.')] : null, field('Omschrijving', desc),
    catalogue.length ? h('h3', null, 'Materiaal (aantal)') : null,
    amounts.map(([m, el]) => h('div', { class: 'item' }, h('span', { class: 'grow' }, `${m.name} (${m.unit})`), el)),
    h('div', { class: 'two' }, field('Ander materiaal', other), field('Prijs excl. btw (€)', otherPrice))), [
    {
      label: 'Bewaren', cls: 'btn primary', run() {
        if (!clientById(client.value)) throw invalid(client, 'Kies een klant.');
        if (!L.isDate(when.value) || when.value > today) throw invalid(when, 'Kies de dag waarop je gewerkt hebt.');
        const worked = L.parseDecimal(hours.value);
        if (!(worked > 0 && worked <= 24)) throw invalid(hours, 'Vul de gewerkte uren in (bv. 3,5).');
        const materials = [];
        for (const [m, el] of amounts) {
          if (!el.value.trim()) continue;
          const qty = L.parseDecimal(el.value);
          if (!(qty >= 0)) throw invalid(el, `${m.name}: vul een geldig aantal in.`);
          if (qty) materials.push({ name: m.name, unit: m.unit, qty, priceCents: L.materialPrice(state, client.value, m) });
        }
        if (other.value.trim() || otherPrice.value.trim()) {
          const priceCents = L.parseCents(otherPrice.value);
          if (!other.value.trim() || Number.isNaN(priceCents)) throw invalid(other.value.trim() ? otherPrice : other, 'Ander materiaal: vul een omschrijving en een prijs in.');
          materials.push({ name: other.value.trim(), unit: 'stuk', qty: 1, priceCents });
        }
        const added = L.loggedVisit({
          clientId: client.value, date: when.value, hours: worked, desc: desc.value.trim() || 'Tuinwerk', materials,
          staff: people?.read() ?? [],
        });
        if (quotePick.value) L.linkQuote(state, added, quotePick.value);
        update(() => state.visits.push(added));
        toast(`${L.decStr(worked)} u genoteerd bij ${clientName(added.clientId)}. Staat bij Werkbonnen, nog te factureren.`);
      },
    },
    { label: 'Annuleren' },
  ]);
}

/* ---------- Klanten ---------- */

/** The short form, for a client that is added while doing something else. */
function quickClient(done) {
  const name = input('');
  const phone = input('', { type: 'tel' });
  const street = input('');
  const zip = input('', { inputmode: 'numeric' });
  const city = input('');
  dialog('Nieuwe klant', h('div', { class: 'stack' },
    field('Naam', name), field('Telefoon', phone), field('Straat en nummer', street),
    h('div', { class: 'two zip' }, field('Postcode', zip), field('Gemeente', city))), [
    {
      label: 'Bewaren', cls: 'btn primary', run() {
        if (!name.value.trim()) throw invalid(name, 'Vul een naam in.');
        const created = {
          id: L.newId('c'), archived: false, name: name.value.trim(), contact: '', street: street.value.trim(), zip: zip.value.trim(),
          city: city.value.trim(), phone: phone.value.trim(), email: '', vat: '', notes: '', rateCents: null, materialPrices: {},
        };
        state.clients.push(created);
        state.settings.welcomed = true;
        persist();
        done(created);
      },
    },
    { label: 'Annuleren' },
  ]);
}

/** The client field of a form, with a way to add a client on the spot. */
function clientField(control) {
  const add = btn('+ Nieuwe klant', () => quickClient((c) => {
    control.append(h('option', { value: c.id }, c.name));
    control.value = c.id;
    control.dispatchEvent(new Event('change'));
  }), 'btn link');
  return [field('Klant', control), control.disabled ? null : add];
}

const CLIENT_FIELDS = [
  ['name', 'Naam'], ['contact', 'Contactpersoon'], ['street', 'Straat en nummer'], ['zip', 'Postcode', { inputmode: 'numeric' }],
  ['city', 'Gemeente'], ['phone', 'Telefoon', { type: 'tel' }], ['email', 'E-mail', { type: 'email' }],
  ['vat', 'Btw-nummer (optioneel)'],
];

function clientDialog(client) {
  const inputs = Object.fromEntries(CLIENT_FIELDS.map(([key, , attrs]) => [key, input(client?.[key], attrs)]));
  const priceInput = (own, standard) => decimalInput(own != null ? L.centsStr(own) : '', { placeholder: L.centsStr(standard) });
  const rate = priceInput(client?.rateCents, state.settings.rateCents);
  const materials = L.pricedMaterials(state).map((m) => [m, priceInput(client?.materialPrices?.[m.id], m.priceCents)]);
  // Empty means: use the default.
  const readPrice = (el, label) => {
    if (!el.value.trim()) return null;
    const cents = L.parseCents(el.value);
    if (!(cents >= 0)) throw invalid(el, `${label}: vul een geldige prijs in of laat leeg.`);
    return cents;
  };
  const main = ['name', 'phone', 'street', 'zip', 'city'];
  const fieldsFor = (keys) => keys.map((key) => field(CLIENT_FIELDS.find(([k]) => k === key)[1], inputs[key]));
  const hasMore = Boolean(client && (client.contact || client.email || client.vat || client.rateCents != null
    || Object.keys(client.materialPrices || {}).length));
  dialog(client ? 'Klant bewerken' : 'Nieuwe klant', h('div', { class: 'stack' },
    fieldsFor(main),
    h('details', { class: 'more-fields', open: hasMore }, h('summary', null, 'Meer gegevens'),
      h('div', { class: 'stack' },
        fieldsFor(['contact', 'email', 'vat']),
        h('h3', null, 'Tarieven voor deze klant'),
        muted('Excl. btw. Leeg = de standaardprijs uit Instellingen.'),
        field('Uurtarief (€)', rate),
        materials.map(([m, el]) => field(`${m.name}, per ${m.unit} (€)`, el))))), [
    {
      label: 'Bewaren', cls: 'btn primary', run() {
        const data = Object.fromEntries(CLIENT_FIELDS.map(([key]) => [key, inputs[key].value.trim()]));
        if (!data.name) throw invalid(inputs.name, 'Vul een naam in.');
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
          const created = { id: L.newId('c'), archived: false, notes: '', ...data };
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
  const price = task.billing === 'hourly' ? `${L.euro(L.visitPrice(state, task))} per uur` : `${L.euro(task.priceCents)} per werkbon`;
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
  const people = staffPicker(task?.staff);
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
    if (!all.length) preview.textContent = 'Geen werkbonnen: kijk de datums en maanden na.';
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
    field('Geschatte uren per werkbon', hours), people?.node, billing.nodes,
    task ? muted('Wijzigingen gelden voor toekomstige werkbonnen die je nog niet verplaatst, ingevuld of verwijderd hebt.') : null), [
    {
      label: 'Bewaren', cls: 'btn primary', run() {
        if (!desc.value.trim()) throw invalid(desc, 'Vul een omschrijving in.');
        if (!L.isDate(start.value)) throw invalid(start, 'Kies een startdatum.');
        if (end.value && end.value < start.value) throw invalid(end, 'De einddatum ligt voor de startdatum.');
        if (!activeMonths().length) throw invalid(months, 'Kies minstens één maand.');
        const data = {
          desc: desc.value.trim(), freq: freq.value, start: start.value, end: end.value, months: activeMonths(),
          hours: readHours(hours), ...billing.read(),
        };
        const staff = people?.read() ?? [];
        if (people && (task || staff.length)) data.staff = staff;
        update(() => {
          if (task) {
            if (data.staff) L.followTaskStaff(state, task, staff, today);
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
    ? `${client.name} heeft facturen en wordt daarom gearchiveerd. Geplande werkbonnen verdwijnen, facturen en werkbonnen blijven.`
    : `${client.name} wordt verwijderd, samen met alle werkbonnen, offertes en foto's. Dit kan niet ongedaan gemaakt worden.`;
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
  const billable = L.billableVisits(state).filter((v) => v.clientId === id && !L.coveringQuote(state, v));
  const billableSum = billable.reduce((t, v) => t + L.partsAmount(L.openParts(state, v)), 0);
  const quotesToBill = L.billableQuotes(state, id);
  const invoices = state.invoices.filter((i) => i.client.id === id).reverse();
  return {
    title: client.name,
    kicker: client.archived ? 'Gearchiveerde klant' : '',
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
          where ? routeLink(where) : null,
          btn('Bewerken', () => clientDialog(client)))),
      notesCard({ item: client, key: 'notes', save: persist, placeholder: 'Hond, poortcode, sleutel…' }),
      billable.length ? card(
        h('div', { class: 'between total' }, h('span', null, 'Nog te factureren'), h('span', null, `${L.euro(billableSum)} excl.`)),
        h('span', { class: 'muted' }, countText(billable.length)),
        h('div', { class: 'row' }, btn('Factuur maken', () => billVisit(billable[0])))) : null,
      quotesToBill.map((q) => h('a', { class: 'note', href: `#offerte/${q.id}` }, `Offerte ${q.number} met akkoord, nog te factureren`)),
      ], [
      client.archived
        ? btn('Terug actief maken', () => update(() => {
          client.archived = false;
          for (const t of tasks) L.regenerateTask(state, t.id, today);
        }), 'btn primary')
        : [
          actionBlock([
            btn('+ Werkbon', () => newWorkorder({ clientId: id }), 'btn primary'),
            btn('+ Offerte', () => quoteDialog(id)),
          ], btn(state.invoices.some((i) => i.client.id === id) ? 'Klant archiveren' : 'Klant verwijderen', () => deleteClient(client), 'btn danger')),
          h('h2', null, 'Terugkerend onderhoud'),
          tasks.map((t) => card(
            h('strong', null, t.desc),
            h('span', { class: 'muted' }, freqText(t)),
            who(t),
            h('span', { class: 'muted' }, t.end ? `${monthsText(t)} · tot en met ${L.fmtDayYear(t.end)}` : monthsText(t)),
            h('div', { class: 'row' },
              btn('Bewerken', () => taskDialog(id, t)),
              btn('Stoppen', () => confirmDialog('Onderhoud stoppen?', `"${t.desc}" wordt niet meer ingepland. Uitgevoerde en ingevulde werkbonnen blijven.`, 'Stoppen', () => update(() => {
                L.removeTask(state, t.id);
                if (state.timer && !visitById(state.timer.visitId)) state.timer = null;
              }), true), 'btn danger')))),
          btn('+ Onderhoud toevoegen', () => taskDialog(id, null)),
        ],
      state.quotes.some((q) => q.clientId === id) ? [h('h2', null, 'Offertes'), state.quotes.filter((q) => q.clientId === id).reverse().map(quoteCard)] : null,
      invoices.length ? [h('h2', null, 'Facturen'), invoices.map((i) => h('a', { class: 'card', href: `#factuur/${i.id}` },
        h('strong', null, `${i.number} · ${L.euro(i.totalCents)}`),
        h('span', { class: 'muted' }, L.fmtDate(i.date)),
        invoiceStatus(i)))] : null,
      upcoming.length ? [h('h2', null, 'Gepland'), upcoming.map(visitCard)] : null,
      done.length ? [h('h2', null, 'Laatst uitgevoerd'), done.map((v) => h('a', { class: 'card', href: `#bon/${v.id}` }, h('strong', null, L.fmtDayYear(v.date)), h('span', { class: 'muted' }, v.desc), who(v)))] : null,
      ]),
    ],
  };
}

/* ---------- Personeel ---------- */

function staffDialog(person) {
  const name = input(person?.name);
  const phone = input(person?.phone, { type: 'tel' });
  const used = new Set(L.listedStaff(state).map((p) => p.color));
  let color = person?.color || (L.STAFF_COLORS.find(([c]) => !used.has(c)) || L.STAFF_COLORS[0])[0];
  const swatches = L.STAFF_COLORS.map(([value, label]) => btn([dot({ color: value }), label], () => {
    color = value;
    swatches.forEach((b, i) => b.setAttribute('aria-pressed', String(L.STAFF_COLORS[i][0] === color)));
  }, 'status-chip person', { 'aria-pressed': String(value === color) }));
  const takeOff = 'Deze persoon verdwijnt uit het terugkerend onderhoud en de geplande werkbonnen. Op uitgevoerde werkbonnen blijft de naam staan.';
  let open;
  const extra = !person ? null : h('div', { class: 'row' },
    person.active
      ? btn('Op inactief zetten', () => { open.close(); confirmDialog(`${person.name} op inactief?`, takeOff, 'Op inactief zetten', () => update(() => { L.unassignStaff(state, person.id); person.active = false; })); })
      : btn('Terug actief maken', () => { open.close(); update(() => { person.active = true; }); }),
    btn('Verwijderen', () => { open.close(); confirmDialog(`${person.name} verwijderen?`, takeOff, 'Verwijderen', () => update(() => L.removeStaff(state, person.id)), true); }, 'btn danger'));
  open = dialog(person ? 'Medewerker bewerken' : 'Nieuwe medewerker', h('div', { class: 'stack' },
    field('Naam', name), field('Telefoon (optioneel)', phone),
    h('span', { class: 'label' }, 'Kleur in de planning'), h('div', { class: 'status-bar', role: 'group', 'aria-label': 'Kleur' }, swatches), extra), [
    {
      label: 'Bewaren', cls: 'btn primary', run() {
        const data = { name: name.value.trim(), phone: phone.value.trim(), color };
        if (!data.name) throw invalid(name, 'Vul een naam in.');
        update(() => {
          if (person) Object.assign(person, data);
          else state.staff.push({ id: L.newId('p'), ...data, active: true, removed: false });
          state.settings.welcomed = true;
        });
      },
    },
    { label: 'Annuleren' },
  ]);
}

function viewStaff() {
  ensureVisits(today);
  const people = L.listedStaff(state);
  const active = people.filter((p) => p.active);
  const whereToday = (p) => liveVisits().filter((v) => v.date === today && v.staff?.includes(p.id)).sort(byName)
    .map((v) => clientName(v.clientId)).join(', ');
  const personCard = (p) => card(
    h('strong', { class: 'who' }, h('span', null, dot(p), p.name)),
    p.phone ? h('span', { class: 'muted' }, p.phone) : null,
    p.active ? h('span', { class: 'muted' }, whereToday(p) ? `Vandaag: ${whereToday(p)}` : 'Vandaag niets gepland') : null,
    h('div', { class: 'row person-actions' },
      p.phone ? h('a', { class: 'btn', href: telHref(p.phone) }, 'Bellen') : null,
      p.active ? btn('Planning', () => { planStaff = p.id; go('planning'); }) : null,
      btn('Bewerken', () => staffDialog(p))));
  const inactive = people.filter((p) => !p.active);
  return {
    title: 'Personeel',
    kicker: `${active.length} actief`,
    nodes: [
      btn('+ Nieuwe medewerker', () => staffDialog(null), 'btn primary'),
      people.length ? null : muted('Werk je met anderen? Voeg ze hier toe en duid bij een werkbon aan wie ze doet. Werk je alleen, dan mag deze lijst leeg blijven.'),
      h('div', { class: 'cards' }, active.map(personCard)),
      inactive.length ? [h('h2', null, 'Inactief'), h('div', { class: 'cards' }, inactive.map(personCard))] : null,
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

/* ---------- signatures ---------- */

function svg(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function signatureImage(sig) {
  const el = svg('svg', { class: 'signature', viewBox: `0 0 ${L.SIGN_WIDTH} ${L.SIGN_HEIGHT}`, role: 'img', 'aria-label': `Handtekening van ${sig.name}` });
  for (const stroke of L.signatureStrokes(sig.path)) el.append(svg('polyline', { points: stroke.map((p) => p.join(',')).join(' ') }));
  return el;
}

/** A field to sign with a finger, pen or mouse. */
function signaturePad() {
  const canvas = h('canvas', { class: 'sign-pad', width: String(L.SIGN_WIDTH), height: String(L.SIGN_HEIGHT), 'aria-label': 'Teken hier' });
  const ctx = canvas.getContext('2d');
  Object.assign(ctx, { lineWidth: 4, lineCap: 'round', lineJoin: 'round', strokeStyle: '#17201a' });
  let strokes = [];
  let active = null;
  const point = (e) => {
    const box = canvas.getBoundingClientRect();
    const clamp = (n, max) => Math.round(Math.min(max, Math.max(0, n)));
    return [clamp(((e.clientX - box.left) / box.width) * canvas.width, canvas.width), clamp(((e.clientY - box.top) / box.height) * canvas.height, canvas.height)];
  };
  const line = (a, b) => {
    ctx.beginPath();
    ctx.moveTo(...a);
    ctx.lineTo(...b);
    ctx.stroke();
  };
  canvas.addEventListener('pointerdown', (e) => {
    // One finger at a time: a resting palm must not add lines.
    if (active !== null || e.button > 0) return;
    e.preventDefault();
    active = e.pointerId;
    canvas.setPointerCapture(e.pointerId);
    strokes.push([point(e)]);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerId !== active) return;
    const stroke = strokes.at(-1);
    const last = stroke.at(-1);
    const next = point(e);
    if (Math.hypot(next[0] - last[0], next[1] - last[1]) < 3) return;
    stroke.push(next);
    line(last, next);
  });
  const end = (e) => { if (e.pointerId === active) active = null; };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  const clear = () => {
    strokes = [];
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  return { node: h('div', { class: 'stack' }, canvas, btn('Opnieuw tekenen', clear, 'btn link')), strokes: () => strokes };
}

/** The client signs here. `of` is what they see now; `apply` stores it if that did not change meanwhile. */
function signDialog({ title, summary, name, of, current, apply }) {
  const who = input(name);
  const pad = signaturePad();
  dialog(title, h('div', { class: 'stack' },
    summary,
    field('Naam van wie tekent', who),
    h('span', { class: 'label' }, 'Handtekening'),
    pad.node), [
    {
      label: 'Akkoord en bewaren', cls: 'btn primary', run() {
        if (!who.value.trim()) throw invalid(who, 'Vul de naam in van wie tekent.');
        if (!L.isDrawn(pad.strokes())) throw invalid(pad.node, 'Zet eerst een handtekening in het vak.');
        if (current() !== of) throw new Error('De gegevens zijn ondertussen gewijzigd. Sluit dit venster en kijk ze opnieuw na.');
        update(() => apply({ name: who.value.trim(), date: today, path: L.signaturePath(pad.strokes()), of }));
        toast('Handtekening bewaard.');
      },
    },
    { label: 'Annuleren' },
  ]);
}

function signQuoteDialog(quote) {
  const doc = L.quoteText(state, quote);
  const id = quote.id;
  const find = () => state.quotes.find((q) => q.id === id);
  signDialog({
    title: 'Offerte ondertekenen',
    summary: card(
      h('strong', null, `${doc.title}${quote.title ? ` · ${quote.title}` : ''}`),
      doc.rows.map(([desc, qty, , amount]) => h('div', { class: 'between' }, h('span', null, `${desc} (${qty})`), h('span', null, amount))),
      doc.totals.map(([label, value], i) => h('div', { class: `between${i === doc.totals.length - 1 ? ' total' : ''}` }, h('span', null, label), h('span', null, value))),
      muted('Met je handtekening ga je akkoord met deze offerte.')),
    name: clientById(quote.clientId)?.contact || clientName(quote.clientId),
    of: L.quoteContent(quote),
    current: () => (find() ? L.quoteContent(find()) : ''),
    apply: (signature) => L.signQuote(find(), signature),
  });
}

function signVisitDialog(v) {
  const doc = L.werkbonText(state, v);
  const id = v.id;
  signDialog({
    title: 'Werkbon ondertekenen',
    summary: card(
      h('strong', null, `Werkbon ${L.fmtDayYear(v.date)}`),
      doc.rows.map(([desc, qty]) => h('div', { class: 'between' }, h('span', null, desc), h('span', null, qty))),
      muted('Met je handtekening bevestig je dat dit werk is uitgevoerd.')),
    name: clientById(v.clientId)?.contact || clientName(v.clientId),
    of: L.visitContent(v),
    current: () => (visitById(id) ? L.visitContent(visitById(id)) : ''),
    apply: (signature) => Object.assign(visitById(id), { signature, touched: true }),
  });
}

/**
 * The buttons of a document, all the same width: what you usually do next first, then the rest
 * of the everyday actions. Undoing and removing sit behind "Meer acties".
 */
function actionBlock(main, more = []) {
  const rest = [more].flat(Infinity).filter(Boolean);
  return h('div', { class: 'act no-print' }, main,
    rest.length ? h('details', { class: 'more-fields' }, h('summary', null, 'Meer acties'), rest) : null);
}

/** What is stored under a document: the signature that holds, or a warning for an outdated one. */
function signatureCard({ valid, stored }) {
  if (valid) return card(h('h2', null, 'Handtekening'), signatureImage(valid), muted(`${valid.name}, ${L.fmtDate(valid.date)}`));
  return stored ? h('div', { class: 'note warn' }, `Gewijzigd nadat ${stored.name} op ${L.fmtDate(stored.date)} tekende. Die handtekening telt niet meer en staat niet op de pdf.`) : null;
}

const signButton = ({ valid, stored, sign }) => (!valid && sign ? btn(stored ? 'Opnieuw laten tekenen' : 'Klant laten tekenen', sign) : null);

const wipeSignature = ({ valid, remove }) => (valid ? btn('Handtekening wissen',
  () => confirmDialog('Handtekening wissen?', `De handtekening van ${valid.name} verdwijnt.`, 'Wissen', () => update(remove), true)) : null);

const signedBadge = (valid, stored) => (valid ? badge('Getekend', 'ok') : stored ? badge('Opnieuw tekenen') : null);

/* ---------- reminders ---------- */

/**
 * A ready message for WhatsApp, text or mail. The app sends nothing itself: the gardener still presses send there.
 * `mark` notes the date on the offerte or invoice as soon as one of these is opened.
 */
function reminderDialog({ client, message, note, mark }) {
  const text = textarea(message.body, { rows: '10' });
  const phone = L.phoneInfo(client?.phone);
  const email = client?.email?.trim();
  let open;
  const done = () => {
    open.close();
    update(() => mark(today));
    toast('Genoteerd als herinnerd. Verstuur het bericht zelf in de app die opengaat.');
  };
  const link = (label, cls, href, attrs = {}) => h('a', {
    class: cls, href: href(), ...attrs,
    onclick: (e) => {
      if (inDemo()) { e.preventDefault(); return; }
      e.currentTarget.href = href();
      // After the browser has followed the link.
      setTimeout(done, 0);
    },
  }, label);
  const body = () => encodeURIComponent(text.value);
  const actions = [];
  if (phone?.mobile) {
    actions.push(link('WhatsApp', 'btn primary', () => `https://wa.me/${phone.number}?text=${body()}`, { target: '_blank', rel: 'noopener noreferrer' }));
    actions.push(link('Sms', 'btn', () => `sms:+${phone.number}?&body=${body()}`));
  }
  if (email) {
    actions.push(link('Mail', phone?.mobile ? 'btn' : 'btn primary', () => `mailto:${encodeURIComponent(email).replace('%40', '@')}?subject=${encodeURIComponent(message.subject)}&body=${body()}`));
  }
  let problem = null;
  if (!phone?.mobile) {
    if (!client?.phone?.trim()) problem = 'Deze klant heeft geen gsm-nummer.';
    else if (phone) problem = `${client.phone} is een vast nummer: daar kan geen WhatsApp of sms naartoe.`;
    else problem = `Het nummer "${client.phone}" kan ik niet lezen. Schrijf een buitenlands nummer met + en landcode.`;
    if (!email) problem += ' Vul op de klantfiche een gsm-nummer of e-mailadres in.';
  }
  open = dialog('Herinnering sturen', h('div', { class: 'stack' },
    note ? h('div', { class: 'note' }, note) : null,
    problem ? h('div', { class: 'note warn' }, problem) : muted(`Aan ${client.name}, ${client.phone}. Je verstuurt het bericht daarna zelf.`),
    field('Bericht', text),
    actions.length ? h('div', { class: 'row' }, actions) : null,
    btn('Tekst kopiëren', () => navigator.clipboard.writeText(text.value).then(() => toast('Gekopieerd.'), () => toast('Kopiëren lukt niet. Selecteer de tekst zelf.')), 'btn link')),
  [{ label: 'Sluiten' }]);
}

function remindQuote(quote) {
  let message;
  try {
    message = L.quoteReminder(state, quote, today);
  } catch (err) {
    toast(err.message);
    return;
  }
  const id = quote.id;
  reminderDialog({ client: clientById(quote.clientId), message, mark: (date) => L.markReminded(state.quotes.find((q) => q.id === id), date) });
}

function remindInvoice(inv) {
  const id = inv.id;
  reminderDialog({
    // The number and address as they are now, not as printed on the invoice.
    client: clientById(inv.client.id),
    message: L.invoiceReminder(inv),
    note: inv.proef ? 'Dit is een proeffactuur. Stuur ze niet naar een echte klant.' : null,
    mark: (date) => L.markReminded(state.invoices.find((i) => i.id === id), date),
  });
}

/** The reminder button of a document, with the last time and a way to undo that mark. */
const remindedText = (date) => (date ? muted(`Laatst herinnerd op ${L.fmtDate(date)}.`) : null);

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
    persist();
    go('concept');
  };
  if (state.draft) dialog('Concept vervangen?', h('p', null, `Er staat nog een niet-afgewerkte factuur klaar voor ${clientName(state.draft.clientId)}.`), [
    { label: 'Verder afwerken', cls: 'btn primary', run: () => { go('concept'); } },
    { label: 'Vervangen', cls: 'btn danger', run: make },
    { label: 'Annuleren' },
  ]);
  else make();
}

function finishVisit(v, workDate) {
  if (state.timer?.visitId === v.id) stopTimer();
  if (v.billing === 'hourly' && !v.minutes && !L.coveringQuote(state, v)) {
    persist();
    render();
    const hours = decimalInput(L.decStr(v.hours));
    dialog('Hoeveel uren heb je gewerkt?', h('div', { class: 'stack' }, field('Gewerkte uren', hours)), [
      {
        label: 'Bewaren', cls: 'btn primary', run() {
          const n = L.parseDecimal(hours.value);
          if (!(n > 0 && n <= 24)) throw invalid(hours, 'Vul de gewerkte uren in (bv. 3,5).');
          v.minutes = Math.round(n * 60);
          v.touched = true;
          finishVisit(v, workDate);
        },
      },
      { label: 'Annuleren' },
    ]);
    return;
  }
  if (!L.isDate(workDate)) { toast('Kies wanneer het werk is uitgevoerd.'); return; }
  update(() => {
    v.status = 'done';
    v.touched = true;
    // A note that was typed but not added yet goes along.
    if (v.noteDraft?.trim()) v.remarks = [v.remarks, v.noteDraft.trim()].filter(Boolean).join('\n');
    delete v.noteDraft;
    // Kept so that removing the date puts the werkbon back where it was planned.
    v.plannedDate = v.date;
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
  // Already under the invoice of its offerte.
  if (!L.isBillable(state, v)) { toast('Uitgevoerd. Dit werk staat al op een factuur.'); return; }
  const quote = L.coveringQuote(state, v);
  dialog('Werkbon is uitgevoerd', h('p', null, `${clientName(v.clientId)} – ${v.desc}`), [
    quote
      ? { label: 'Factuur van offerte maken', cls: 'btn primary', run: () => { invoiceQuote(quote); return false; } }
      : { label: 'Factuur maken', cls: 'btn primary', run: () => { billVisit(v); } },
    { label: 'Klant laten tekenen', run: () => { signVisitDialog(v); } },
    { label: 'Later factureren', run: () => { go('planning'); } },
  ]);
}

/** A werkbon closes once everything on it is on an invoice, charged or for nothing. */
function closeDialog(v) {
  const amount = L.euro(L.partsAmount(L.openParts(state, v)));
  dialog('Werkbon afsluiten', h('p', null, `Nog ${amount} excl. btw staat niet op een factuur. De werkbon sluit zodra alles op een factuur staat.`), [
    { label: 'Factuur maken', cls: 'btn primary', run: () => { billVisit(v); } },
    { label: 'Gratis op de factuur zetten', run: () => { startDraft(v.clientId, [v.id], null, L.makeFreeDraft(state, v.id, today)); } },
    { label: 'Annuleren' },
  ]);
}

/**
 * Internal notes, the same on a werkbon and a client. The notes are the lines of `item[key]`, so
 * older text, back-ups and synced devices keep working.
 */
function notesCard({ item, key, save, locked = false, placeholder = 'Nieuwe notitie' }) {
  const notes = (item[key] || '').split('\n').map((x) => x.trim()).filter(Boolean);
  const setNotes = (list) => { item[key] = list.join('\n'); save(); render(); };
  // What is typed but not yet added is kept, so a redraw or closing the app does not lose it.
  const newNote = input(item.noteDraft || '', { 'aria-label': 'Nieuwe notitie', placeholder, oninput: (e) => { item.noteDraft = e.target.value; save(); } });
  const addNote = () => {
    const text = newNote.value.trim();
    if (!text) return;
    delete item.noteDraft;
    setNotes([...notes, text]);
  };
  newNote.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addNote(); } });
  const editNote = (i) => {
    const text = input(notes[i]);
    dialog('Notitie bewerken', field('Notitie', text), [
      {
        label: 'Bewaren', cls: 'btn primary', run() {
          if (!text.value.trim()) throw invalid(text, 'Vul de notitie in, of verwijder ze met het kruisje.');
          setNotes(notes.map((x, n) => (n === i ? text.value.trim() : x)));
        },
      },
      { label: 'Annuleren' },
    ]);
  };
  return card(
    h('h2', null, 'Notities (intern)'),
    notes.map((text, i) => h('div', { class: 'item note-line' },
      h('span', { class: 'grow' }, text),
      locked ? null : btn('✎', () => editNote(i), 'btn step', { 'aria-label': `Notitie bewerken: ${text}` }),
      locked ? null : btn('×', () => confirmDialog('Notitie verwijderen?', text, 'Verwijderen', () => setNotes(notes.filter((x, n) => n !== i)), true), 'btn step del', { 'aria-label': `Notitie verwijderen: ${text}` }))),
    locked && !notes.length ? muted('Geen notities.') : null,
    locked ? null : h('div', { class: 'item' }, newNote, btn('Toevoegen', addNote)));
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
    h('div', { class: 'between' }, h('h2', null, 'Gewerkte uren'), h('span', { class: 'muted' }, `${L.decStr(v.hours)} u gepland`)),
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

  const crewPicker = locked ? null : staffPicker(v.staff, (ids) => change(() => { v.staff = ids; }));
  const crew = locked
    ? (L.staffOn(state, v).length ? card(h('h2', null, 'Uitgevoerd door'), who(v)) : null)
    : crewPicker && card(crewPicker.node, v.staff?.length > 1
      ? muted('Uren tellen één keer, ook met twee.') : null);

  const newCheck = input('', { 'aria-label': 'Nieuw punt', placeholder: 'Nieuw punt' });
  const addCheck = () => {
    if (newCheck.value.trim()) change(() => v.checklist.push({ text: newCheck.value.trim(), done: false }));
  };
  newCheck.addEventListener('keydown', (e) => { if (e.key === 'Enter') addCheck(); });
  const checks = locked && !v.checklist.length ? null : card(
    h('h2', null, 'Takenlijst'),
    v.checklist.map((c, i) => h('div', { class: 'item' },
      btn(c.text, () => change(() => { c.done = !c.done; }), `chip tick grow${c.done ? ' on' : ''}`, { 'aria-pressed': String(c.done), disabled: locked }),
      locked ? null : btn('×', () => change(() => v.checklist.splice(i, 1)), 'btn step del', { 'aria-label': `${c.text} verwijderen` }))),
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
          if (!name.value.trim()) throw invalid(name, 'Vul een omschrijving in.');
          if (!(n > 0)) throw invalid(qty, 'Vul een aantal in.');
          if (Number.isNaN(cents)) throw invalid(price, 'Vul een geldige prijs in.');
          addMaterial({ name: name.value.trim(), unit: unit.value.trim(), qty: n, priceCents: cents });
        },
      },
      { label: 'Annuleren' },
    ]);
  };
  const materials = locked && !v.materials.length ? null : card(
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
    locked ? null : [
      catalogue.length
        ? h('div', { class: 'item' }, picker, btn('Toevoegen', () => {
          const m = catalogue.find((x) => x.id === picker.value);
          if (m) addMaterial({ name: m.name, unit: m.unit, priceCents: priceFor(m), qty: 1 });
        }))
        : muted('Vul bij Materiaal een prijs in, dan kan je het hier kiezen.'),
      btn('+ Vrije lijn', freeLine),
    ]);

  const photoBlock = (kind, label) => locked && !v.photos[kind].length ? null : h('div', { class: 'photos' },
    h('h3', null, label),
    v.photos[kind].map((pid, i) => h('figure', null,
      storedImage(pid, `${label} ${i + 1}`),
      locked ? null : btn('Verwijder', () => confirmDialog('Foto verwijderen?', 'De foto is daarna weg.', 'Verwijderen', async () => {
        v.photos[kind] = v.photos[kind].filter((x) => x !== pid);
        if (await persist()) await db.deletePhotos([pid]);
        render();
      }, true), 'btn link'))),
    locked ? null : fileButton(`+ Foto ${label.toLowerCase()}`, { accept: 'image/*', capture: 'environment' }, async (file) => {
      if (inDemo()) return;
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

  const noteList = locked && !v.remarks?.trim() ? null : notesCard({ item: v, key: 'remarks', save: touch, locked });

  const sum = L.totals(L.visitParts(state, v), state.settings.vatMode);
  const invoices = L.visitInvoices(state, v);
  const open = locked ? L.openParts(state, v) : [];
  const quote = L.quoteOfVisit(state, v);
  const covering = L.coveringQuote(state, v);
  const summary = covering ? card(
    h('p', null, `Zit in de prijs van offerte ${covering.number}. Wat hier staat, wordt niet apart aangerekend.`)) : card(
    muted(v.billing === 'hourly' ? `Uurtarief ${L.euro(L.visitPrice(state, v))}` : `Vaste prijs ${L.euro(L.visitPrice(state, v))} per werkbon`),
    h('div', { class: 'between' }, h('span', null, 'Excl. btw'), h('span', null, L.euro(sum.subtotalCents))),
    h('div', { class: 'between' }, h('span', null, `Btw ${sum.rate}%`), h('span', null, L.euro(sum.vatCents))),
    h('div', { class: 'between total' }, h('span', null, 'Totaal'), h('span', null, L.euro(sum.totalCents))));
  const rest = invoices.length && open.length ? card(
    h('h2', null, 'Nog te factureren'),
    open.map((p) => h('div', { class: 'between' }, h('span', null, `${L.decStr(p.qty)} ${p.unit} · ${p.desc}`), h('span', null, L.euro(L.lineAmount(p.qty, p.priceCents))))),
    h('div', { class: 'between total' }, h('span', null, 'Excl. btw'), h('span', null, L.euro(L.partsAmount(open))))) : null;
  const signature = { valid: L.visitSignature(v), stored: v.signature, sign: () => signVisitDialog(v), remove: () => { delete v.signature; } };
  const unlink = covering ? btn('Loskoppelen van offerte', () => update(() => L.linkQuote(state, v, null))) : null;
  // The date is what says the work is done: filled in is uitgevoerd, removed is not.
  const setDone = (date) => {
    if (!date) {
      if (locked) update(() => { v.status = 'open'; v.invoiceId = null; v.date = v.plannedDate || v.date; v.touched = true; delete v.plannedDate; delete v.workDate; });
    } else if (!L.isDate(date) || date > today) {
      toast('Kies vandaag of een dag in het verleden.');
      render();
    } else if (!locked) finishVisit(v, date);
    else if (date !== v.date) update(() => { v.date = date; v.touched = true; });
  };
  const planned = locked ? v.plannedDate || v.date : v.date;
  const dates = card(
    dateField('Datum planning', planned, (date) => {
      if (L.isDate(date) && date !== v.date) moveTo(v, date);
      else if (!date) render();
    }, null, null, { disabled: locked }),
    dateField('Datum uitgevoerd', locked ? v.date : '', setDone,
      !locked ? btn('Vandaag uitgevoerd', () => setDone(today))
        : invoices.length ? null : btn('×', () => setDone(''), 'btn step del', { 'aria-label': 'Datum uitgevoerd wissen' }),
      locked && invoices.length ? 'Ligt vast: dit werk staat op een factuur.' : null,
      { max: today, disabled: invoices.length > 0 }));
  // A released proef invoice can still be looked up.
  const released = !invoices.length && state.invoices.find((i) => i.id === v.invoiceId);
  return {
    title: clientName(v.clientId),
    kicker: `Werkbon · ${locked ? 'uitgevoerd' : 'gepland'} · ${v.desc} · ${L.fmtDayYear(v.date)}`,
    nodes: [
      backLink(bonFrom, bonFrom === 'planning' ? 'Planning' : 'Werkbonnen'),
      chain([
        quote ? [`offerte/${quote.id}`, `Offerte ${quote.number}`] : [null, 'Zonder offerte', 'none'],
        [null, 'Deze werkbon'],
        ...(invoices.length ? invoices.map((i) => [`factuur/${i.id}`, `Factuur ${i.number}`]) : [[null, 'Nog geen factuur', 'none']]),
      ]),
      invoices.length || covering ? null : L.billableQuotes(state, v.clientId).map((q) => h('div', { class: 'note' },
        h('span', null, `Deze klant gaf akkoord op offerte ${q.number}${q.title ? ` (${q.title})` : ''}. Hoort dit werk daarbij, koppel de werkbon dan, zodat het niet dubbel aangerekend wordt.`),
        btn('Koppel aan deze offerte', () => update(() => L.linkQuote(state, v, q.id))))),
      columns([
      client?.notes ? h('div', { class: 'note pre' }, client.notes) : null,
      client && address(client) ? h('p', null, address(client)) : null,
      client ? h('div', { class: 'row' },
        address(client) ? routeLink(address(client)) : null,
        client.phone ? h('a', { class: 'btn', href: telHref(client.phone) }, 'Bellen') : null,
        h('a', { class: 'btn', href: `#klant/${client.id}` }, 'Klantfiche')) : null,
      dates, time, crew, checks, materials,
      ], [
      locked && !v.photos.before.length && !v.photos.after.length ? null : card(h('h2', null, "Foto's"), photoBlock('before', 'Voor'), photoBlock('after', 'Na')),
      noteList,
      summary,
      rest,
      locked ? signatureCard(signature)
        : v.signature ? h('div', { class: 'note warn' }, `${v.signature.name} tekende deze werkbon op ${L.fmtDate(v.signature.date)}. Wijzig je iets aan het werk, dan telt die handtekening niet meer.`) : null,
      locked && !open.length ? h('div', { class: 'note' }, 'Afgesloten: alles staat op een factuur.') : null,
      !locked ? actionBlock(btn('Vandaag uitgevoerd', () => setDone(today), 'btn primary big-action'), [
        btn('Werkbon aanpassen', () => jobDialog({ visit: v })),
        unlink,
        btn('Werkbon verwijderen', () => removeVisit(v, () => go(bonFrom)), 'btn danger'),
      ]) : actionBlock([
        covering ? btn('Factuur van offerte maken', () => invoiceQuote(covering), 'btn primary big-action')
          : open.length ? btn(invoices.length ? 'Factuur maken voor de rest' : 'Factuur maken', () => billVisit(v), 'btn primary big-action') : null,
        released ? h('a', { class: 'btn', href: `#factuur/${released.id}` }, 'Bekijk de factuur') : null,
        btn('Werkbon als pdf', () => go(`bonblad/${v.id}`)),
        signButton(signature),
      ], [
        !covering && open.length ? btn('Afsluiten', () => closeDialog(v)) : null,
        // Once something is invoiced the werkbon stays as it is.
        wipeSignature(signature),
        unlink,
        invoices.length ? null : btn('Werkbon verwijderen', () => removeVisit(v, () => go(bonFrom)), 'btn danger'),
      ]),
      ]),
    ],
  };
}

/** The printable werkbon of finished work, with the signature if there is one. */
function viewWorkOrderPaper(id) {
  const v = visitById(id);
  if (!v || v.status !== 'done') return notFound('werkbonnen');
  const doc = L.werkbonText(state, v);
  const signature = { valid: L.visitSignature(v), stored: v.signature, sign: () => signVisitDialog(v), remove: () => { delete v.signature; } };
  return {
    title: clientName(v.clientId),
    kicker: `Werkbon · ${L.fmtDayYear(v.date)}`,
    docTitle: `Werkbon ${v.date} ${clientName(v.clientId)}`,
    nodes: [
      backLink(`bon/${v.id}`, 'Werkbon'),
      h('div', { class: 'stack no-print' },
        signatureCard(signature),
        actionBlock([pdfActions(doc, state.settings.logoId), signButton(signature)], wipeSignature(signature))),
      paper(doc, state.settings.logoId),
    ],
  };
}

/* ---------- follow-up lists: offertes, werkbonnen, facturen ---------- */

const INVOICE_BADGES = { paid: ['Betaald', 'ok'], overdue: ['Vervallen', 'warn'], open: ['Niet betaald'] };
const invoiceStatus = (inv) => badge(...INVOICE_BADGES[L.invoiceStatusKey(inv, today)]);

const DONE_SHOWN = 10;

const STEPS = [['offertes', 'Offertes'], ['werkbonnen', 'Werkbonnen'], ['facturen', 'Facturen']];

/** The three steps a job goes through; picks which one is listed. */
function flow(current) {
  return h('div', { class: 'flow', role: 'navigation', 'aria-label': 'Stappen' },
    STEPS.map(([route, label], i) => [
      i ? h('span', { 'aria-hidden': 'true' }, '→') : null,
      h('a', { href: `#${route}`, 'aria-current': current === route ? 'step' : null }, label),
    ]));
}

/** The previous and next document of one job. A step without route is the page itself. */
function chain(steps) {
  const found = steps.filter(Boolean);
  if (found.length < 2) return null;
  return h('p', { class: 'chain no-print' }, found.map(([route, label, kind], i) => [
    i ? h('span', { 'aria-hidden': 'true' }, '→') : null,
    route ? h('a', { href: `#${route}` }, label) : h(kind === 'none' ? 'span' : 'strong', { class: kind === 'none' ? 'muted' : null }, label),
  ]));
}

/**
 * One document in a list, the same for all three.
 * { href, title, sub, amount, badges, links: [[route, label]], action: [label, run], remind: run }
 */
function docRow({ href, title, sub, amount, badges, links = [], action, remind }) {
  return h('div', { class: 'doc' },
    h('a', { class: 'doc-main', href: `#${href}` }, h('strong', null, title), h('span', { class: 'muted' }, sub)),
    h('span', { class: 'doc-amount' }, amount),
    h('span', { class: 'doc-badges' }, badges),
    links.length ? h('span', { class: 'doc-links' }, links.map(([route, label]) => h('a', { href: `#${route}` }, label))) : null,
    action || remind ? h('span', { class: 'doc-actions' },
      remind ? btn('Herinner', remind, 'btn') : null,
      action ? btn(action[0], action[1], 'btn') : null) : null);
}

/** Only clients with something to follow up. */
function clientFilter() {
  const ids = new Set([...state.quotes, ...liveVisits()].map((x) => x.clientId).concat(state.invoices.map((i) => i.client.id)));
  const found = state.clients.filter((c) => ids.has(c.id)).sort((a, b) => a.name.localeCompare(b.name, 'nl'));
  if (!found.some((c) => c.id === followClient)) followClient = '';
  return select([['', 'Alle klanten'], ...found.map((c) => [c.id, c.name])], followClient,
    { class: 'client-filter', 'aria-label': 'Filter op klant', onchange: (e) => { followClient = e.target.value; render(); } });
}

/** One status as a column of the board. A finished one is folded until it is tapped. */
function statusColumn(view, g) {
  const id = `${view}/${g.key}`;
  const title = `${g.title} (${g.rows.length})`;
  if (g.done && !openColumns.has(id)) {
    return h('section', { class: 'column done folded', 'aria-label': g.title },
      btn(title, () => { openColumns.add(id); render(); }, 'btn fold', { 'aria-expanded': 'false' }));
  }
  const cut = g.done && !showAll.has(id);
  return h('section', { class: `column${g.done ? ' done' : ''}`, 'aria-label': g.title },
    h('h2', null, title),
    g.done ? btn('Samenvouwen', () => { openColumns.delete(id); render(); }, 'btn link', { 'aria-expanded': 'true' }) : null,
    g.rows.length ? h('div', { class: 'docs' }, (cut ? g.rows.slice(0, DONE_SHOWN) : g.rows).map(docRow)) : muted('Niets.'),
    g.done && g.rows.length > DONE_SHOWN
      ? btn(cut ? 'Toon alle' : 'Toon minder', () => { if (cut) showAll.add(id); else showAll.delete(id); render(); }, 'btn link')
      : null);
}

/**
 * One step of Opvolging, sorted by status: what still needs work on top, finished at the bottom.
 * groups: [{ key, title, rows, done }]; rows are docRow objects with a clientId.
 */
function followUp({ view, create, groups, empty, extra = [] }) {
  const filter = clientFilter();
  const mine = groups.map((g) => ({ ...g, rows: followClient ? g.rows.filter((r) => r.clientId === followClient) : g.rows }));
  const chosen = mine.some((g) => g.key === stepFilter[view]) ? stepFilter[view] : 'all';
  const total = mine.reduce((n, g) => n + g.rows.length, 0);
  const chip = (key, label, count) => btn(`${label} (${count})`, () => { stepFilter[view] = key; render(); }, 'status-chip',
    { 'aria-pressed': String(chosen === key) });
  const shown = mine.filter((g) => (chosen === 'all' ? g.rows.length : g.key === chosen));
  const list = shown.map((g) => {
    const id = `${view}/${g.key}`;
    const cut = g.done && chosen === 'all' && !showAll.has(id);
    return h('section', { class: `group${g.done ? ' done' : ''}` },
      h('h2', null, `${g.title} (${g.rows.length})`),
      g.rows.length ? h('div', { class: 'docs' }, (cut ? g.rows.slice(0, DONE_SHOWN) : g.rows).map(docRow)) : muted('Niets met deze status.'),
      g.done && chosen === 'all' && g.rows.length > DONE_SHOWN
        ? btn(cut ? 'Toon alle' : 'Toon minder', () => { if (cut) showAll.add(id); else showAll.delete(id); render(); }, 'btn link')
        : null);
  });
  // On a wide screen a board with one column per status; on a phone the list with a status filter.
  const body = wide.matches
    ? [...extra, h('div', { class: 'board' }, mine.map((g) => statusColumn(view, g))), total ? null : muted(followClient ? 'Niets voor deze klant.' : empty)]
    : [
      total ? h('div', { class: 'status-bar', role: 'group', 'aria-label': 'Filter op status' },
        chip('all', 'Alle', total), mine.filter((g) => g.rows.length || chosen === g.key).map((g) => chip(g.key, g.short || g.title, g.rows.length))) : null,
      ...extra,
      h('div', { class: 'stack groups' }, list.length ? list : muted(followClient ? 'Niets voor deze klant.' : empty)),
    ];
  return [
    flow(view),
    draftNote(),
    h('div', { class: 'toolbar' }, create, filter),
    ...body,
    demo || state.quotes.length || state.invoices.length ? null : btn('Voorbeeld met elke status bekijken', startDemo, 'btn link'),
  ];
}

function manualInvoice() {
  const clients = activeClients();
  if (!clients.length) { quickClient(manualInvoice); return; }
  const client = select(clients.map((c) => [c.id, c.name]), followClient || clients[0].id);
  dialog('Losse factuur', h('div', { class: 'stack' }, clientField(client)), [
    { label: 'Verder', cls: 'btn primary', run: () => { startDraft(client.value, []); } },
    { label: 'Annuleren' },
  ]);
}

const partlyBilled = (v) => L.visitInvoices(state, v).length > 0;

/** Invoices one werkbon; other open ones of the same client can go on the same invoice. */
function billVisit(v) {
  const same = L.billableVisits(state).filter((x) => x.clientId === v.clientId && !L.coveringQuote(state, x));
  if (same.length < 2) { startDraft(v.clientId, [v.id]); return; }
  const boxes = same.map((x) => [x, h('input', { type: 'checkbox', checked: true })]);
  dialog('Factuur maken', h('div', { class: 'stack' },
    h('p', null, `${clientName(v.clientId)} heeft meer werkbonnen die nog te factureren zijn. Wat komt op deze factuur?`),
    boxes.map(([x, box]) => h('label', { class: 'check' }, box, h('span', null,
      `${L.fmtDay(x.date)} · ${x.desc} · ${L.euro(L.partsAmount(L.openParts(state, x)))} excl. btw`)))), [
    {
      label: 'Verder', cls: 'btn primary', run() {
        const ids = boxes.filter(([, box]) => box.checked).map(([x]) => x.id);
        if (!ids.length) throw new Error('Vink minstens één werkbon aan.');
        startDraft(v.clientId, ids);
      },
    },
    { label: 'Annuleren' },
  ]);
}

const draftNote = () => (state.draft ? h('a', { class: 'note', href: '#concept' }, `Concept voor ${clientName(state.draft.clientId)}: verder afwerken`) : null);

const sentence = (...parts) => parts.filter(Boolean).join(' · ');

function visitRow(v) {
  const quote = L.quoteOfVisit(state, v);
  const covering = L.coveringQuote(state, v);
  const invoices = L.visitInvoices(state, v);
  const done = v.status === 'done';
  const billable = done && L.isBillable(state, v);
  let status;
  if (state.timer?.visitId === v.id) status = badge('Klok loopt', 'ok');
  else if (!done) status = v.date < today ? badge('Te laat', 'warn') : v.date > today ? badge('Gepland') : null;
  else if (billable) status = badge(invoices.length ? 'Deels gefactureerd' : 'Te factureren');
  else status = badge('Afgesloten', 'ok');
  let amount = '';
  if (billable && !covering) amount = `${L.euro(L.partsAmount(L.openParts(state, v)))} excl.`;
  else if (covering) amount = 'in offerte';
  return {
    clientId: v.clientId,
    href: `bon/${v.id}`,
    title: clientName(v.clientId),
    sub: sentence(L.fmtDayYear(v.date), v.desc, whoText(v)),
    amount,
    badges: [status, done ? signedBadge(L.visitSignature(v), v.signature) : null],
    links: [
      ...(quote ? [[`offerte/${quote.id}`, quote.number]] : []),
      ...invoices.map((i) => [`factuur/${i.id}`, i.number]),
    ],
    action: !billable ? null : covering ? ['Factuur van offerte', () => invoiceQuote(covering)] : ['Factuur maken', () => billVisit(v)],
  };
}

function viewWorkOrders() {
  // Work for an offerte shows as soon as it is planned, so the link is visible.
  const todo = liveVisits().filter((v) => v.status === 'open' && (v.date <= today || state.timer?.visitId === v.id || v.quoteId))
    .sort((a, b) => a.date.localeCompare(b.date) || byName(a, b));
  const billable = L.billableVisits(state);
  const closed = liveVisits().filter((v) => v.status === 'done' && !L.isBillable(state, v))
    .sort((a, b) => b.date.localeCompare(a.date));
  return {
    title: 'Opvolging',
    nodes: followUp({
      view: 'werkbonnen',
      create: btn('+ Werkbon', () => newWorkorder({ clientId: followClient || undefined }), 'btn primary'),
      empty: 'Nog geen werkbonnen. Latere werkbonnen staan bij Planning.',
      groups: [
        { key: 'open', title: 'Nog niet volledig uitgevoerd', short: 'Uit te voeren', rows: todo.map(visitRow) },
        { key: 'done', title: 'Uitgevoerd', rows: billable.filter((v) => !partlyBilled(v)).map(visitRow) },
        { key: 'partial', title: 'Deels gefactureerd', rows: billable.filter(partlyBilled).map(visitRow) },
        { key: 'closed', title: 'Afgesloten', rows: closed.map(visitRow), done: true },
      ],
    }),
  };
}

function setInvoiceSent(inv, sent) {
  update(() => { inv.sent = sent ? today : null; });
}

function invoiceRow(i) {
  const quote = state.quotes.find((q) => q.id === i.quoteId);
  const step = L.invoiceStep(i, today);
  const origin = [
    ...(quote ? [[`offerte/${quote.id}`, quote.number]] : []),
    ...invoiceVisits(i).map((v) => [`bon/${v.id}`, `Werkbon ${L.fmtDay(v.date)}`]),
  ];
  return {
    clientId: i.client.id,
    href: `factuur/${i.id}`,
    title: i.client.name,
    sub: sentence(i.number, L.fmtDate(i.date), i.paid ? null : `vervalt ${L.fmtDate(i.dueDate)}`, i.deposit ? `voorschot ${L.decStr(i.deposit)}%` : null, origin.length ? null : 'losse factuur',
      !i.paid && i.reminded ? `herinnerd ${L.fmtDate(i.reminded)}` : null),
    remind: step === 'overdue' ? () => remindInvoice(i) : null,
    amount: L.euro(i.totalCents),
    badges: [invoiceStatus(i), i.proef ? badge('Proef') : null],
    links: origin,
    action: step === 'paid' ? null : step === 'unsent' ? ['Markeer als doorgestuurd', () => setInvoiceSent(i, true)] : ['Markeer als betaald', () => {
      update(() => { i.paid = today; });
      toast(`${i.number} staat op betaald. Vergissing? Open de factuur.`);
    }],
  };
}

/** The werkbonnen behind an invoice. */
function invoiceVisits(inv) {
  const quote = state.quotes.find((q) => q.id === inv.quoteId);
  const ids = new Set([...inv.visitIds, ...(quote && quote.invoiceId === inv.id ? L.visitsOfQuote(state, quote).map((v) => v.id) : [])]);
  return liveVisits().filter((v) => ids.has(v.id));
}

function viewInvoices() {
  const mine = (x) => !followClient || x.clientId === followClient;
  const billable = L.billableVisits(state).filter((v) => !L.coveringQuote(state, v) && mine(v)).length;
  const quotes = L.billableQuotes(state).filter(mine).length;
  const newest = [...state.invoices].reverse();
  const open = newest.filter((i) => !i.paid && !i.proef).reduce((t, i) => t + i.totalCents, 0);
  // Unpaid ones by due date, the oldest first.
  const rows = (step) => {
    const found = newest.filter((i) => L.invoiceStep(i, today) === step);
    if (step !== 'paid') found.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    return found.map(invoiceRow);
  };
  return {
    title: 'Opvolging',
    kicker: state.settings.proef ? 'Facturen · proefmodus: nog niet geldig' : `Facturen · openstaand ${L.euro(open)}`,
    nodes: followUp({
      view: 'facturen',
      create: btn('+ Losse factuur', manualInvoice, 'btn primary'),
      empty: 'Nog geen facturen.',
      extra: [
        billable ? h('a', { class: 'pending', href: '#werkbonnen' }, `${billable === 1 ? '1 werkbon' : `${billable} werkbonnen`} nog te factureren`) : null,
        quotes ? h('a', { class: 'pending', href: '#offertes' }, `${quotes === 1 ? '1 offerte met akkoord' : `${quotes} offertes met akkoord`} nog te factureren`) : null,
      ],
      groups: [
        { key: 'overdue', title: 'Vervallen, niet betaald', short: 'Vervallen', rows: rows('overdue') },
        { key: 'unsent', title: 'Nog niet doorgestuurd', rows: rows('unsent') },
        { key: 'sent', title: 'Doorgestuurd, nog niet vervallen', short: 'Doorgestuurd', rows: rows('sent') },
        { key: 'paid', title: 'Betaald', rows: rows('paid'), done: true },
      ],
    }),
  };
}

function peppolWarning(vat) {
  return vat?.trim() ? h('div', { class: 'note warn no-print' },
    'Deze klant heeft een btw-nummer. Sinds 2026 moeten facturen tussen btw-plichtige ondernemingen via Peppol verstuurd worden. Dat kan deze app niet: verstuur deze factuur via Odoo of andere Peppol-software.') : null;
}

/** Line cards with live amounts and totals. `list()` is looked up again on every keystroke. */
function lineEditor(list, vatMode, onInput, total = (valid) => L.totals(valid, vatMode), removeLabel = null) {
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
    const t = total(valid);
    sums.replaceChildren(
      ...(t.deducted?.length ? [
        h('div', { class: 'between' }, h('span', null, 'Werk, excl. btw'), h('span', null, L.euro(t.gross.subtotalCents))),
        ...t.deducted.map((d) => h('div', { class: 'between' }, h('span', null, `Voorschot ${d.number}`), h('span', null, L.euro(-d.subtotalCents)))),
      ] : []),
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
      h('div', { class: 'between' }, amounts[i], btn(removeLabel && l.visitId ? removeLabel : 'Lijn verwijderen', () => update(() => list().splice(i, 1)), removeLabel && l.visitId ? 'btn link' : 'btn danger')));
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
          if (!(n > 0)) throw invalid(qty, 'Vul een aantal in.');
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

function compareCard(draft, found) {
  const qty = (n, unit) => `${L.decStr(n)} ${unit}`;
  return card(
    h('h2', null, 'Offerte en werkbonnen'),
    found.rows.map((r) => h('div', { class: 'compare' },
      h('strong', null, r.name),
      h('span', null, `Offerte: ${r.offered === null ? 'niet apart vermeld' : qty(r.offered, r.unit)}`),
      h('span', null, `Werkbonnen: ${qty(r.worked, r.unit)}`),
      h('span', null, `Op deze factuur: ${r.offered === null && !r.charged ? 'zit in de offerteprijs' : qty(r.charged, r.unit)}`),
      L.canTakeWorked(r) ? btn(r.offered === null ? `${qty(r.worked, r.unit)} extra aanrekenen` : `${qty(r.worked, r.unit)} aanrekenen`,
        () => update(() => L.takeWorked(state, draft, r)), 'btn', { 'aria-label': `${qty(r.worked, r.unit)} ${r.name} aanrekenen` }) : null)),
    found.team ? muted('Werkten er meer mensen samen, dan staat die tijd maar één keer op de werkbon.') : null,
    found.untimed ? muted(`Op ${found.untimed === 1 ? '1 werkbon' : `${found.untimed} werkbonnen`} staan geen uren.`) : null,
    found.open ? muted(`${found.open === 1 ? '1 werkbon is' : `${found.open} werkbonnen zijn`} nog niet uitgevoerd en niet meegeteld.`) : null);
}

/** Asks how much of an approved offerte to invoice up front. */
function depositDialog(quote) {
  const before = L.depositPercent(state, quote);
  const percent = decimalInput(before ? '' : '30');
  const amount = h('p', { class: 'muted' });
  const show = () => {
    const n = L.parseDecimal(percent.value);
    const total = L.totals(L.parseLines(quote.lines), quote.vatMode).totalCents;
    amount.textContent = n > 0 && n < 100 ? `Ongeveer ${L.euro(L.roundHalf((total * n) / 100))} van ${L.euro(total)}, btw inbegrepen.` : '';
  };
  percent.addEventListener('input', show);
  show();
  dialog('Voorschot vragen', h('div', { class: 'stack' },
    before ? muted(`Al gevraagd: ${L.decStr(before)}%.`) : null,
    field('Percentage van de offerte', percent), amount), [
    { label: 'Verder', cls: 'btn primary', run: () => { startDraft(quote.clientId, [], quote.id, L.makeDepositDraft(state, quote.id, L.parseDecimal(percent.value), today)); } },
    { label: 'Annuleren' },
  ]);
}

/** Only what an invoice cannot do without and is still empty. */
function companyDialog(next) {
  const labels = new Map(COMPANY_FIELDS.map(([key, label]) => [key, label]));
  const missing = L.missingCompanyFields(state.settings.company).map((key) => [key, input('')]);
  dialog('Eerst je eigen gegevens', h('div', { class: 'stack' },
    h('p', null, 'Die staan op elke factuur. Je vult ze maar één keer in.'),
    missing.map(([key, el]) => { const box = field(labels.get(key), el); watchCompanyField(key, el, box); return box; })), [
    {
      label: 'Bewaren en verder', cls: 'btn primary', run() {
        for (const [key, el] of missing) if (!el.value.trim()) throw invalid(el, `Vul ${labels.get(key)} in.`);
        for (const [key, el] of missing) state.settings.company[key] = el.value.trim();
        persist();
        renderBrand();
        next();
      },
    },
    { label: 'Annuleren' },
  ]);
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
  const quote = state.quotes.find((q) => q.id === draft.quoteId);
  // What the werkbonnen say next to what the offerte said, and a warning when the price goes up.
  const compareBox = h('div', { class: 'stack' });
  const aboveBox = h('div', { class: 'stack' });
  const showCompare = () => {
    const found = L.compareQuote(state, draft);
    compareBox.replaceChildren(...(found?.rows.length ? [compareCard(draft, found)] : []));
    const above = L.aboveQuote(state, draft);
    aboveBox.replaceChildren(...(above ? [h('div', { class: 'note warn' }, `${L.euro(above)} excl. btw meer dan de offerte. Reken meerwerk alleen aan als de klant ermee akkoord ging.`)] : []));
  };
  const { cards: lines, sums } = lineEditor(() => draft.lines, draft.vatMode,
    fromVisits ? showRest : quote ? showCompare : null,
    (valid) => L.draftTotals(state, draft, valid), fromVisits ? 'Later factureren' : null);
  showRest();
  showCompare();
  const bind = (obj, key) => ({ oninput: (e) => { obj[key] = e.target.value; persist(); } });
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
    if (L.missingCompanyFields(state.settings.company).length) { companyDialog(finalise); return; }
    confirmDialog('Factuur definitief maken?', [
      number ? `De factuur krijgt nummer ${number}.` : '',
      'Daarna kan je ze niet meer wijzigen of verwijderen.',
      ...(state.settings.company.example ? [] : ['iban', 'vat'].map((key) => L.companyHint(key, state.settings.company[key]))),
    ].filter(Boolean).join(' '), 'Definitief maken', async () => {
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
  const deposits = quote && !draft.deposit ? L.depositsOfQuote(state, quote) : [];
  const unpaid = deposits.filter((i) => !i.paid);
  const locked = L.lockedVatMode(state, draft);
  return {
    title: draft.deposit ? 'Voorschotfactuur' : 'Conceptfactuur',
    kicker: clientName(draft.clientId),
    nodes: [
      backLink('facturen', 'Facturen'),
      state.settings.proef ? h('div', { class: 'note' }, 'Proefmodus: deze factuur krijgt het stempel PROEF en is niet geldig.') : null,
      peppolWarning(client?.vat),
      unpaid.length ? h('div', { class: 'note warn' }, `Voorschot ${unpaid.map((i) => i.number).join(', ')} staat nog niet als betaald. Het wordt hier wel afgetrokken, dus volg die factuur apart op.`) : null,
      draft.deposit && quote ? h('div', { class: 'note' }, `Voorschot op offerte ${quote.number}. Bij de slotfactuur gaat dit bedrag er vanzelf weer af.`) : null,
      quote && !draft.deposit ? h('div', { class: 'note' }, `Volgens offerte ${quote.number}. De lijnen en prijzen komen uit de offerte; voeg alleen extra werk toe.${draft.visitIds.length ? ` ${draft.visitIds.length === 1 ? '1 werkbon valt' : `${draft.visitIds.length} werkbonnen vallen`} hieronder en ${draft.visitIds.length === 1 ? 'wordt' : 'worden'} niet apart aangerekend.` : ''}`) : null,
      other.map((q) => h('div', { class: 'note warn' },
        h('span', null, `Deze klant heeft een goedgekeurde offerte (${q.number}${q.title ? `, ${q.title}` : ''}). Zit dit werk daarin, factureer dan de offerte en niet de werkbonnen, anders betaalt de klant dubbel.`),
        btn('Offerte bekijken', () => go(`offerte/${q.id}`)))),
      columns([
      // First, so a difference with the offerte is seen before anything else.
      compareBox,
      card(
        field('Factuurdatum', date),
        field('Vervaldag', due),
        draft.visitIds.length || draft.deposit ? null : field('Datum van het werk (optioneel)', input(draft.workDate, { type: 'date', ...bind(draft, 'workDate') })),
        field('Btw', select(L.VAT_MODES, draft.vatMode, { disabled: Boolean(locked), onchange: (e) => update(() => { draft.vatMode = e.target.value; }) }))),
      // The amount of a voorschot follows from the offerte, so there is nothing to edit.
      draft.deposit ? card(draft.lines.map((l) => h('div', { class: 'between' }, h('span', null, l.desc), h('strong', { class: 'nowrap' }, L.euro(L.parseCents(l.price))))))
        : [lines, lineButtons(() => draft.lines, draft.clientId)],
      ], [
      card(sums),
      aboveBox,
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
      : [doc.closing.map((x) => h('p', null, x)), h('div', { class: 'sign' }, doc.signature ? signatureImage(doc.signature) : null)],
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

/** The mark "doorgestuurd", set by sharing or by hand, and undone here. */
const sentText = (date) => (date ? muted(`Doorgestuurd op ${L.fmtDate(date)}.`) : null);
const markSent = (date, set) => (date ? null : btn('Markeer als doorgestuurd', () => set(true)));

/**
 * Share and save buttons for one invoice or offerte. The file is made beforehand, because a phone only lets
 * the app share right after a tap.
 */
function pdfActions(doc, logoId, onShared, primary = true) {
  let file = null;
  const share = btn('Delen via WhatsApp of mail', () => {
    navigator.share({ files: [file] }).then(() => onShared?.()).catch((err) => {
      if (err.name !== 'AbortError') toast('Delen lukt niet. Kies "Pdf bewaren" en voeg het bestand zelf toe.');
    });
  }, primary ? 'btn primary' : 'btn', { disabled: true });
  const save = btn('Pdf bewaren', () => downloadFile(file), 'btn', { disabled: true });
  const hint = h('p', { class: 'muted', hidden: true });
  pdfFile(doc, logoId).then((made) => {
    file = made;
    save.disabled = false;
    if (navigator.canShare?.({ files: [file] })) share.disabled = false;
    else {
      share.hidden = true;
      if (primary) save.className = 'btn primary';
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
  const sent = (on) => setInvoiceSent(inv, on);
  const canRemind = L.canRemindInvoice(inv, today);
  return {
    title: inv.number,
    kicker: inv.client.name,
    docTitle: `${inv.number} ${inv.client.name}`,
    nodes: [
      backLink('facturen', 'Facturen'),
      chain([
        state.quotes.some((q) => q.id === inv.quoteId) ? [`offerte/${inv.quoteId}`, `Offerte ${inv.quoteNumber}`] : null,
        ...invoiceVisits(inv).map((v) => [`bon/${v.id}`, `Werkbon ${L.fmtDay(v.date)}`]),
        [null, 'Deze factuur'],
      ]),
      peppolWarning(inv.client.vat),
      h('div', { class: 'stack no-print' },
        sentText(inv.sent),
        canRemind ? remindedText(inv.reminded) : null,
        inv.paid ? muted(`Betaald gemarkeerd op ${L.fmtDate(inv.paid)}.`) : null,
        actionBlock([
          pdfActions(L.invoiceText(inv), inv.company.logoId, () => sent(true), !inv.sent && !inv.paid),
          markSent(inv.sent, sent),
          canRemind ? btn('Herinnering sturen', () => remindInvoice(inv)) : null,
          inv.paid ? null : btn('Markeer als betaald', () => update(() => { inv.paid = today; }), inv.sent ? 'btn primary' : 'btn'),
        ], [
          inv.sent ? btn('Toch niet doorgestuurd', () => sent(false)) : null,
          canRemind && inv.reminded ? btn('Toch niet herinnerd', () => update(() => L.markReminded(inv, null))) : null,
          inv.paid ? btn('Toch niet betaald', () => update(() => { inv.paid = null; })) : null,
        ])),
      paper(L.invoiceText(inv), inv.company.logoId),
    ],
  };
}

/* ---------- Offertes ---------- */

const QUOTE_BADGES = { draft: ['Niet doorgestuurd'], open: ['Wacht op akkoord'], expired: ['Verlopen', 'warn'], accepted: ['Akkoord', 'ok'], invoiced: ['Gefactureerd', 'ok'], declined: ['Niet doorgegaan'] };
const quoteStatus = (q) => {
  const key = L.quoteStatusKey(state, q, today);
  return badge(...QUOTE_BADGES[key === 'open' && !L.isQuoteSent(q) ? 'draft' : key]);
};
const quoteBadges = (q) => [quoteStatus(q), signedBadge(L.quoteSignature(q), q.signature)];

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
  if (!clients.length) { quickClient((c) => quoteDialog(c.id)); return; }
  const client = select([['', 'Kies een klant'], ...clients.map((c) => [c.id, c.name])], clientId || (clients.length === 1 ? clients[0].id : ''));
  const title = input('', { placeholder: 'bv. Aanleg terras' });
  dialog('Nieuwe offerte', h('div', { class: 'stack' },
    clientField(client), field('Waarvoor?', title)), [
    {
      label: 'Verder', cls: 'btn primary', run() {
        if (!clientById(client.value)) throw invalid(client, 'Kies een klant.');
        const quote = L.newQuote(state, { clientId: client.value, title: title.value.trim(), today });
        state.quotes.push(quote);
        persist();
        go(`offertebewerk/${quote.id}`);
      },
    },
    { label: 'Annuleren' },
  ]);
}

function setQuoteSent(quote, sent) {
  update(() => L.markQuoteSent(quote, sent ? today : ''));
}

function quoteRow(q) {
  const step = L.quoteStep(state, q, today);
  const visits = L.visitsOfQuote(state, q);
  const invoice = state.invoices.find((i) => i.id === q.invoiceId);
  const complete = q.lines.length && quoteTotal(q) !== 'nog niet volledig';
  const action = {
    draft: complete ? ['Markeer als doorgestuurd', () => setQuoteSent(q, true)] : null,
    sent: ['Klant is akkoord', () => update(() => Object.assign(q, { status: 'accepted', decided: today }))],
    accepted: ['Werkbon inplannen', () => jobDialog({ date: today, clientId: q.clientId, quote: q })],
    workorder: ['Factuur maken', () => invoiceQuote(q)],
  }[step];
  return {
    clientId: q.clientId,
    href: `offerte/${q.id}`,
    title: clientName(q.clientId),
    sub: sentence(q.title, q.number, L.fmtDate(q.date), step !== 'invoiced' && L.depositPercent(state, q) ? `voorschot ${L.decStr(L.depositPercent(state, q))}% gefactureerd` : null, step === 'sent' && L.quoteReminded(q) ? `herinnerd ${L.fmtDate(L.quoteReminded(q))}` : null),
    amount: quoteTotal(q),
    badges: quoteBadges(q),
    remind: step === 'sent' ? () => remindQuote(q) : null,
    links: [
      ...(visits.length === 1 ? [[`bon/${visits[0].id}`, `Werkbon ${L.fmtDay(visits[0].date)}`]] : visits.length ? [['werkbonnen', `${visits.length} werkbonnen`]] : []),
      ...L.depositsOfQuote(state, q).map((i) => [`factuur/${i.id}`, i.number]),
      ...(invoice ? [[`factuur/${invoice.id}`, invoice.number]] : []),
    ],
    action,
  };
}

function viewQuotes() {
  const all = [...state.quotes].reverse();
  const rows = (step) => all.filter((q) => L.quoteStep(state, q, today) === step).map(quoteRow);
  return {
    title: 'Opvolging',
    nodes: followUp({
      view: 'offertes',
      create: btn('+ Nieuwe offerte', () => quoteDialog(followClient || undefined), 'btn primary'),
      empty: 'Nog geen offertes. Een offerte is een prijsvoorstel vóór je aan het werk begint.',
      groups: [
        { key: 'draft', title: 'Nog niet doorgestuurd', rows: rows('draft') },
        { key: 'sent', title: 'Doorgestuurd, nog niet bevestigd', short: 'Niet bevestigd', rows: rows('sent') },
        { key: 'accepted', title: 'Bevestigd, nog geen werkbon', short: 'Geen werkbon', rows: rows('accepted') },
        { key: 'workorder', title: 'Werkbon gemaakt', rows: rows('workorder') },
        { key: 'invoiced', title: 'Gefactureerd', rows: rows('invoiced'), done: true },
        { key: 'declined', title: 'Niet doorgegaan', rows: rows('declined'), done: true },
      ],
    }),
  };
}

/** Puts a werkbon that already exists under an offerte. */
function linkDialog(quote, candidates) {
  const picker = select(candidates.map((v) => [v.id, `${L.fmtDay(v.date)} · ${v.desc}${v.status === 'done' ? ' · uitgevoerd' : ''}`]), candidates[0].id);
  dialog('Werkbon koppelen', h('div', { class: 'stack' },
    muted('Het werk van die werkbon zit dan in de prijs van de offerte en wordt niet apart aangerekend.'), field('Werkbon', picker)), [
    { label: 'Koppelen', cls: 'btn primary', run: () => { update(() => L.linkQuote(state, visitById(picker.value), quote.id)); } },
    { label: 'Annuleren' },
  ]);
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
  closeDialogs();
  const mine = (v) => v.quoteId === quote.id;
  const visits = L.billableVisits(state).filter((v) => v.clientId === quote.clientId && (mine(v) || !L.coveringQuote(state, v)));
  const planned = L.visitsOfQuote(state, quote).filter((v) => v.status === 'open').length;
  const note = planned ? `${planned === 1 ? '1 gekoppelde werkbon is' : `${planned} gekoppelde werkbonnen zijn`} nog niet uitgevoerd. Ze ${planned === 1 ? 'valt' : 'vallen'} onder deze factuur en ${planned === 1 ? 'wordt' : 'worden'} niet apart aangerekend.` : null;
  if (!visits.length && !note) { startDraft(quote.clientId, [], quote.id); return; }
  const boxes = visits.map((v) => [v, h('input', { type: 'checkbox', checked: mine(v) })]);
  dialog('Factuur maken van offerte', h('div', { class: 'stack' },
    note ? h('div', { class: 'note' }, note) : null,
    visits.length ? [
      h('p', null, 'Welke werkbonnen horen bij deze offerte?'),
      boxes.map(([v, box]) => h('label', { class: 'check' }, box, h('span', null, `${L.fmtDay(v.date)} · ${v.desc}`))),
      muted('Aangevinkt: zit in de offerteprijs. Niet aangevinkt: ander werk, dat factureer je apart.'),
    ] : null), [
    {
      label: 'Verder', cls: 'btn primary', run: () => {
        for (const [v, box] of boxes) {
          if (box.checked) L.linkQuote(state, v, quote.id);
          else if (mine(v)) L.linkQuote(state, v, null);
        }
        persist();
        startDraft(quote.clientId, boxes.filter(([, box]) => box.checked).map(([v]) => v.id), quote.id);
      },
    },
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
    if (!state.settings.company.name.trim()) throw new Error('Vul eerst je bedrijfsnaam in: klik op de bedrijfsnaam onderaan links (op de gsm onder Meer).');
  } catch (err) {
    problem = err.message;
  }
  const set = (status) => {
    const run = () => update(() => L.setQuoteStatus(quote, status, today));
    if (status === 'accepted' || !quote.signature) run();
    else confirmDialog('Handtekening wissen?', `${quote.signature.name} tekende voor akkoord. Die handtekening verdwijnt als je verdergaat.`, 'Verdergaan', run, true);
  };
  const signature = {
    valid: L.quoteSignature(quote), stored: quote.signature, remove: () => { delete quote.signature; },
    sign: doc ? () => signQuoteDialog(quote) : null,
  };
  const remove = () => confirmDialog('Offerte verwijderen?', `${quote.number} voor ${clientName(quote.clientId)}.`, 'Verwijderen', () => {
    for (const v of state.visits) if (v.quoteId === quote.id) v.quoteId = null;
    state.quotes = state.quotes.filter((q) => q.id !== quote.id);
    persist();
    go('offertes');
  }, true);
  const invoice = state.invoices.find((i) => i.id === quote.invoiceId);
  const visits = L.visitsOfQuote(state, quote);
  const candidates = key === 'accepted'
    ? liveVisits().filter((v) => v.clientId === quote.clientId && v.quoteId !== quote.id && !L.visitInvoices(state, v).length && !L.coveringQuote(state, v)
      && (v.status === 'done' || !v.taskId)).sort((a, b) => a.date.localeCompare(b.date))
    : [];
  const allDone = visits.length > 0 && visits.every((v) => v.status === 'done');
  const waiting = key === 'open' || key === 'expired';
  const accepted = key === 'accepted';
  const sent = L.isQuoteSent(quote) ? quote.sent : null;
  const setSent = (on) => setQuoteSent(quote, on);
  const canRemind = !problem && L.canRemindQuote(state, quote, today);
  const signable = waiting || accepted;
  const deposits = L.depositsOfQuote(state, quote);

  // Built when the page is put together, so the pdf is only made for an offerte that can be shown.
  const quoteActions = () => {
    const pdf = problem ? null : pdfActions(doc, state.settings.logoId, () => setSent(true), !sent && waiting);
    const paperwork = [
      pdf,
      problem ? null : markSent(sent, setSent),
      canRemind ? btn('Herinnering sturen', () => remindQuote(quote)) : null,
      signable ? signButton(signature) : null,
    ];
    return [
      signable || key === 'invoiced' ? signatureCard(signable ? signature : { valid: signature.valid }) : null,
      problem ? null : sentText(sent),
      canRemind ? remindedText(L.quoteReminded(quote)) : null,
      accepted ? muted(`Akkoord op ${L.fmtDate(quote.decided)}. ${visits.length ? 'Is het werk uitgevoerd, maak dan de factuur.' : 'Nog geen werkbon: plan het werk in of noteer je uren.'}`) : null,
      waiting ? [
        actionBlock(paperwork),
        h('h2', null, 'Wat zei de klant?'),
        h('div', { class: 'act' }, h('div', { class: 'row' },
          btn('Akkoord', () => set('accepted'), sent || problem ? 'btn primary' : 'btn', { disabled: !doc }),
          btn('Gaat niet door', () => set('declined')))),
      ] : null,
      actionBlock([
        accepted && !visits.length ? btn('+ Werkbon', () => newWorkorder({ clientId: quote.clientId, quote }), 'btn primary big-action') : null,
        accepted ? btn('Factuur maken', () => invoiceQuote(quote), allDone ? 'btn primary big-action' : 'btn') : null,
        accepted && visits.length ? btn('+ Werkbon', () => newWorkorder({ clientId: quote.clientId, quote })) : null,
        accepted && !problem ? btn('Voorschot vragen', () => depositDialog(quote)) : null,
        waiting ? btn('Offerte aanpassen', () => go(`offertebewerk/${quote.id}`)) : paperwork,
        key === 'declined' ? btn('Toch nog open', () => set('open')) : null,
      ], [
        candidates.length ? btn('Werkbon koppelen', () => linkDialog(quote, candidates)) : null,
        // With a voorschot invoiced the offerte can no longer be reopened or changed.
        accepted && !deposits.length ? btn('Toch nog niet goedgekeurd', () => set('open')) : null,
        sent && !problem ? btn('Toch niet doorgestuurd', () => setSent(false)) : null,
        canRemind && L.quoteReminded(quote) ? btn('Toch niet herinnerd', () => update(() => L.markReminded(quote, null))) : null,
        signable || key === 'invoiced' ? wipeSignature(signature) : null,
        waiting || key === 'declined' ? btn('Verwijderen', remove, 'btn danger') : null,
      ]),
    ];
  };
  return {
    title: quote.title || quote.number,
    kicker: `Offerte voor ${clientName(quote.clientId)}`,
    docTitle: `${quote.number} ${clientName(quote.clientId)}`,
    nodes: [
      backLink('offertes', 'Offertes'),
      h('div', { class: 'stack no-print' },
        h('div', null, quoteStatus(quote)),
        chain([
          [null, 'Deze offerte'],
          ...deposits.map((i) => [`factuur/${i.id}`, `Voorschot ${i.number}`]),
          ...visits.map((v) => [`bon/${v.id}`, `Werkbon ${L.fmtDay(v.date)}`]),
          invoice ? [`factuur/${invoice.id}`, `Factuur ${invoice.number}`] : null,
        ]),
        problem ? h('div', { class: 'note warn' }, problem) : null,
        quoteActions()),
      doc ? paper(doc, state.settings.logoId) : null,
    ],
  };
}

/* ---------- back-up ---------- */

async function makeBackup() {
  if (inDemo()) return;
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
  if (inDemo()) return;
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
    btn('×', () => confirmDialog('Materiaal verwijderen?', m.name, 'Verwijderen', () => update(() => { s.materials = s.materials.filter((x) => x.id !== m.id); }), true), 'btn step del', { 'aria-label': `${m.name} verwijderen` }));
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
          muted('Zodra je een prijs invult, kan je het kiezen op een werkbon.'),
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
        if (!name.value.trim()) throw invalid(name, 'Vul een naam in.');
        if (Number.isNaN(priceCents)) throw invalid(price, 'Vul een geldige prijs in of laat leeg.');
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
  if (inDemo()) return;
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

/**
 * A new user fills in the company first. Never true once there is work on this device,
 * so nobody gets locked out of their own data.
 */
function needsSetup() {
  return !demo && !state.clients.length && !state.invoices.length && !state.quotes.length
    && L.missingCompanyFields(state.settings.company).length > 0;
}

function viewSetup() {
  const required = L.missingCompanyFields({});
  const inputs = Object.fromEntries(COMPANY_FIELDS.map(([key, , attrs]) => {
    const el = input(setupDraft[key] ?? state.settings.company[key], attrs);
    el.addEventListener('input', () => {
      setupDraft[key] = el.value;
      el.closest('.field').querySelector('.error')?.remove();
      el.removeAttribute('aria-invalid');
      el.removeAttribute('aria-describedby');
    });
    return [key, el];
  }));
  const fieldsFor = (keys) => COMPANY_FIELDS.filter(([key]) => keys.includes(key)).map(([key, label]) => {
    const box = field(label, inputs[key]);
    watchCompanyField(key, inputs[key], box);
    return box;
  });
  // 2. Asked here, so nobody invoices at a rate they never saw.
  const rate = decimalInput(setupDraft.rate ?? L.centsStr(state.settings.rateCents));
  const rateBox = field('Uurtarief excl. btw (€)', rate);
  rate.addEventListener('input', () => {
    setupDraft.rate = rate.value;
    rateBox.querySelector('.error')?.remove();
    rate.removeAttribute('aria-invalid');
    rate.removeAttribute('aria-describedby');
  });
  const submit = (e) => {
    e.preventDefault();
    const missing = COMPANY_FIELDS.filter(([key]) => required.includes(key) && !inputs[key].value.trim());
    for (const [key, label] of COMPANY_FIELDS) {
      const box = inputs[key].closest('.field');
      box.querySelector('.error')?.remove();
      if (missing.some(([k]) => k === key)) {
        box.append(h('p', { class: 'error', role: 'alert', id: `error-${key}` }, `Vul je ${key === 'iban' ? label : label.toLowerCase()} in.`));
        inputs[key].setAttribute('aria-invalid', 'true');
        inputs[key].setAttribute('aria-describedby', `error-${key}`);
      }
    }
    const cents = L.parseCents(rate.value);
    rateBox.querySelector('.error')?.remove();
    if (!(cents >= 0)) {
      rateBox.append(h('p', { class: 'error', role: 'alert', id: 'error-rate' }, 'Vul een geldig uurtarief in.'));
      rate.setAttribute('aria-invalid', 'true');
      rate.setAttribute('aria-describedby', 'error-rate');
    }
    if (missing.length) { inputs[missing[0][0]].focus(); return; }
    if (!(cents >= 0)) { rate.focus(); return; }
    state.settings.rateCents = cents;
    for (const [key, el] of Object.entries(inputs)) state.settings.company[key] = el.value.trim();
    Object.assign(state.settings.company, { example: false });
    state.settings.welcomed = true;
    persist();
    go('planning');
    render();
  };
  const optional = COMPANY_FIELDS.map(([key]) => key).filter((key) => !required.includes(key));
  return {
    title: 'Welkom bij Tuinmanager',
    nodes: [h('div', { class: 'setup-page' },
      h('p', null, 'Vul eerst je bedrijfsgegevens in. Ze komen op je offertes en facturen.'),
      h('form', { class: 'stack', novalidate: true, onsubmit: submit },
        fieldsFor(required),
        rateBox,
        h('details', { class: 'more-fields' }, h('summary', null, 'BIC, telefoon en e-mail (optioneel)'),
          h('div', { class: 'stack' }, fieldsFor(optional))),
        h('button', { type: 'submit', class: 'btn primary' }, 'Beginnen')),
      h('div', { class: 'setup-other' },
        h('h2', null, 'Gebruik je Tuinmanager al?'),
        syncAvailable ? btn('Verbinden met de server', connectDialog) : null,
        fileButton('Back-up terugzetten', { accept: '.json,application/json' }, restoreBackup, 'btn file'),
        btn('Voorbeeld bekijken', startDemo)))],
  };
}

function viewCompany() {
  const s = state.settings;
  const company = Object.fromEntries(COMPANY_FIELDS.map(([key, , attrs]) => [key, input(s.company[key], attrs)]));
  // Everything saves as it is typed. No re-render: that would take the focus away from the next field.
  const before = { ...s.company };
  // Only the field being typed in is written, so nothing else on this form can overwrite newer data.
  const saveCompany = (key) => {
    const current = state.settings.company;
    current[key] = company[key].value.trim();
    // Unchanged example data keeps its flag, so it can never end up on a real invoice.
    current.example = before.example && !['name', 'vat', 'iban'].every((k) => current[k] !== before[k]);
    state.settings.welcomed = true;
    persist();
    renderBrand();
  };
  const saved = () => toast(state.settings.company.example ? 'Bewaard. Vervang ook naam, btw-nummer en IBAN van het voorbeeld.' : 'Bewaard.');
  for (const [key, el] of Object.entries(company)) {
    el.addEventListener('input', () => saveCompany(key));
    el.addEventListener('change', saved);
  }
  return {
    title: 'Bedrijfsgegevens',
    nodes: [
      columns(
        card(h('h2', null, 'Gegevens'),
          s.company.example ? h('div', { class: 'note' }, 'Dit zijn voorbeeldgegevens.') : null,
          COMPANY_FIELDS.map(([key, label]) => {
            const box = field(label, company[key]);
            if (!s.company.example) watchCompanyField(key, company[key], box);
            return box;
          })),
        card(h('h2', null, 'Logo'),
          s.logoId ? h('div', { class: 'logo-preview' }, storedImage(s.logoId, 'Huidig logo')) : muted('Nog geen logo.'),
          fileButton(s.logoId ? 'Ander logo kiezen' : 'Logo kiezen', { accept: 'image/png,image/jpeg,image/svg+xml' }, setLogo),
          s.logoId ? btn('Logo verwijderen', () => dropLogo(null), 'btn danger') : null)),
    ],
  };
}

function viewSettings() {
  const s = state.settings;
  const year = Number(today.slice(0, 4));
  const rate = decimalInput(L.centsStr(s.rateCents));
  const days = input(String(s.paymentDays), { inputmode: 'numeric' });
  const vat = select(L.VAT_MODES, s.vatMode);
  const footer = textarea(s.footer);
  const next = input(String(L.nextSeq(state, year)), { inputmode: 'numeric' });

  // Everything saves as it is typed. No re-render: that would take the focus away from the next field.
  const keep = (control, apply) => control.addEventListener(control === next ? 'change' : 'input', () => {
    try {
      apply();
      control.closest('.field')?.querySelector('.error')?.remove();
      persist();
    } catch (err) {
      const box = control.closest('.field');
      box?.querySelector('.error')?.remove();
      box?.append(h('p', { class: 'error', role: 'alert' }, err.message));
    }
  });
  keep(rate, () => {
    const cents = L.parseCents(rate.value);
    if (!(cents >= 0)) throw new Error('Vul een geldig uurtarief in.');
    s.rateCents = cents;
  });
  keep(days, () => {
    const term = L.parseDecimal(days.value);
    if (!Number.isInteger(term) || term < 0 || term > 365) throw new Error('Vul een betaaltermijn in dagen in.');
    s.paymentDays = term;
  });
  keep(vat, () => { s.vatMode = vat.value; });
  keep(footer, () => { s.footer = footer.value.trim(); });
  keep(next, () => {
    const seq = L.parseDecimal(next.value);
    if (seq !== L.nextSeq(state, year)) L.setNextSeq(state, year, seq);
  });
  const proef = h('input', {
    type: 'checkbox', checked: s.proef,
    onchange: () => {
      if (proef.checked) { update(() => { s.proef = true; }); return; }
      proef.checked = true;
      confirmDialog('Proefmodus uitzetten?', `Vanaf nu maak je echte facturen, genummerd vanaf ${L.invoiceNumber(year, L.nextSeq(state, year))}. Controleer eerst je gegevens, het volgende nummer en de btw-keuze. Werkbonnen die enkel op een proeffactuur staan, kan je opnieuw factureren.`, 'Uitzetten', () => update(() => { s.proef = false; }));
    },
  });
  const restore = fileButton('Back-up terugzetten', { accept: '.json,application/json' }, restoreBackup);
  const wipe = () => !inDemo() && confirmDialog('Alles wissen?', state.sync
    ? 'Alles op dit toestel wordt gewist en het toestel wordt losgekoppeld. De gegevens op de server blijven staan.'
    : 'Alle klanten, planning, werkbonnen, facturen, foto\'s en instellingen op dit toestel worden definitief gewist. Maak eerst een back-up.', 'Alles wissen', async () => {
    await db.replaceAll(L.defaultState(), {});
    await reload();
    planDate = today;
    go('planning');
  }, true);

  return {
    title: 'Instellingen',
    nodes: [
      columns([
      card(h('h2', null, 'Facturatie'),
        field('Uurtarief excl. btw (€)', rate),
        field('Betaaltermijn (dagen)', days),
        field('Standaard btw', vat),
        field(`Volgend factuurnummer voor ${year}`, next, 'Alleen aanpassen om verder te nummeren na een ander programma. Sla je nummers over, dan zit er een gat in je reeks.'),
        field('Voettekst op de factuur (optioneel)', footer)),
      ], [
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
        demo ? btn('Voorbeeld stoppen', stopDemo) : btn('Voorbeeld bekijken', startDemo),
        muted('Verzonnen offertes, werkbonnen en facturen in elke status. Je eigen gegevens blijven ongemoeid.'),
        btn('Alles wissen', wipe, 'btn danger')),
      ]),
    ],
  };
}

function viewMore() {
  const row = (route, label, sub) => h('a', { class: 'card', href: `#${route}` }, h('strong', null, label), h('span', { class: 'muted' }, sub));
  return {
    title: 'Meer',
    nodes: [
      row('personeel', 'Personeel', 'Met wie je werkt'),
      row('materiaal', 'Materiaal', 'Je materiaalprijzen'),
      row('instellingen', 'Instellingen', 'Tarief, facturatie en back-up'),
      row('bedrijf', companyName(), 'Bedrijfsgegevens en logo'),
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
  // After a click the menu lets go of focus, so no ring shows up at the next key press.
  document.querySelector('nav').addEventListener('click', (e) => {
    if (e.detail) e.target.closest('a')?.blur();
  });
  // These screens are built differently for phone and desktop width.
  wide.addEventListener('change', () => {
    if (/^view-(planning|klanten|offertes|werkbonnen|facturen)$/.test($main.className)) render();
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
    if (demo || document.visibilityState !== 'visible' || document.querySelector('dialog')) return;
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
