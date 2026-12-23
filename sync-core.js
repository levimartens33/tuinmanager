// Shared by app and server: splitting the state into records and three-way merging them.
// No DOM, no storage.
import { hasWork } from './logic.js';

/** Settings that travel between devices. lastBackup and welcomed stay on the device. */
export const SHARED_SETTINGS = [
  'company', 'logoId', 'rateCents', 'paymentDays', 'vatMode', 'footer', 'counters', 'proef', 'proefNext', 'materials', 'materialsSeeded',
];
const LISTS = { client: 'clients', task: 'tasks', visit: 'visits', invoice: 'invoices', quote: 'quotes', staff: 'staff' };
export const TYPES = ['settings', ...Object.keys(LISTS)];

export const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);

export function equal(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => equal(x, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => k in b && equal(a[k], b[k]));
}

/** Map of 'type:id' to the record data (references into the state). */
export function toRecords(state) {
  const out = new Map();
  out.set('settings:settings', Object.fromEntries(SHARED_SETTINGS.filter((k) => state.settings[k] !== undefined).map((k) => [k, state.settings[k]])));
  for (const [type, list] of Object.entries(LISTS)) for (const x of state[list]) out.set(`${type}:${x.id}`, x);
  return out;
}

export const splitKey = (key) => {
  const i = key.indexOf(':');
  return [key.slice(0, i), key.slice(i + 1)];
};

/** Writes one record into the state, keeping object identity so open screens stay valid. */
export function writeRecord(state, key, data) {
  const [type, id] = splitKey(key);
  if (type === 'settings') {
    if (data) for (const k of SHARED_SETTINGS) if (k in data) state.settings[k] = clone(data[k]);
    return;
  }
  const list = state[LISTS[type]];
  if (!list) return;
  const i = list.findIndex((x) => x.id === id);
  if (!data) {
    if (i >= 0) list.splice(i, 1);
  } else if (i < 0) {
    list.push(clone(data));
  } else {
    for (const k of Object.keys(list[i])) if (!(k in data)) delete list[i][k];
    Object.assign(list[i], clone(data));
  }
}

/** What changed in the state since `base` (the last synchronised copy). */
export function localChanges(state, base) {
  const now = toRecords(state);
  const changes = [];
  for (const [key, data] of now) {
    if (!equal(data, base[key])) changes.push({ key, base: base[key] ?? null, data: clone(data) });
  }
  for (const key of Object.keys(base)) {
    if (!now.has(key)) changes.push({ key, base: base[key], data: null });
  }
  return changes;
}

const itemKey = (x) => (isObj(x) ? String(x.id ?? x.text ?? x.name ?? JSON.stringify(x)) : String(x));

/**
 * Three-way merge. `theirs` is what the server has, `mine` what arrives. A value changed on one side
 * only is kept. Changed on both sides: `mine` wins and the other value is reported in `conflicts`.
 */
export function merge(base, theirs, mine, path = [], conflicts = []) {
  if (equal(mine, theirs) || equal(mine, base)) return clone(theirs);
  if (equal(theirs, base)) return clone(mine);
  // Never a mix of two signatures: it is kept or replaced as a whole.
  if (path.at(-1) === 'signature') {
    conflicts.push({ path, kept: clone(mine) ?? null, other: clone(theirs) ?? null });
    return clone(mine);
  }
  if (isObj(theirs) && isObj(mine)) {
    const out = {};
    for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) {
      // A field added by an app update arrives empty from a device that never saw it: that is no edit.
      const added = isObj(base) && !(k in base) && mine[k] === '' && k in theirs;
      const v = added ? clone(theirs[k]) : merge(isObj(base) ? base[k] : undefined, theirs[k], mine[k], [...path, k], conflicts);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  if (Array.isArray(theirs) && Array.isArray(mine)) {
    const index = (list) => new Map((Array.isArray(list) ? list : []).map((x) => [itemKey(x), x]));
    const [b, t, m] = [index(base), index(theirs), index(mine)];
    const out = [];
    for (const k of new Set([...t.keys(), ...m.keys()])) {
      const v = merge(b.get(k), t.get(k), m.get(k), [...path, k], conflicts);
      if (v !== undefined) out.push(v);
    }
    return out;
  }
  conflicts.push({ path, kept: clone(mine) ?? null, other: clone(theirs) ?? null });
  return clone(mine);
}

/**
 * The server's rules for one incoming change. `current` is the stored record (null if absent or
 * deleted). Returns { data, conflicts }.
 */
export function resolve(type, { base, data }, current) {
  const conflicts = [];
  const keep = { data: current, conflicts };
  if (data === null) {
    // Deleting loses against a change made elsewhere in the meantime.
    return current && !equal(current, base) ? keep : { data: null, conflicts };
  }
  if (!current) return { data, conflicts };
  if (type === 'visit') {
    // Two devices generate the same visit on their own: the one somebody worked on wins.
    if (!base && !data.touched) return keep;
    if (!base && !current.touched) return { data, conflicts };
    // Registered work wins against removing the visit.
    if (data.status === 'deleted' && current.status !== 'deleted' && hasWork(current) && !equal(current, base)) return keep;
    if (current.status === 'deleted' && data.status !== 'deleted' && hasWork(data)) return { data, conflicts };
  }
  return { data: merge(base ?? undefined, current, data, [], conflicts), conflicts };
}

/**
 * Applies the server's answer. `sent` holds what the request contained; anything edited while the
 * request was under way stays and goes along next time. Returns true when the state changed.
 */
export function applyRemote(state, base, records, sent) {
  const before = new Map([...toRecords(state)].map(([k, v]) => [k, clone(v)]));
  const sentData = new Map(sent.map((c) => [c.key, c.data]));
  let changed = false;
  for (const { key, data } of records) {
    const local = before.get(key) ?? null;
    const was = sentData.has(key) ? sentData.get(key) : (base[key] ?? null);
    let next = data;
    if (!equal(local, was)) {
      if (local === null) next = null;
      else if (data !== null) next = merge(was ?? undefined, data, local);
      else next = local;
    }
    if (data === null) delete base[key];
    else base[key] = clone(data);
    if (!equal(local, next)) {
      writeRecord(state, key, next);
      changed = true;
    }
  }
  if (changed) state.invoices.sort((a, b) => a.date.localeCompare(b.date) || a.seq - b.seq);
  return changed;
}

export function photoIds(state) {
  const ids = new Set();
  for (const v of state.visits) for (const id of [...(v.photos?.before || []), ...(v.photos?.after || [])]) ids.add(id);
  for (const i of state.invoices) if (i.company?.logoId) ids.add(i.company.logoId);
  if (state.settings.logoId) ids.add(state.settings.logoId);
  return [...ids];
}
