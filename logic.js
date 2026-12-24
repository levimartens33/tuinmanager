// Pure functions: dates, recurrence, money, VAT, structured communication, invoices.
// No DOM, no storage. Dates are local 'YYYY-MM-DD' strings; money is integer cents.

export const DAY_NAMES = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
export const DAY_LONG = ['Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag', 'Zondag'];
export const MONTH_NAMES = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
export const FREQS = [
  ['w1', 'Wekelijks'], ['w2', 'Om de 2 weken'], ['w3', 'Om de 3 weken'], ['w4', 'Om de 4 weken'],
  ['q', 'Per kwartaal'], ['h', '2x per jaar'],
];
export const VAT_MODES = [
  ['21', '21% btw'], ['6', '6% btw'], ['reverse', 'Btw verlegd'], ['small', 'Vrijstelling kleine onderneming'],
];
export const VAT_TEXT = {
  reverse: 'Btw verlegd – artikel 20 KB nr. 1',
  small: 'Bijzondere vrijstellingsregeling kleine ondernemingen',
};
export const HORIZON_DAYS = 70;

let idSeq = 0;
export function newId(prefix) {
  idSeq += 1;
  return `${prefix}_${Date.now().toString(36)}${idSeq.toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/* ---------- dates ---------- */

const pad = (n, w = 2) => String(n).padStart(w, '0');

export function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Calendar arithmetic runs on UTC timestamps so daylight saving never shifts a day.
const toUtc = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};
const fromUtc = (t) => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};

export function isDate(s) {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && fromUtc(toUtc(s)) === s;
}
export const addDays = (s, n) => fromUtc(toUtc(s) + n * 86400000);
export const diffDays = (a, b) => Math.round((toUtc(b) - toUtc(a)) / 86400000);
/** 0 = monday ... 6 = sunday */
export const weekday = (s) => (new Date(toUtc(s)).getUTCDay() + 6) % 7;
export const startOfWeek = (s) => addDays(s, -weekday(s));
export const MONTH_LONG = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

/** The month of `s` as monday-first weeks, including the neighbouring days that complete them. */
export function monthGrid(s) {
  const month = s.slice(0, 7);
  const weeks = [];
  for (let d = startOfWeek(`${month}-01`); d.slice(0, 7) <= month; d = addDays(d, 7)) {
    weeks.push([0, 1, 2, 3, 4, 5, 6].map((i) => addDays(d, i)));
  }
  return weeks;
}

/** n months later, same day of month, clamped to the end of shorter months. */
export function addMonths(s, n) {
  const [y, m, d] = s.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return fromUtc(Date.UTC(y, m - 1 + n, Math.min(d, last)));
}

/** Next working day: monday to saturday. */
export function nextWorkday(s) {
  const n = addDays(s, 1);
  return weekday(n) === 6 ? addDays(n, 1) : n;
}

export const fmtDay = (s) => `${DAY_NAMES[weekday(s)]} ${Number(s.slice(8))} ${MONTH_NAMES[Number(s.slice(5, 7)) - 1]}`;
export const fmtDayYear = (s) => `${fmtDay(s)} ${s.slice(0, 4)}`;
export const fmtDate = (s) => (isDate(s) ? `${s.slice(8)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');

/* ---------- recurrence ---------- */

const MONTH_STEP = { q: 3, h: 6 };

/** Months (1-12) a task can fall in: quarterly and half-yearly follow from the start date. */
export function slotMonths(freq, start) {
  const all = Array.from({ length: 12 }, (_, i) => i + 1);
  const step = MONTH_STEP[freq];
  if (!step || !isDate(start)) return all;
  const first = Number(start.slice(5, 7));
  return all.filter((m) => (m - first) % step === 0);
}

/** Dates on which a recurring task falls, within [from, to]. */
export function taskSlots(task, from, to) {
  const out = [];
  if (!isDate(task.start) || !isDate(from) || !isDate(to)) return out;
  const months = new Set(task.months);
  const weeks = /^w([1-4])$/.exec(task.freq);
  const monthStep = MONTH_STEP[task.freq] || 0;
  if (!weeks && !monthStep) return out;
  if (isDate(task.end) && task.end < to) to = task.end;
  let k = 0;
  if (weeks) {
    const step = Number(weeks[1]) * 7;
    k = Math.max(0, Math.ceil(diffDays(task.start, from) / step));
    for (;; k++) {
      const d = addDays(task.start, k * step);
      if (d > to) break;
      if (d >= from && months.has(Number(d.slice(5, 7)))) out.push(d);
    }
  } else {
    for (;; k++) {
      const d = addMonths(task.start, k * monthStep);
      if (d > to) break;
      if (d >= from && months.has(Number(d.slice(5, 7)))) out.push(d);
    }
  }
  return out;
}

const checklistFor = (task) =>
  (task.checklist && task.checklist.length ? task.checklist : [task.desc]).map((text) => ({ text, done: false }));

export function makeVisit(fields) {
  return {
    id: newId('v'), taskId: null, slot: null, clientId: '', desc: '', date: '', hours: 1,
    billing: 'fixed', priceCents: 0, status: 'open', touched: false, minutes: 0,
    checklist: [], materials: [], photos: { before: [], after: [] }, remarks: '', invoiceId: null,
    ...fields,
  };
}

/**
 * Adds missing visits for all recurring tasks up to `until`. A visit is identified by task + slot
 * date, so a moved, finished or deleted visit (kept as tombstone) is never generated again.
 */
export function generateVisits(state, today, until) {
  const end = until && until > addDays(today, HORIZON_DAYS) ? until : addDays(today, HORIZON_DAYS);
  const known = new Set(state.visits.filter((v) => v.taskId).map((v) => `${v.taskId}|${v.slot}`));
  const active = new Set(state.clients.filter((c) => !c.archived).map((c) => c.id));
  let added = 0;
  for (const task of state.tasks) {
    if (!active.has(task.clientId)) continue;
    for (const slot of taskSlots(task, task.since || today, end)) {
      const key = `${task.id}|${slot}`;
      if (known.has(key)) continue;
      known.add(key);
      state.visits.push(makeVisit({
        ...(task.staff?.length ? { staff: [...task.staff] } : {}),
        id: `v_${task.id}_${slot}`, taskId: task.id, slot, date: slot, clientId: task.clientId,
        desc: task.desc, hours: task.hours, billing: task.billing, priceCents: task.priceCents,
        checklist: checklistFor(task),
      }));
      added++;
    }
  }
  return added;
}

/** After editing a task: only future visits that were never touched are replaced. */
export function regenerateTask(state, taskId, today) {
  const task = state.tasks.find((t) => t.id === taskId);
  if (!task) return;
  task.since = today;
  state.visits = state.visits.filter(
    (v) => !(v.taskId === taskId && v.status === 'open' && !v.touched && v.date >= today),
  );
  generateVisits(state, today);
}

/** Removes a task and its unfinished visits without registered work. */
export function removeTask(state, taskId) {
  state.tasks = state.tasks.filter((t) => t.id !== taskId);
  state.visits = state.visits.filter((v) => !(v.taskId === taskId && v.status !== 'done' && !hasWork(v)));
}

export const hasWork = (v) =>
  v.minutes > 0 || v.materials.length > 0 || v.photos.before.length > 0 || v.photos.after.length > 0
  || v.remarks !== '' || v.checklist.some((c) => c.done);

export function moveVisit(visit, date) {
  if (!isDate(date) || visit.status !== 'open') return false;
  visit.date = date;
  visit.touched = true;
  return true;
}

/**
 * Changes the planning data of one open visit; registered work stays. A change marks it touched, so
 * its task never replaces it. The checklist item that repeats the description follows along.
 */
export function editVisit(visit, fields) {
  if (visit.status !== 'open' || (fields.date !== undefined && !isDate(fields.date))) return false;
  if (!Object.keys(fields).some((k) => fields[k] !== visit[k])) return false;
  if (fields.desc !== undefined) {
    for (const item of visit.checklist) if (item.text === visit.desc) item.text = fields.desc;
  }
  Object.assign(visit, fields, { touched: true });
  return true;
}

/** The checklist a finished visit leaves to its task. A description changed for one visit stays there. */
export const taskChecklist = (task, visit) =>
  visit.checklist.map((c) => (c.text === visit.desc ? task.desc : c.text));

/** Keeps a tombstone so the slot is not generated again. Returns photo ids to delete. */
export function deleteVisit(visit) {
  const photos = [...visit.photos.before, ...visit.photos.after];
  Object.assign(visit, {
    status: 'deleted', touched: true, minutes: 0, checklist: [], materials: [],
    photos: { before: [], after: [] }, remarks: '',
  });
  delete visit.signature;
  return photos;
}

export const openVisitsOn = (state, date) => state.visits.filter((v) => v.status === 'open' && v.date === date);

export function rainMove(state, today) {
  const to = nextWorkday(today);
  const moves = openVisitsOn(state, today).map((v) => {
    const move = { id: v.id, from: v.date, touched: v.touched };
    moveVisit(v, to);
    return move;
  });
  return moves.length ? { date: today, to, moves } : null;
}

export function undoRain(state, rain) {
  for (const m of rain.moves) {
    const v = state.visits.find((x) => x.id === m.id);
    if (v && v.status === 'open' && v.date === rain.to) {
      v.date = m.from;
      v.touched = m.touched || hasWork(v);
    }
  }
}

/** Timer time counts in started quarter hours; under a minute counts as a mis-tap. */
export const timerMinutes = (ms) => (ms < 60000 ? 0 : Math.ceil(ms / 900000) * 15);

/* ---------- hours noted afterwards ---------- */

/**
 * Work that was not planned: a finished werkbon by the hour, at the client's rate, ready to invoice.
 * materials: [{ name, unit, qty, priceCents }].
 */
export function loggedVisit({ clientId, date, hours, desc, materials = [], staff = [] }) {
  return makeVisit({
    ...(staff.length ? { staff } : {}),
    clientId, date, hours, desc, materials,
    billing: 'hourly', priceCents: null, minutes: Math.round(hours * 60), status: 'done', touched: true,
  });
}

/* ---------- staff ---------- */

// Who is on a task or werkbon is a list of ids under `staff`; no field means nobody in particular.
// It says nothing about hours or money. A removed person stays on record, so old werkbonnen keep the name.
export const STAFF_COLORS = [
  ['#2f6fb0', 'Blauw'], ['#b4531d', 'Oranje'], ['#7a3fa0', 'Paars'], ['#b02a5b', 'Roze'], ['#0f7c78', 'Turkoois'], ['#6b6f1a', 'Olijf'],
];

const byStaffName = (a, b) => a.name.localeCompare(b.name, 'nl');
export const listedStaff = (state) => state.staff.filter((p) => !p.removed).sort(byStaffName);
export const activeStaff = (state) => listedStaff(state).filter((p) => p.active);
export const staffOn = (state, item) => (item.staff || []).map((id) => state.staff.find((p) => p.id === id)).filter(Boolean)
  .sort(byStaffName);
export const sameStaff = (a = [], b = []) => a.length === b.length && a.every((id) => b.includes(id));

/** Takes someone off all recurring tasks and unfinished jobs. Finished werkbonnen keep them. */
export function unassignStaff(state, staffId) {
  for (const item of [...state.tasks, ...state.visits.filter((v) => v.status === 'open')]) {
    if (item.staff?.includes(staffId)) item.staff = item.staff.filter((id) => id !== staffId);
  }
}

export function removeStaff(state, staffId) {
  const person = state.staff.find((p) => p.id === staffId);
  if (!person) return;
  unassignStaff(state, staffId);
  Object.assign(person, { removed: true, active: false, phone: '' });
}

/**
 * Call before the task takes its new staff: upcoming jobs that were moved or edited follow too,
 * unless someone else was put on that one job.
 */
export function followTaskStaff(state, task, staff, today) {
  for (const v of state.visits) {
    if (v.taskId === task.id && v.status === 'open' && v.touched && v.date >= today && sameStaff(v.staff, task.staff)
      && !sameStaff(v.staff, staff)) v.staff = [...staff];
  }
}

/* ---------- money ---------- */

/** Accepts '1.234,50', '12,5' and '12.5'. Returns NaN for anything else. */
export function parseDecimal(input) {
  let s = String(input ?? '').replace(/[\s€]/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  if (!/^-?(\d+(\.\d*)?|\.\d+)$/.test(s)) return NaN;
  return Number(s);
}

// Half away from zero; toFixed(6) removes binary noise such as 100.49999999999999.
export function roundHalf(x) {
  const r = Math.round(Number(Math.abs(x).toFixed(6)));
  return x < 0 && r !== 0 ? -r : r;
}

export function parseCents(input) {
  const n = parseDecimal(input);
  return Number.isNaN(n) ? NaN : roundHalf(n * 100);
}

/** Quantity is limited to 3 decimals. */
export const lineAmount = (qty, priceCents) => roundHalf((roundHalf(qty * 1000) * priceCents) / 1000);

export const vatRate = (mode) => (mode === '21' ? 21 : mode === '6' ? 6 : 0);

export function totals(lines, mode) {
  const subtotalCents = lines.reduce((t, l) => t + lineAmount(l.qty, l.priceCents), 0);
  const rate = vatRate(mode);
  const vatCents = roundHalf((subtotalCents * rate) / 100);
  return { rate, subtotalCents, vatCents, totalCents: subtotalCents + vatCents };
}

export function euro(cents) {
  const a = Math.abs(cents);
  const whole = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return `${cents < 0 ? '-' : ''}€ ${whole},${pad(a % 100)}`;
}
export const decStr = (n) => String(Math.round(n * 1000) / 1000).replace('.', ',');
export const centsStr = (c) => (c / 100).toFixed(2).replace('.', ',');

/* ---------- overviews ---------- */

export const invoiceStatusKey = (inv, today) => (inv.paid ? 'paid' : inv.dueDate < today ? 'overdue' : 'open');

/** Unpaid real invoices, the oldest due date first. */
export function unpaidInvoices(state, today) {
  const list = state.invoices.filter((i) => !i.proef && !i.paid).sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  return {
    list,
    totalCents: list.reduce((t, i) => t + i.totalCents, 0),
    overdue: list.filter((i) => invoiceStatusKey(i, today) === 'overdue').length,
  };
}

/** status: 'all', 'open' (everything unpaid), 'overdue' or 'paid'. Newest first. */
export function filterInvoices(invoices, { status = 'all', query = '' }, today) {
  const q = query.trim().toLowerCase();
  return invoices
    .filter((i) => {
      const key = invoiceStatusKey(i, today);
      if (status === 'open' ? key === 'paid' : status !== 'all' && key !== status) return false;
      return !q || `${i.number} ${i.client.name} ${fmtDate(i.date)}`.toLowerCase().includes(q);
    })
    .reverse();
}

/** Clients matching the search, with their number of recurring tasks and next open visit. */
export function clientRows(state, query, showArchived, today) {
  const q = query.toLowerCase();
  return state.clients
    .filter((c) => (showArchived || !c.archived)
      && [c.name, c.contact, c.street, c.city, c.phone].join(' ').toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, 'nl'))
    .map((client) => ({
      client,
      tasks: state.tasks.filter((t) => t.clientId === client.id).length,
      next: state.visits.reduce((next, v) => (v.clientId === client.id && v.status === 'open' && v.date >= today
        && (!next || v.date < next) ? v.date : next), ''),
    }));
}

/* ---------- numbering ---------- */

export function structuredComm(year, seq) {
  const base = `${pad(year, 4)}${pad(seq, 6)}`;
  const check = Number(base) % 97 || 97;
  const all = base + pad(check);
  return `+++${all.slice(0, 3)}/${all.slice(3, 7)}/${all.slice(7)}+++`;
}

export const invoiceNumber = (year, seq) => `${year}-${pad(seq, 3)}`;
export const proefNumber = (seq) => `PROEF-${pad(seq, 3)}`;

const maxSeq = (state, year) =>
  state.invoices.reduce((m, i) => (!i.proef && i.year === year ? Math.max(m, i.seq) : m), 0);

export const nextSeq = (state, year) => Math.max(state.settings.counters[year] || 1, maxSeq(state, year) + 1);

export function setNextSeq(state, year, n) {
  if (!Number.isInteger(n) || n < 1 || n > 999999) throw new Error('Geef een geheel getal vanaf 1.');
  const max = maxSeq(state, year);
  if (n <= max) throw new Error(`Nummer ${invoiceNumber(year, max)} bestaat al. Kies minstens ${max + 1}.`);
  state.settings.counters[year] = n;
}

/* ---------- prices ---------- */

// A client may override the default prices; empty means the default from the settings.
const clientOf = (state, clientId) => state.clients.find((c) => c.id === clientId);
export const clientRate = (state, clientId) => clientOf(state, clientId)?.rateCents ?? state.settings.rateCents;
export const materialPrice = (state, clientId, material) => clientOf(state, clientId)?.materialPrices?.[material.id] ?? material.priceCents;

/** A price on the task or job wins; an hourly one without price follows the client's rate. */
export const visitPrice = (state, visit) => visit.priceCents ?? (visit.billing === 'hourly' ? clientRate(state, visit.clientId) : 0);

/* ---------- materials ---------- */

// Common garden materials with their usual unit. No prices: those are the gardener's own.
const STANDARD_MATERIALS = [
  ['boomschors', 'Boomschors', 'zak'], ['compost', 'Compost', 'm³'], ['graszaad', 'Graszaad', 'kg'], ['graszoden', 'Graszoden', 'm²'],
  ['grind', 'Grind', 'kg'], ['groenafval', 'Groenafval afvoeren', 'aanhanger'], ['haagplanten', 'Haagplanten', 'stuk'], ['kalk', 'Kalk', 'zak'],
  ['meststof', 'Meststof', 'zak'], ['potgrond', 'Potgrond', 'zak'], ['siersplit', 'Siersplit', 'kg'], ['teelaarde', 'Teelaarde', 'm³'],
  ['vasteplanten', 'Vaste planten', 'stuk'], ['worteldoek', 'Worteldoek', 'm²'], ['zand', 'Zand', 'm³'],
];

const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/** Adds the standard list once, so removed ones stay away. Fixed ids keep two devices from doubling them. */
export function addStandardMaterials(state) {
  const s = state.settings;
  if (s.materialsSeeded) return false;
  const missing = STANDARD_MATERIALS.filter(([key, name]) => !s.materials.some((m) => m.id === `std-${key}` || sameName(m.name, name)));
  s.materials = [...s.materials, ...missing.map(([key, name, unit]) => ({ id: `std-${key}`, name, unit, priceCents: null }))];
  s.materialsSeeded = true;
  return true;
}

/** Only materials with a price can be put on a werkbon. */
export const pricedMaterials = (state) => state.settings.materials.filter((m) => m.priceCents != null);

/* ---------- invoices ---------- */

const milli = (n) => Math.round(n * 1000) / 1000;
const materialPart = (m) => `m:${m.name}|${m.unit}|${m.priceCents}`;

/** What a werkbon can put on an invoice: the work itself and each material. */
export function visitParts(state, v) {
  const when = fmtDate(v.date);
  const priceCents = visitPrice(state, v);
  const work = v.billing === 'hourly'
    ? { part: 'work', desc: `${v.desc} – werkuren (${when})`, qty: milli(v.minutes / 60), unit: 'uur', priceCents }
    : { part: 'work', desc: `${v.desc} (${when})`, qty: 1, unit: 'beurt', priceCents };
  const materials = new Map();
  for (const m of v.materials) {
    const part = materialPart(m);
    const qty = milli((materials.get(part)?.qty || 0) + m.qty);
    materials.set(part, { part, desc: m.name, qty, unit: m.unit, priceCents: m.priceCents });
  }
  return [work, ...materials.values()];
}

/** The invoices a werkbon is on. Proef invoices stop counting once proefmodus is off. */
export const visitInvoices = (state, visit) => state.invoices.filter(
  (i) => (i.id === visit.invoiceId || i.visitIds?.includes(visit.id)) && (!i.proef || state.settings.proef),
);

/** The parts, or what is left of them, that are not on an invoice yet. */
export function openParts(state, visit) {
  const parts = visitParts(state, visit);
  const invoices = visitInvoices(state, visit);
  if (!invoices.length) return parts;
  const billed = new Map();
  for (const invoice of invoices) {
    const mine = (invoice.billed || []).filter((b) => b.visitId === visit.id);
    // No quantities noted (an older invoice, or one for an offerte): it took the whole werkbon.
    if (!mine.length) return [];
    for (const b of mine) billed.set(b.part, milli((billed.get(b.part) || 0) + b.qty));
  }
  return parts.map((p) => ({ ...p, qty: milli(p.qty - (billed.get(p.part) || 0)) })).filter((p) => p.qty > 0);
}

/** Done, with something left to invoice. */
export const isBillable = (state, visit) => visit.status === 'done' && openParts(state, visit).length > 0;

/** Finished and entirely on an invoice: the invoice has taken over from the werkbon. */
export const isClosed = (state, visit) => visit.status === 'done' && !isBillable(state, visit);

export const billableVisits = (state) =>
  state.visits.filter((v) => isBillable(state, v)).sort((a, b) => a.date.localeCompare(b.date));

/** Amount excl. VAT of parts such as openParts returns. */
export const partsAmount = (parts) => parts.reduce((t, p) => t + lineAmount(p.qty, p.priceCents), 0);

// visitId and part tie a draft line to its werkbon; `of` is what was open when the line was made.
const draftLine = (visitId, p) => ({
  desc: p.desc, qty: decStr(p.qty), unit: p.unit, price: centsStr(p.priceCents), visitId, part: p.part, of: p.qty,
});

export const linesFromVisits = (state, visits) => visits.flatMap((v) => openParts(state, v).map((p) => draftLine(v.id, p)));

// A line emptied completely is left out of the invoice.
const isFilled = (l) => Boolean(l.desc.trim() || String(l.price).trim());

/** Quantities of werkbon parts on the draft, keyed by werkbon and part. */
function draftQuantities(draft) {
  const out = new Map();
  for (const l of draft.lines) {
    const qty = parseDecimal(l.qty);
    if (!l.visitId || !isFilled(l) || !(qty > 0)) continue;
    const key = JSON.stringify([l.visitId, l.part]);
    out.set(key, { visitId: l.visitId, part: l.part, qty: milli((out.get(key)?.qty || 0) + qty) });
  }
  return out;
}

/** What stays "nog te factureren" if the draft is made final as it is. A draft for an offerte covers all. */
export function draftRest(state, draft) {
  if (!draft.parts || draft.quoteId) return [];
  const used = draftQuantities(draft);
  return draft.visitIds.flatMap((id) => {
    const visit = state.visits.find((v) => v.id === id);
    if (!visit) return [];
    return openParts(state, visit)
      .map((p) => ({ ...p, visitId: id, date: visit.date, qty: milli(p.qty - (used.get(JSON.stringify([id, p.part]))?.qty || 0)) }))
      .filter((p) => p.qty > 0);
  });
}

/** Puts what draftRest reports back on the draft. */
export function addRest(state, draft, rest) {
  const line = draft.lines.find((l) => l.visitId === rest.visitId && l.part === rest.part);
  if (line) {
    const qty = parseDecimal(line.qty);
    line.qty = decStr((qty > 0 ? qty : 0) + rest.qty);
    return;
  }
  const visit = state.visits.find((v) => v.id === rest.visitId);
  const part = openParts(state, visit).find((p) => p.part === rest.part);
  draft.lines.push({ ...draftLine(visit.id, part), qty: decStr(rest.qty) });
}

export function makeDraft(state, clientId, visitIds, today) {
  const visits = visitIds.map((id) => state.visits.find((v) => v.id === id)).filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
  return {
    clientId,
    visitIds: visits.map((v) => v.id),
    // Marks a draft whose lines say which part of a werkbon they bill.
    parts: true,
    date: today,
    dueDate: addDays(today, state.settings.paymentDays),
    dueEdited: false,
    workDate: '',
    vatMode: state.settings.vatMode,
    lines: visits.length ? linesFromVisits(state, visits) : [{ desc: '', qty: '1', unit: 'stuk', price: '' }],
  };
}

/** A draft that puts everything still open on a werkbon on an invoice for nothing. */
export function makeFreeDraft(state, visitId, today) {
  const visit = state.visits.find((v) => v.id === visitId);
  const draft = makeDraft(state, visit.clientId, [visitId], today);
  for (const line of draft.lines) line.price = '0';
  return draft;
}

/* ---------- offertes ---------- */

// An offerte is a price proposed before the work. It never uses an invoice number.
export const quoteNumber = (year, seq) => `OFF-${year}-${String(seq).padStart(3, '0')}`;

export function newQuote(state, { clientId, title, today }) {
  const year = Number(today.slice(0, 4));
  const seq = state.quotes.filter((q) => q.year === year).reduce((m, q) => Math.max(m, q.seq), 0) + 1;
  return {
    id: newId('o'), number: quoteNumber(year, seq), year, seq, clientId, title,
    date: today, validUntil: addDays(today, 30), vatMode: state.settings.vatMode,
    lines: [], status: 'open', decided: '', invoiceId: null,
  };
}

/** Approved and not on a real invoice (a proef invoice releases it once proefmodus is off). */
export function isQuoteBillable(state, quote) {
  if (quote.status !== 'accepted') return false;
  if (!quote.invoiceId) return true;
  const inv = state.invoices.find((i) => i.id === quote.invoiceId);
  return !inv || (inv.proef && !state.settings.proef);
}

export const billableQuotes = (state, clientId) =>
  state.quotes.filter((q) => (!clientId || q.clientId === clientId) && isQuoteBillable(state, q));

/** 'open' | 'expired' | 'accepted' | 'invoiced' | 'declined' */
export function quoteStatusKey(state, quote, today) {
  if (quote.status === 'accepted') return isQuoteBillable(state, quote) ? 'accepted' : 'invoiced';
  if (quote.status === 'declined') return 'declined';
  return quote.validUntil && quote.validUntil < today ? 'expired' : 'open';
}

/* A werkbon made for an offerte carries `quoteId` (null once unlinked). Its work is in the offerte's price. */

/** The offerte a werkbon belongs to: linked to it, or invoiced together with it. */
export function quoteOfVisit(state, visit) {
  const id = visit.quoteId || visitInvoices(state, visit).find((i) => i.quoteId)?.quoteId;
  return id ? state.quotes.find((q) => q.id === id) || null : null;
}

/** The linked offerte whose price still has to be invoiced: this werkbon is not charged on its own. */
export function coveringQuote(state, visit) {
  const quote = visit.quoteId ? state.quotes.find((q) => q.id === visit.quoteId) : null;
  return quote && isQuoteBillable(state, quote) && !visitInvoices(state, visit).length ? quote : null;
}

/** All werkbonnen of an offerte, oldest first. */
export function visitsOfQuote(state, quote) {
  const invoiced = state.invoices.find((i) => i.id === quote.invoiceId)?.visitIds || [];
  return state.visits.filter((v) => v.status !== 'deleted' && (v.quoteId === quote.id || invoiced.includes(v.id)))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Links a werkbon to an approved offerte of the same client, or unlinks it with null. */
export function linkQuote(state, visit, quoteId) {
  if (visitInvoices(state, visit).length) return false;
  if (quoteId) {
    const quote = state.quotes.find((q) => q.id === quoteId);
    if (!quote || quote.clientId !== visit.clientId || !isQuoteBillable(state, quote)) return false;
  }
  visit.quoteId = quoteId || null;
  visit.touched = true;
  return true;
}

/** The invoice draft for an approved offerte. The werkbonnen are covered by its price: no extra lines. */
export function makeQuoteDraft(state, quoteId, visitIds, today) {
  const quote = state.quotes.find((q) => q.id === quoteId);
  return {
    ...makeDraft(state, quote.clientId, visitIds, today),
    quoteId,
    vatMode: quote.vatMode,
    lines: quote.lines.map(({ desc, qty, unit, price }) => ({ desc, qty, unit, price })),
  };
}

/* ---------- voorschotten ---------- */

// An offerte can be invoiced in parts: one or more voorschotten and then one final invoice. Only the
// final one closes the offerte (quote.invoiceId) and takes the werkbonnen. A voorschot invoice carries
// `deposit` (the percentage), the final one `deducted` (what the voorschotten already charged).

/** The voorschot invoices of an offerte, oldest first. Proef ones stop counting once proefmodus is off. */
export const depositsOfQuote = (state, quote) => state.invoices.filter(
  (i) => i.quoteId === quote.id && i.deposit && (!i.proef || state.settings.proef),
);

export const depositPercent = (state, quote) => milli(depositsOfQuote(state, quote).reduce((t, i) => t + i.deposit, 0));

function depositLine(quote, percent) {
  const { subtotalCents } = totals(parseLines(quote.lines), quote.vatMode);
  const what = `offerte ${quote.number}${quote.title ? ` – ${quote.title}` : ''}`;
  return {
    desc: `Voorschot ${decStr(percent)}% op ${what} (${euro(subtotalCents)} excl. btw)`,
    qty: '1', unit: '', price: centsStr(roundHalf((subtotalCents * percent) / 100)),
  };
}

function checkPercent(state, quote, percent) {
  const left = milli(100 - depositPercent(state, quote));
  if (!(percent > 0)) throw new Error('Vul een percentage in.');
  if (percent >= left) throw new Error(`Een voorschot moet onder ${decStr(left)}% blijven. Wil je alles aanrekenen, kies dan "Factuur maken".`);
}

export function makeDepositDraft(state, quoteId, percent, today) {
  const quote = state.quotes.find((q) => q.id === quoteId);
  checkPercent(state, quote, percent);
  return {
    ...makeDraft(state, quote.clientId, [], today),
    quoteId,
    deposit: percent,
    vatMode: quote.vatMode,
    lines: [depositLine(quote, percent)],
  };
}

/** The btw rule of a voorschot holds for every later invoice of the same offerte. */
export function lockedVatMode(state, draft) {
  const quote = draft.quoteId ? state.quotes.find((q) => q.id === draft.quoteId) : null;
  return (quote && depositsOfQuote(state, quote)[0]?.vatMode) || null;
}

/**
 * The amounts of a draft, and the lines the voorschotten take off it. The btw of the final invoice is
 * the btw on everything minus what was already charged, so all invoices together match to the cent.
 */
export function draftTotals(state, draft, lines) {
  const gross = totals(lines, draft.vatMode);
  const quote = draft.quoteId && !draft.deposit ? state.quotes.find((q) => q.id === draft.quoteId) : null;
  const deducted = (quote ? depositsOfQuote(state, quote) : []).map((i) => ({
    invoiceId: i.id, number: i.number, date: i.date, subtotalCents: i.subtotalCents, vatCents: i.vatCents,
  }));
  const off = deducted.map((d) => ({
    desc: `Al aangerekend: voorschot op factuur ${d.number} van ${fmtDate(d.date)}`,
    qty: 1, unit: '', priceCents: -d.subtotalCents, amountCents: -d.subtotalCents,
  }));
  const subtotalCents = gross.subtotalCents - deducted.reduce((t, d) => t + d.subtotalCents, 0);
  const vatCents = gross.vatCents - deducted.reduce((t, d) => t + d.vatCents, 0);
  return { gross, deducted, off, rate: gross.rate, subtotalCents, vatCents, totalCents: subtotalCents + vatCents };
}

/* ---------- offerte against werkbonnen ---------- */

const HOUR_UNIT = /^(u|uur|uren|h|hr|manuur|manuren|werkuur|werkuren)\.?$/i;
const isHourLine = (l) => HOUR_UNIT.test(String(l.unit).trim());
const materialKey = (name, unit) => JSON.stringify([String(name).trim().toLowerCase(), String(unit).trim().toLowerCase()]);
const sumQty = (lines) => milli(lines.reduce((t, l) => t + (parseDecimal(l.qty) > 0 ? parseDecimal(l.qty) : 0), 0));

/**
 * For a draft from an offerte: the hours and materials the offerte foresaw, what the werkbonnen on the
 * draft registered, and what the draft charges now. Werkbon time is clock time: two people working
 * together count once, `team` says how many werkbonnen had more than one.
 */
export function compareQuote(state, draft) {
  const quote = state.quotes.find((q) => q.id === draft.quoteId);
  if (!quote || draft.deposit) return null;
  const visits = draft.visitIds.map((id) => state.visits.find((v) => v.id === id)).filter(Boolean);
  if (!visits.length) return null;
  const rows = [];
  const offered = quote.lines.filter(isFilled);

  const worked = milli(visits.reduce((t, v) => t + v.minutes, 0) / 60);
  const hourLines = offered.filter(isHourLine);
  if (worked || hourLines.length) {
    rows.push({
      key: 'hours', name: 'Werkuren', unit: 'uur',
      offered: hourLines.length ? sumQty(hourLines) : null,
      worked,
      charged: sumQty(draft.lines.filter(isHourLine)),
      prices: new Set(hourLines.map((l) => parseCents(l.price))).size,
    });
  }

  const materials = new Map();
  for (const v of visits) {
    for (const m of v.materials) {
      const key = materialKey(m.name, m.unit);
      const row = materials.get(key) || { key, name: m.name, unit: m.unit, worked: 0, priceCents: m.priceCents };
      row.worked = milli(row.worked + m.qty);
      materials.set(key, row);
    }
  }
  const lineKey = (l) => materialKey(l.desc.replace(/^Meerwerk: /, ''), l.unit);
  for (const l of offered) {
    const key = lineKey(l);
    // Only a material from the list can be recognised in the offerte without a werkbon.
    if (!materials.has(key) && !isHourLine(l) && state.settings.materials.some((m) => materialKey(m.name, m.unit) === key)) {
      materials.set(key, { key, name: l.desc.trim(), unit: l.unit.trim(), worked: 0, priceCents: parseCents(l.price) });
    }
  }
  for (const row of materials.values()) {
    const mine = offered.filter((l) => lineKey(l) === row.key);
    rows.push({
      ...row,
      offered: mine.length ? sumQty(mine) : null,
      charged: sumQty(draft.lines.filter((l) => lineKey(l) === row.key)),
      prices: new Set(mine.map((l) => parseCents(l.price))).size,
    });
  }

  return {
    quote,
    rows,
    team: visits.filter((v) => (v.staff?.length || 0) > 1).length,
    untimed: visits.filter((v) => !v.minutes).length,
    open: visitsOfQuote(state, quote).filter((v) => v.status === 'open').length,
  };
}

/** A row can be put on the invoice when it is clear at which price. */
export const canTakeWorked = (row) => row.worked > 0 && row.charged !== row.worked
  && (row.offered === null ? row.key !== 'hours' : row.prices === 1);

/**
 * Makes the draft charge what the werkbonnen registered. Extra work goes on a line of its own, so the
 * client sees what came on top of the offerte; less work lowers the lines that are there.
 */
export function takeWorked(state, draft, row) {
  const match = (l) => (row.key === 'hours' ? isHourLine(l) : materialKey(l.desc.replace(/^Meerwerk: /, ''), l.unit) === row.key);
  const mine = draft.lines.filter(match);
  let diff = milli(row.worked - sumQty(mine));
  const extra = mine.find((l) => l.extra);
  if (diff > 0) {
    if (extra) extra.qty = decStr(sumQty([extra]) + diff);
    else {
      const price = mine[0]?.price ?? centsStr(row.key === 'hours' ? clientRate(state, draft.clientId) : row.priceCents);
      const name = row.key === 'hours' ? 'Meerwerk: werkuren' : mine.length ? `Meerwerk: ${row.name}` : row.name;
      draft.lines.push({ id: newId('l'), desc: name, qty: decStr(diff), unit: mine[0]?.unit ?? row.unit, price, extra: true });
    }
    return;
  }
  // The extra line goes first, then the last lines of the offerte.
  for (const l of [...mine].sort((a, b) => Boolean(a.extra) - Boolean(b.extra)).reverse()) {
    const qty = sumQty([l]);
    const off = Math.min(qty, -diff);
    l.qty = decStr(qty - off);
    diff = milli(diff + off);
    if (l.qty === '0') draft.lines.splice(draft.lines.indexOf(l), 1);
    if (!diff) return;
  }
}

/** How much more the draft charges than the offerte, excl. btw; 0 when it does not. */
export function aboveQuote(state, draft) {
  const quote = state.quotes.find((q) => q.id === draft.quoteId);
  if (!quote || draft.deposit) return 0;
  const sum = (lines) => lines.reduce((t, l) => {
    const qty = parseDecimal(l.qty);
    const price = parseCents(l.price);
    return Number.isNaN(qty) || Number.isNaN(price) ? t : t + lineAmount(qty, price);
  }, 0);
  return Math.max(0, sum(draft.lines) - sum(quote.lines));
}

export function parseLines(draftLines) {
  return draftLines
    .filter((l) => l.desc.trim() || String(l.price).trim())
    .map((l, i) => {
      const qty = parseDecimal(l.qty);
      const priceCents = parseCents(l.price);
      if (!l.desc.trim()) throw new Error(`Lijn ${i + 1}: vul een omschrijving in.`);
      if (Number.isNaN(qty)) throw new Error(`Lijn ${i + 1}: het aantal is geen geldig getal.`);
      if (Number.isNaN(priceCents)) throw new Error(`Lijn ${i + 1}: de prijs is geen geldig getal.`);
      return { desc: l.desc.trim(), qty, unit: l.unit.trim(), priceCents, amountCents: lineAmount(qty, priceCents) };
    });
}

/** Turns the draft into a numbered invoice with snapshots. Throws (without changes) if invalid. */
/** What every invoice needs to name its sender and to be paid. Returns the keys that are still empty. */
export function missingCompanyFields(company) {
  return ['name', 'street', 'zip', 'city', 'vat', 'iban'].filter((key) => !String(company?.[key] ?? '').trim());
}

/** True unless the account number cannot be right. Empty is not this check's business. */
export function ibanLooksRight(value) {
  const iban = String(value ?? '').replace(/\s/g, '').toUpperCase();
  if (!iban) return true;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(iban) || (iban.startsWith('BE') && iban.length !== 16)) return false;
  const digits = (iban.slice(4) + iban.slice(0, 4)).replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  return [...digits].reduce((rest, d) => (rest * 10 + Number(d)) % 97, 0) === 1;
}

/** Checks a Belgian VAT number. Numbers of other countries are left alone. */
export function vatLooksRight(value) {
  const vat = String(value ?? '').replace(/[\s.\-]/g, '').toUpperCase();
  if (!vat || /^(?!BE)[A-Z]{2}/.test(vat)) return true;
  const digits = vat.replace(/^BE/, '');
  return /^[01]\d{9}$/.test(digits) && 97 - (Number(digits.slice(0, 8)) % 97) === Number(digits.slice(8));
}

/** A quiet hint under a company field, or nothing. */
export function companyHint(key, value) {
  if (key === 'iban' && !ibanLooksRight(value)) return 'Kijk je IBAN nog eens na.';
  if (key === 'vat' && !vatLooksRight(value)) return 'Kijk je btw-nummer nog eens na.';
  return '';
}

export function finaliseInvoice(state, draft) {
  const { settings } = state;
  const proef = settings.proef;
  const client = state.clients.find((c) => c.id === draft.clientId);
  if (!client) throw new Error('Kies een klant.');
  if (!isDate(draft.date)) throw new Error('Kies een factuurdatum.');
  if (!isDate(draft.dueDate) || draft.dueDate < draft.date) throw new Error('De vervaldag kan niet voor de factuurdatum liggen.');
  const quote = draft.quoteId ? state.quotes.find((q) => q.id === draft.quoteId) : null;
  if (draft.quoteId && (!quote || quote.clientId !== client.id || !isQuoteBillable(state, quote))) {
    throw new Error('De offerte van dit concept is niet meer beschikbaar. Verwijder het concept en begin opnieuw.');
  }
  // A voorschot always follows the offerte as it is now.
  if (draft.deposit) checkPercent(state, quote, draft.deposit);
  const lines = parseLines(draft.deposit ? [depositLine(quote, draft.deposit)] : draft.lines);
  if (!lines.length) throw new Error('Voeg minstens één lijn toe.');
  const locked = lockedVatMode(state, draft);
  if (locked && draft.vatMode !== locked) throw new Error('Kies dezelfde btw als op de voorschotfactuur.');
  const sums = draftTotals(state, draft, lines);
  if (sums.deducted.length && sums.subtotalCents < 0) {
    throw new Error('Het voorschot is hoger dan dit bedrag. Daarvoor is een creditnota nodig, en die kan deze app nog niet maken.');
  }
  if (draft.vatMode === 'reverse' && !client.vat.trim()) throw new Error('Btw verlegd kan enkel als de klant een btw-nummer heeft.');
  const gone = 'Een werkbon in dit concept is niet meer beschikbaar. Verwijder het concept en begin opnieuw.';
  let visits = draft.visitIds.map((id) => state.visits.find((v) => v.id === id));
  if (visits.some((v) => !v || v.clientId !== client.id || !isBillable(state, v))) throw new Error(gone);
  // The offerte's price already holds this work: invoicing it on its own would charge it twice.
  const covered = !draft.quoteId && visits.map((v) => coveringQuote(state, v)).find(Boolean);
  if (covered) throw new Error(`Een werkbon hoort bij offerte ${covered.number}. Factureer de offerte, of maak de werkbon eerst los van de offerte.`);
  // A draft from before partial invoicing carries the whole werkbon.
  if (!draft.parts && visits.some((v) => visitInvoices(state, v).length)) throw new Error(gone);
  // Without an offerte only the chosen quantities are billed; the rest of a werkbon stays open.
  let billed = null;
  if (draft.parts && !draft.quoteId) {
    // Something invoiced elsewhere since this draft was made must not be charged twice.
    for (const l of draft.lines) {
      if (!l.visitId || !isFilled(l)) continue;
      const visit = visits.find((v) => v.id === l.visitId);
      const open = visit && openParts(state, visit).find((p) => p.part === l.part);
      if (!open || open.qty < l.of) throw new Error(gone);
    }
    billed = [...draftQuantities(draft).values()];
    visits = visits.filter((v) => billed.some((b) => b.visitId === v.id));
  }
  const year = Number(draft.date.slice(0, 4));
  if (!proef) {
    const c = settings.company;
    if (c.example) throw new Error('De bedrijfsgegevens zijn nog voorbeeldgegevens. Vul je eigen gegevens in bij Bedrijfsgegevens.');
    if (![c.name, c.street, c.zip, c.city, c.vat, c.iban].every((x) => x.trim())) {
      throw new Error('Vul eerst naam, adres, btw-nummer en IBAN in bij Bedrijfsgegevens.');
    }
    if (![client.street, client.zip, client.city].every((x) => x.trim())) throw new Error('Vul eerst het adres van de klant in.');
    const last = state.invoices.filter((i) => !i.proef).reduce((m, i) => (i.date > m ? i.date : m), '');
    if (draft.date < last) throw new Error(`De factuurdatum kan niet vroeger zijn dan je laatste factuur (${fmtDate(last)}).`);
  }
  const seq = proef ? settings.proefNext : nextSeq(state, year);
  const workDates = [...new Set(visits.map((v) => v.date))].sort();
  if (!workDates.length && isDate(draft.workDate)) workDates.push(draft.workDate);
  const { example, ...company } = settings.company;
  const invoice = {
    id: newId('f'),
    proef,
    year,
    seq,
    number: proef ? proefNumber(seq) : invoiceNumber(year, seq),
    // Proef invoices use their own range so their reference never matches a real one.
    ogm: structuredComm(proef ? 9999 : year, seq),
    date: draft.date,
    dueDate: draft.dueDate,
    workDates,
    company: { ...company, logoId: settings.logoId },
    client: {
      id: client.id, name: client.name, contact: client.contact, street: client.street,
      zip: client.zip, city: client.city, vat: client.vat,
    },
    lines: [...lines, ...sums.off],
    vatMode: draft.vatMode,
    rate: sums.rate,
    subtotalCents: sums.subtotalCents,
    vatCents: sums.vatCents,
    totalCents: sums.totalCents,
    ...(draft.deposit ? { deposit: draft.deposit } : {}),
    ...(sums.deducted.length ? { deducted: sums.deducted } : {}),
    footer: settings.footer,
    visitIds: visits.map((v) => v.id),
    ...(billed ? { billed } : {}),
    paid: null,
    ...(quote ? { quoteId: quote.id, quoteNumber: quote.number } : {}),
  };
  // Nothing to collect, so it never shows up as unpaid.
  if (!invoice.totalCents) invoice.paid = invoice.date;
  // A voorschot leaves the offerte and its werkbonnen open for the final invoice.
  const closes = quote && !draft.deposit;
  if (closes) quote.invoiceId = invoice.id;
  if (proef) settings.proefNext = seq + 1;
  else settings.counters[year] = seq + 1;
  // Linked werkbonnen not done yet fall under this price too, so they are never charged afterwards.
  const linked = closes ? state.visits.filter((v) => v.status !== 'deleted' && v.quoteId === quote.id
    && !visitInvoices(state, v).length && !visits.includes(v)) : [];
  state.invoices.push(invoice);
  for (const v of [...visits, ...linked]) {
    // A proef invoice never hides a real one: older versions of the app only look at this field.
    const real = proef && state.invoices.some((i) => i.id === v.invoiceId && !i.proef);
    if (!real) v.invoiceId = invoice.id;
  }
  return invoice;
}

const town = (x) => [x.zip, x.city].filter(Boolean).join(' ');
const companyBlock = (c) => ({
  name: c.name,
  lines: [c.street, town(c), c.vat && `Btw ${c.vat}`, c.iban && `IBAN ${c.iban}`, c.bic && `BIC ${c.bic}`, c.phone, c.email].filter(Boolean),
});
const customerBlock = (k) => ({
  name: k.name,
  lines: [k.contact && `t.a.v. ${k.contact}`, k.street, town(k), k.vat && `Btw ${k.vat}`].filter(Boolean),
});
const TABLE_HEAD = ['Omschrijving', 'Aantal', 'Prijs excl.', 'Bedrag'];
const tableRows = (lines) => lines.map((l) => [l.desc, `${decStr(l.qty)} ${l.unit}`, euro(l.priceCents), euro(l.amountCents)]);
const totalRows = (t, label) => [['Subtotaal', euro(t.subtotalCents)], [`Btw ${t.rate}%`, euro(t.vatCents)], [label, euro(t.totalCents)]];

/** Everything printed on an invoice, as text; the screen and the PDF both use this. */
export function invoiceText(inv) {
  const c = inv.company;
  return {
    heading: 'Factuur',
    title: `Factuur ${inv.number}`,
    watermark: inv.proef ? 'PROEF – geen geldige factuur' : '',
    company: companyBlock(c),
    customer: customerBlock(inv.client),
    meta: [
      ['Nummer', inv.number], ['Factuurdatum', fmtDate(inv.date)], ['Vervaldag', fmtDate(inv.dueDate)],
      ...(inv.workDates.length ? [['Datum werken', inv.workDates.map(fmtDate).join(', ')]] : []),
      ...(inv.quoteNumber ? [['Offerte', inv.quoteNumber]] : []),
    ],
    head: TABLE_HEAD,
    rows: tableRows(inv.lines),
    totals: totalRows(inv, 'Te betalen'),
    vatText: VAT_TEXT[inv.vatMode] || '',
    payment: {
      before: !inv.totalCents ? 'Niets te betalen. Mededeling: ' : `Gelieve ${euro(inv.totalCents)} te betalen voor ${fmtDate(inv.dueDate)}${c.iban ? ` op ${c.iban}` : ''} met vermelding van de gestructureerde mededeling `,
      ogm: inv.ogm,
    },
    footer: inv.footer || '',
  };
}

/** The same for an offerte, built from the current company and client data. Throws on a bad line. */
export function quoteText(state, quote) {
  const lines = parseLines(quote.lines);
  if (!lines.length) throw new Error('Voeg minstens één lijn toe.');
  const c = state.settings.company;
  const client = state.clients.find((x) => x.id === quote.clientId);
  return {
    heading: 'Offerte',
    title: `Offerte ${quote.number}`,
    watermark: c.example ? 'VOORBEELD' : '',
    company: companyBlock(c),
    customer: customerBlock(client || { name: '' }),
    meta: [
      ['Nummer', quote.number], ['Datum', fmtDate(quote.date)],
      ...(isDate(quote.validUntil) ? [['Geldig tot', fmtDate(quote.validUntil)]] : []),
    ],
    subject: quote.title,
    head: TABLE_HEAD,
    rows: tableRows(lines),
    totals: totalRows(totals(lines, quote.vatMode), 'Totaalprijs'),
    vatText: VAT_TEXT[quote.vatMode] || '',
    payment: null,
    closing: ['Dit is een offerte, geen factuur: je hoeft nu niets te betalen.', signedLine('Voor akkoord', quoteSignature(quote))],
    signature: quoteSignature(quote),
    footer: '',
  };
}

/** The werkbon as the client signs it: what was done, without prices or internal remarks. */
export function werkbonText(state, visit) {
  const c = state.settings.company;
  const client = state.clients.find((x) => x.id === visit.clientId);
  const time = visit.minutes ? `${decStr(visit.minutes / 60)} uur` : '';
  return {
    heading: 'Werkbon',
    title: `Werkbon ${visit.date}`,
    watermark: c.example ? 'VOORBEELD' : '',
    company: companyBlock(c),
    customer: customerBlock(client || { name: '' }),
    meta: [['Datum', fmtDate(visit.date)], ...(time ? [['Gewerkte tijd', time]] : [])],
    subject: '',
    head: ['Uitgevoerd werk', 'Aantal'],
    rows: [
      [visit.desc, time || '1 beurt'],
      ...visit.checklist.filter((x) => x.done && x.text !== visit.desc).map((x) => [x.text, '']),
      ...visit.materials.map((m) => [m.name, `${decStr(m.qty)} ${m.unit}`]),
    ],
    totals: [],
    vatText: '',
    payment: null,
    closing: ['Dit is een werkbon, geen factuur.', signedLine('Voor uitvoering van het werk', visitSignature(visit))],
    signature: visitSignature(visit),
    footer: '',
  };
}

/* ---------- signatures ---------- */

// A client's signature drawn on the screen: { name, date, path, of }. `of` is what was on the document
// when it was signed, so a signature never stays under other work or other amounts.
export const SIGN_WIDTH = 600;
export const SIGN_HEIGHT = 200;

const signedLine = (start, sig) => (sig ? `${start} ondertekend door ${sig.name} op ${fmtDate(sig.date)}:` : `${start} (naam, datum en handtekening):`);

export const visitContent = (v) => JSON.stringify([
  v.date, v.desc, v.minutes, v.materials.map((m) => [m.name, m.unit, m.qty]), v.checklist.filter((c) => c.done).map((c) => c.text),
]);

/** The signature that still holds, or null. */
export const quoteSignature = (quote) => (quote.signature && quote.signature.of === quoteContent(quote) ? quote.signature : null);
export const visitSignature = (visit) => (visit.status === 'done' && visit.signature && visit.signature.of === visitContent(visit) ? visit.signature : null);

/** Strokes as 'x y,x y;x y,x y'. One string, so synchronisation never mixes two signatures. */
export const signaturePath = (strokes) => strokes.filter((s) => s.length)
  .map((s) => s.map(([x, y]) => `${Math.round(x)} ${Math.round(y)}`).join(',')).join(';');

export const signatureStrokes = (path) => String(path || '').split(';')
  .map((s) => s.split(',').map((p) => p.split(' ').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite)))
  .filter((s) => s.length);

/** A dot or a short scratch is a mistap, not a signature. */
export const isDrawn = (strokes) => strokes.reduce((total, s) => total
  + s.slice(1).reduce((t, [x, y], i) => t + Math.hypot(x - s[i][0], y - s[i][1]), 0), 0) >= 80;

/** A signature on an offerte is the client's approval. */
export function signQuote(quote, signature) {
  quote.signature = signature;
  if (quote.status !== 'accepted') Object.assign(quote, { status: 'accepted', decided: signature.date });
}

/** Taking back or refusing an approval also removes the signature that gave it. */
export function setQuoteStatus(quote, status, today) {
  Object.assign(quote, { status, decided: status === 'open' ? '' : today });
  if (status !== 'accepted') delete quote.signature;
}

/* ---------- reminders ---------- */

/**
 * The number as WhatsApp wants it: country code, digits only. Without + or 00 it is read as Belgian.
 * `mobile` is false only for a Belgian fixed line. Null when the number cannot be read.
 */
export function phoneInfo(phone) {
  let s = String(phone ?? '').trim().replace(/\(\s*0\s*\)/g, '').replace(/[\s./()\u00a0-]/g, '');
  if (s.startsWith('00')) s = `+${s.slice(2)}`;
  if (!/^\+?\d+$/.test(s)) return null;
  let number;
  if (s.startsWith('+')) number = s.slice(1).replace(/^320/, '32');
  else if (/^04\d{8}$/.test(s) || /^0[1-9]\d{7}$/.test(s)) number = `32${s.slice(1)}`;
  else if (/^4\d{8}$/.test(s) || /^32(4\d{8}|[1-9]\d{7})$/.test(s)) number = s.startsWith('32') ? s : `32${s}`;
  else return null;
  if (number.startsWith('32')) {
    if (!/^32(4\d{8}|[1-9]\d{7})$/.test(number)) return null;
    return { number, mobile: number.length === 11 };
  }
  return /^[1-9]\d{7,14}$/.test(number) ? { number, mobile: true } : null;
}

export const canRemindQuote = (state, quote, today) => quoteStep(state, quote, today) === 'sent';
export const canRemindInvoice = (invoice, today) => !invoice.paid && invoice.totalCents > 0 && invoice.dueDate < today;

/** When the last reminder was opened. One from before the offerte was sent again no longer counts. */
export const quoteReminded = (quote) => (quote.reminded && quote.reminded >= quote.sent ? quote.reminded : null);

export function markReminded(item, date) {
  item.reminded = date || null;
}

const greeting = (client) => `Dag ${client.contact || client.name},`;

// Deliberately no costs or interest: the law has rules for those.
export function quoteReminder(state, quote, today) {
  const client = state.clients.find((c) => c.id === quote.clientId) || { name: '' };
  const total = euro(totals(parseLines(quote.lines), quote.vatMode).totalCents);
  const what = `offerte ${quote.number}${quote.title ? ` voor ${quote.title}` : ''} (${total})`;
  const expired = quoteStatusKey(state, quote, today) === 'expired';
  return {
    subject: `Offerte ${quote.number}`,
    body: [
      greeting(client),
      expired
        ? `Op ${fmtDate(quote.sent)} stuurde ik je ${what}. Die was geldig tot ${fmtDate(quote.validUntil)}. Heb je nog interesse, laat het dan gerust weten, dan bekijk ik ze opnieuw.`
        : `Op ${fmtDate(quote.sent)} stuurde ik je ${what}. Heb je nog vragen, of mag ik het werk inplannen? Laat het gerust weten.`,
      `Groeten,\n${state.settings.company.name || 'je tuinman'}`,
    ].join('\n\n'),
  };
}

export function invoiceReminder(invoice) {
  const c = invoice.company;
  return {
    subject: `Herinnering factuur ${invoice.number}`,
    body: [
      greeting(invoice.client),
      `Een vriendelijke herinnering: factuur ${invoice.number} van ${fmtDate(invoice.date)} (${euro(invoice.totalCents)}) verviel op ${fmtDate(invoice.dueDate)} en staat bij mij nog open.`,
      `Wil je het bedrag overschrijven${c.iban ? ` op ${c.iban}` : ''} met de mededeling ${invoice.ogm}? Heb je intussen al betaald, dan mag je dit bericht negeren.`,
      `Alvast bedankt,\n${c.name || 'je tuinman'}`,
    ].join('\n\n'),
  };
}

/* ---------- follow-up ---------- */

// The app cannot see whether a message really left, so "sent" is a mark the gardener can set and undo.
// An offerte that changed after it was sent counts as not sent.
export const quoteContent = (q) => JSON.stringify([q.title, q.date, q.validUntil, q.vatMode, q.lines.map((l) => [l.desc, l.qty, l.unit, l.price])]);
export const isQuoteSent = (quote) => Boolean(quote.sent) && quote.sentAs === quoteContent(quote);

export function markQuoteSent(quote, date) {
  Object.assign(quote, { sent: date || null, sentAs: date ? quoteContent(quote) : null });
}

/** 'draft' | 'sent' | 'accepted' | 'workorder' | 'invoiced' | 'declined' */
export function quoteStep(state, quote, today) {
  const key = quoteStatusKey(state, quote, today);
  if (key === 'invoiced' || key === 'declined') return key;
  if (key === 'accepted') return visitsOfQuote(state, quote).length ? 'workorder' : 'accepted';
  return isQuoteSent(quote) ? 'sent' : 'draft';
}

/** 'unsent' | 'sent' | 'overdue' | 'paid' */
export function invoiceStep(inv, today) {
  if (inv.paid) return 'paid';
  if (!inv.sent) return 'unsent';
  return invoiceStatusKey(inv, today) === 'overdue' ? 'overdue' : 'sent';
}

/* ---------- state and backup ---------- */

export function defaultState() {
  return {
    version: 1,
    rev: 0,
    settings: {
      company: { name: '', street: '', zip: '', city: '', vat: '', iban: '', bic: '', phone: '', email: '', example: false },
      logoId: null,
      rateCents: 4500,
      paymentDays: 14,
      vatMode: '21',
      footer: '',
      counters: {},
      proef: true,
      proefNext: 1,
      materials: [],
      lastBackup: null,
      welcomed: false,
    },
    clients: [], tasks: [], visits: [], invoices: [], quotes: [], staff: [],
    draft: null, timer: null, rain: null,
  };
}

const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

// Keeps the value only when it has the same type as the default.
function fill(def, raw) {
  const out = { ...def };
  if (!isObj(raw)) return out;
  for (const key of Object.keys(raw)) {
    if (key === '__proto__') continue;
    if (!(key in def) || def[key] === null) out[key] = raw[key];
    else if (Array.isArray(def[key])) out[key] = Array.isArray(raw[key]) ? raw[key] : def[key];
    else if (isObj(def[key])) out[key] = isObj(raw[key]) ? { ...def[key], ...raw[key] } : def[key];
    else if (typeof raw[key] === typeof def[key]) out[key] = raw[key];
  }
  return out;
}

const CLIENT = { id: '', name: '', contact: '', street: '', zip: '', city: '', phone: '', email: '', vat: '', notes: '', archived: false, rateCents: null, materialPrices: {} };
const TASK = { id: '', clientId: '', desc: '', freq: 'w2', months: [], start: '', end: '', since: '', hours: 1, billing: 'fixed', priceCents: 0, checklist: [] };

const STAFF = { id: '', name: '', phone: '', color: '', active: true, removed: false };

// Only kept when it is a list of ids; absent stays absent.
function cleanStaff(item) {
  if (item.staff === undefined) return item;
  if (!Array.isArray(item.staff)) delete item.staff;
  else item.staff = item.staff.filter((id) => typeof id === 'string');
  return item;
}

// A damaged signature is dropped rather than shown.
function cleanSignature(item) {
  const sig = item.signature;
  if (sig !== undefined && !(isObj(sig) && ['name', 'date', 'path', 'of'].every((k) => typeof sig[k] === 'string'))) delete item.signature;
  return item;
}

export function normalizeState(raw) {
  const base = defaultState();
  const s = fill(base, raw);
  s.settings = fill(base.settings, raw?.settings);
  s.settings.company = fill(base.settings.company, raw?.settings?.company);
  const isCents = (n) => Number.isInteger(n) && n >= 0;
  s.clients = s.clients.filter(isObj).map((c) => {
    const out = fill(CLIENT, c);
    out.rateCents = isCents(out.rateCents) ? out.rateCents : null;
    out.materialPrices = Object.fromEntries(Object.entries(out.materialPrices).filter(([, n]) => isCents(n)));
    return out;
  });
  // fill() replaces null by the default, but for an hourly price null means "the client's rate".
  const keepRate = (out, raw) => {
    if (raw.priceCents === null && out.billing === 'hourly') out.priceCents = null;
    return out;
  };
  s.tasks = s.tasks.filter(isObj).map((t) => cleanStaff(keepRate(fill(TASK, t), t)));
  s.staff = s.staff.filter((p) => isObj(p) && typeof p.id === 'string').map((p) => fill(STAFF, p));
  s.quotes = s.quotes.filter(isObj).map((q) => cleanSignature({ ...q, lines: Array.isArray(q.lines) ? q.lines.filter(isObj) : [] }));
  s.visits = s.visits.filter(isObj).map((v) => {
    const out = fill(makeVisit({ id: '' }), v);
    out.photos = { before: out.photos.before || [], after: out.photos.after || [] };
    return cleanSignature(cleanStaff(keepRate(out, v)));
  });
  return s;
}

/** Validates a parsed backup file. Returns { state, photos } or throws. */
export function readBackup(data) {
  const fail = (why) => { throw new Error(`Dit is geen geldige back-up (${why}).`); };
  if (!isObj(data) || data.app !== 'tuinplanner') fail('niet van deze app');
  if (data.version !== 1) fail('onbekende versie');
  const s = data.state;
  if (!isObj(s) || !isObj(s.settings) || !isObj(s.settings.company)) fail('instellingen ontbreken');
  for (const key of ['clients', 'tasks', 'visits', 'invoices']) {
    if (!Array.isArray(s[key]) || !s[key].every((x) => isObj(x) && typeof x.id === 'string')) fail(`${key} beschadigd`);
  }
  if (!s.invoices.every((i) => typeof i.number === 'string' && Array.isArray(i.lines) && i.lines.every(isObj)
    && isObj(i.company) && isObj(i.client) && Array.isArray(i.workDates) && Array.isArray(i.visitIds)
    && isDate(i.date) && Number.isInteger(i.totalCents)
    && (i.billed === undefined || (Array.isArray(i.billed) && i.billed.every((b) => isObj(b)
      && typeof b.visitId === 'string' && typeof b.part === 'string' && Number.isFinite(b.qty)))))) fail('factuur beschadigd');
  if (!s.visits.every((v) => isDate(v.date))) fail('planning beschadigd');
  // Back-ups from before the offertes have none.
  if (s.quotes !== undefined && !(Array.isArray(s.quotes) && s.quotes.every((q) => isObj(q) && typeof q.id === 'string'
    && typeof q.number === 'string' && Array.isArray(q.lines)))) fail('offerte beschadigd');
  // Nor any staff.
  if (s.staff !== undefined && !(Array.isArray(s.staff) && s.staff.every((p) => isObj(p) && typeof p.id === 'string'
    && typeof p.name === 'string'))) fail('personeel beschadigd');
  const photos = isObj(data.photos) ? data.photos : {};
  if (!Object.values(photos).every((p) => typeof p === 'string' && /^data:image\/(png|jpeg);base64,/.test(p))) fail('foto beschadigd');
  return { state: normalizeState(s), photos };
}

/* ---------- example data ---------- */

export function addExampleData(state, today) {
  const s = state.settings;
  if (!s.company.name) {
    s.company = {
      name: 'Tuinen Voorbeeld', street: 'Dorpsstraat 1', zip: '1755', city: 'Gooik', vat: 'BE 0000.000.000',
      iban: 'BE68 5390 0754 7034', bic: '', phone: '0470 00 00 00', email: 'info@voorbeeld.be', example: true,
    };
  }
  if (!pricedMaterials(state).length) {
    for (const [name, unit, priceCents] of [['Meststof', 'zak', 2400], ['Groenafval afvoeren', 'aanhanger', 3500], ['Boomschors', 'zak', 800]]) {
      const known = s.materials.find((m) => sameName(m.name, name) && m.unit === unit);
      if (known) known.priceCents = priceCents;
      else s.materials.push({ id: newId('m'), name, unit, priceCents });
    }
  }
  const all = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  const mon = startOfWeek(today);
  const examples = [
    ['Fam. Peeters', 'Gooik', 'Hond loopt los: eerst aanbellen.', 'Gazon maaien en kanten steken', 'w2', 1.5, 'fixed', 7500, today, ['Gazon gemaaid', 'Kanten gestoken', 'Terras afgeblazen']],
    ['Marc De Smet', 'Pepingen', 'Sleutel van het tuinhuis onder de bloempot.', 'Haag snoeien', 'h', 3, 'hourly', null, today, ['Haag gesnoeid', 'Snoeiafval geladen']],
    ['Praktijk Van Damme', 'Lennik', 'Niet voor de ingang parkeren.', 'Onderhoud voortuin', 'w4', 2, 'fixed', 9000, addDays(mon, 8), []],
    ['VME Parkzicht', 'Halle', '', 'Groenonderhoud', 'w2', 6, 'fixed', 27000, addDays(mon, 9), []],
  ];
  examples.forEach(([name, city, notes, desc, freq, hours, billing, priceCents, start, checklist], i) => {
    const clientId = newId('c');
    state.clients.push({ ...CLIENT, id: clientId, name: `${name} (voorbeeld)`, street: `Voorbeeldstraat ${i + 2}`, zip: '1755', city, phone: `0470 00 00 0${i + 1}`, notes });
    state.tasks.push({ ...TASK, id: newId('t'), clientId, desc, freq, months: [...all], start, since: today, hours, billing, priceCents, checklist });
  });
  s.welcomed = true;
  generateVisits(state, today);
}

/**
 * A separate set of invented data with an offerte, werkbon and factuur in every status. The app shows
 * it without ever saving it, so it cannot mix with real data or use real invoice numbers.
 */
export function demoState(today) {
  const state = defaultState();
  addStandardMaterials(state);
  addExampleData(state, today);
  // Only the hand-made werkbonnen below, so every list stays short.
  state.tasks = [];
  state.visits = [];
  const [a, b, c, d] = state.clients.map((x) => x.id);
  const day = (n) => addDays(today, n);
  const work = (id, clientId, offset, desc, extra = {}) => {
    const visit = makeVisit({ id, clientId, desc, date: day(offset), hours: 3, billing: 'hourly', priceCents: null, touched: true, ...extra });
    state.visits.push(visit);
    return visit;
  };
  const done = { status: 'done', minutes: 180 };
  const offer = (clientId, title, price, extra = {}) => {
    const quote = newQuote(state, { clientId, title, today: day(-12) });
    Object.assign(quote, { lines: [{ id: newId('l'), desc: title, qty: '1', unit: 'stuk', price }], ...extra });
    state.quotes.push(quote);
    return quote;
  };
  const accepted = { status: 'accepted', decided: day(-8) };
  offer(a, 'Nieuwe omheining', '1450');
  markQuoteSent(offer(b, 'Aanleg terras', '2850'), day(-6));
  const signed = offer(c, 'Haag aanplanten', '920', accepted);
  work('demo-v1', d, 5, 'Borders heraanleggen', { quoteId: offer(d, 'Borders heraanleggen', '1340', accepted).id });
  offer(a, 'Vijver opkuisen', '250', { status: 'declined', decided: day(-3) });

  work('demo-v2', a, -2, 'Gazon verticuteren');
  work('demo-v3', b, 0, 'Haag snoeien');
  work('demo-v4', c, -4, 'Onkruid wieden', done);

  const bill = (draft, date, extra) => Object.assign(finaliseInvoice(state, { ...draft, date, dueDate: addDays(date, 14) }), extra);
  const fromWork = (id, clientId, offset, desc, date, extra) => {
    work(id, clientId, offset, desc, done);
    bill(makeDraft(state, clientId, [id], today), date, extra);
  };
  fromWork('demo-v5', d, -5, 'Bladeren ruimen', day(-3), {});
  fromWork('demo-v6', a, -9, 'Snoeiwerk', day(-6), { sent: day(-5) });
  fromWork('demo-v7', b, -35, 'Winterklaar maken', day(-30), { sent: day(-29) });
  fromWork('demo-v8', c, -40, 'Gazon bemesten', day(-38), { sent: day(-38), paid: day(-25) });
  state.staff = [['Jef', 0], ['Noor', 1], ['Sam', 2]]
    .map(([name, color], i) => ({ id: `demo-p${i + 1}`, name, phone: `0470 11 11 1${i + 1}`, color: STAFF_COLORS[color][0], active: true, removed: false }));
  const crew = {
    'demo-v1': ['demo-p3'], 'demo-v2': ['demo-p1'], 'demo-v3': ['demo-p1', 'demo-p2'], 'demo-v4': ['demo-p2'],
    'demo-v5': ['demo-p3'], 'demo-v6': ['demo-p1'], 'demo-v7': ['demo-p2', 'demo-p3'],
  };
  const boundary = offer(b, 'Boomstronk uitfrezen', '380', accepted);
  markQuoteSent(boundary, day(-11));
  bill(makeQuoteDraft(state, boundary.id, [], today), day(-1), {});
  work('demo-v9', d, 0, 'Borders wieden', { hours: 2 });
  for (const v of state.visits) if (crew[v.id]) v.staff = [...crew[v.id]];
  // Signed on screen: one approved offerte and one finished werkbon. One overdue invoice got a reminder.
  const scribble = signaturePath([
    [[70, 140], [110, 60], [128, 52], [122, 110], [104, 160], [150, 96], [176, 90], [170, 132], [200, 120], [236, 92], [232, 134], [268, 118], [300, 100], [318, 128], [356, 108], [410, 112]],
    [[90, 168], [250, 154], [440, 150]],
  ]);
  const sign = (name, offset, of) => ({ name, date: day(offset), path: scribble, of });
  signQuote(signed, sign('Praktijk Van Damme', -8, quoteContent(signed)));
  const bon = state.visits.find((v) => v.id === 'demo-v4');
  bon.signature = sign('Praktijk Van Damme', -4, visitContent(bon));
  markReminded(state.invoices.find((i) => i.visitIds.includes('demo-v7')), day(-3));
  // One werkbon of which only a part is invoiced.
  work('demo-v10', b, -8, 'Hagen scheren', done);
  const part = makeDraft(state, b, ['demo-v10'], today);
  part.lines[0].qty = '1';
  bill(part, day(-7), { sent: day(-7) });
  return state;
}
