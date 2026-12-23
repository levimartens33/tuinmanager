// Talks to the sync server. Only used when the app is served by that server.
import { applyRemote, clone, localChanges, photoIds, toRecords, writeRecord } from './sync-core.js';
import * as db from './store.js';

export const status = { at: null, error: '', auth: false };

async function call(method, path, token, body) {
  let res;
  try {
    res = await fetch(`./api/${path}`, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(path === 'import' ? 300000 : 30000),
    });
  } catch {
    throw new Error('Geen verbinding met de server. Staat Tailscale aan?');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `De server antwoordt met fout ${res.status}.`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function available() {
  try {
    return (await call('GET', 'info')).app === 'tuinplanner-sync';
  } catch {
    return false;
  }
}

export const login = (name, password, label) => call('POST', 'login', null, { name, password, label });

/** A connection whose base equals the given state: nothing to send, everything to receive. */
export const connection = (token, user, state) => ({
  token, user, quotes: true, staff: true, seq: 0, base: clone(Object.fromEntries(toRecords(state))), uploaded: [], conflicts: [], dismiss: [],
});

/** First device: sends everything it has to the empty server. */
export async function upload(token, state) {
  const { sync, ...rest } = state;
  await call('POST', 'import', token, { app: 'tuinplanner', version: 1, state: rest, photos: await db.allPhotos() });
}

async function sendPhotos(state) {
  const { token, uploaded } = state.sync;
  const done = new Set(uploaded);
  for (const id of photoIds(state)) {
    if (done.has(id)) continue;
    const data = await db.getPhoto(id);
    if (!data) continue;
    await call('PUT', `photos/${id}`, token, { data });
    uploaded.push(id);
  }
}

async function fetchPhotos(state) {
  const { token, uploaded } = state.sync;
  for (const id of photoIds(state)) {
    if (await db.getPhoto(id)) continue;
    try {
      await db.putPhoto(id, (await call('GET', `photos/${id}`, token)).data);
      uploaded.push(id);
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }
}

/** One round trip. `current()` guards against the state having been reloaded in the meantime. */
export async function exchange(state, current) {
  await sendPhotos(state);
  const link = state.sync;
  // A device that synchronised before it knew offertes fetches everything once more. Its old copy
  // of them in `base` would otherwise look like a removal.
  if (!link.quotes) {
    for (const key of Object.keys(link.base)) if (key.startsWith('quote:')) delete link.base[key];
    Object.assign(link, { seq: 0, quotes: true });
  }
  // The same for staff.
  if (!link.staff) {
    for (const key of Object.keys(link.base)) if (key.startsWith('staff:')) delete link.base[key];
    Object.assign(link, { seq: 0, staff: true });
  }
  const sent = localChanges(state, link.base);
  const dismiss = [...link.dismiss];
  const answer = await call('POST', 'sync', link.token, { since: link.seq, changes: sent, dismiss, quotes: true });
  if (current() !== state || state.sync !== link) return { changed: false, stale: true };
  const changed = applyRemote(state, link.base, answer.records, sent);
  link.seq = answer.seq;
  link.conflicts = answer.conflicts;
  link.dismiss = link.dismiss.filter((id) => !dismiss.includes(id));
  return { changed };
}

export { fetchPhotos, localChanges };

export const finalise = (token, requestId, draft) => call('POST', 'invoices', token, { requestId, draft });
export const logout = (token) => call('POST', 'logout', token);

/** Puts the value that lost a conflict back into the record. */
export function restoreValue(state, conflict) {
  const record = clone(toRecords(state).get(conflict.key));
  if (!record) return false;
  let at = record;
  const match = (x, k) => (x && typeof x === 'object' ? String(x.id ?? x.text ?? x.name) : String(x)) === k;
  for (const [i, k] of conflict.path.entries()) {
    const key = Array.isArray(at) ? at.findIndex((x) => match(x, k)) : k;
    if (key === -1) return false;
    if (i === conflict.path.length - 1) at[key] = clone(conflict.other);
    else at = at[key];
    if (!at) return false;
  }
  writeRecord(state, conflict.key, record);
  return true;
}
