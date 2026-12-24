// Tuinmanager sync server. No dependencies: Node 22.13+ (node:sqlite).
// Listens on localhost only; HTTPS and remote access are put in front of it (see INSTALL.md).
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as L from '../logic.js';
import { SHARED_SETTINGS, TYPES, resolve, splitKey, writeRecord } from '../sync-core.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Only these files are public; the database and server code are never served.
const STATIC = [
  'index.html', 'style.css', 'app.js', 'logic.js', 'store.js', 'pdf.js', 'sync.js', 'sync-core.js', 'sw.js',
  'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'logo.svg',
];
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const MAX_BODY = 200 * 1024 * 1024;

export function openStore(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, 'tuinplanner.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, data TEXT, seq INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (name TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS devices (id INTEGER PRIMARY KEY, user TEXT NOT NULL, label TEXT NOT NULL, token TEXT NOT NULL UNIQUE, created TEXT NOT NULL, seen TEXT);
    CREATE TABLE IF NOT EXISTS conflicts (id INTEGER PRIMARY KEY, key TEXT NOT NULL, info TEXT NOT NULL, at TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY, result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS voice_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirects TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS voice_grants (id INTEGER PRIMARY KEY, user TEXT NOT NULL, client TEXT NOT NULL, access TEXT NOT NULL UNIQUE, access_until INTEGER NOT NULL, refresh TEXT NOT NULL UNIQUE, until INTEGER NOT NULL, created TEXT NOT NULL, seen TEXT);
  `);
  return db;
}

const sha = (s) => createHash('sha256').update(s).digest('hex');
const hashPassword = (password, salt) => scryptSync(password, salt, 64).toString('hex');

export function checkPassword(db, name, password) {
  const user = db.prepare('SELECT * FROM users WHERE name = ?').get(name);
  const hash = hashPassword(String(password ?? '').slice(0, 200), user?.salt ?? 'geen');
  return !!user && timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(user.hash, 'hex'));
}

export function setUser(db, name, password) {
  if (!name || password.length < 12) throw new Error('Geef een naam en een wachtwoord van minstens 12 tekens.');
  const salt = randomBytes(16).toString('hex');
  db.prepare('INSERT OR REPLACE INTO users VALUES (?, ?, ?)').run(name, salt, hashPassword(password, salt));
  db.prepare('DELETE FROM devices WHERE user = ?').run(name);
  db.prepare('DELETE FROM voice_grants WHERE user = ?').run(name);
}

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const lastSeq = (db) => db.prepare('SELECT COALESCE(MAX(seq), 0) AS n FROM records').get().n;
const getRow = (db, key) => db.prepare('SELECT data FROM records WHERE key = ?').get(key);
const parse = (row) => (row?.data ? JSON.parse(row.data) : null);
function putRecord(db, key, data) {
  db.prepare('INSERT OR REPLACE INTO records VALUES (?, ?, ?)')
    .run(key, data === null ? null : JSON.stringify(data), lastSeq(db) + 1);
}

/** The whole stored state in the shape the app logic works with. */
function loadState(db) {
  const state = L.defaultState();
  state.settings.proef = true;
  for (const row of db.prepare('SELECT key, data FROM records WHERE data IS NOT NULL ORDER BY seq').all()) {
    writeRecord(state, row.key, JSON.parse(row.data));
  }
  return state;
}

const isEmpty = (db) => !db.prepare('SELECT 1 FROM records LIMIT 1').get();

function validChange(c) {
  if (!c || typeof c.key !== 'string') return false;
  const [type, id] = splitKey(c.key);
  const obj = (x) => x === null || (typeof x === 'object' && !Array.isArray(x));
  return TYPES.includes(type) && id !== '' && obj(c.base) && obj(c.data) && (c.data === null || type === 'settings' || c.data.id === id);
}

function fitsTask(db, visit) {
  const task = parse(getRow(db, `task:${visit.taskId}`));
  return !!task && L.taskSlots(task, visit.slot, visit.slot).length > 0;
}

/**
 * A device only removes the visits it knows itself. After a task changed or went, this removes the
 * untouched ones that other devices had added and that no longer belong to it.
 */
function dropStaleVisits(db, taskId) {
  const task = parse(getRow(db, `task:${taskId}`));
  const rows = db.prepare("SELECT key, data FROM records WHERE key LIKE 'visit:%' AND json_extract(data, '$.taskId') = ?").all(taskId);
  for (const row of rows) {
    const visit = parse(row);
    if (visit.status !== 'open' || visit.touched || L.hasWork(visit)) continue;
    if (task && (visit.date < (task.since || '') || fitsTask(db, visit))) continue;
    putRecord(db, row.key, null);
  }
}

export function sync(db, { since = 0, changes = [], dismiss = [], quotes = false }) {
  if (!Array.isArray(changes) || !changes.every(validChange)) throw new HttpError(400, 'Ongeldige wijziging.');
  return transaction(db, () => {
    const pushed = new Set();
    const changedTasks = new Set();
    // Tasks and clients first, so that visits of a removed task are recognised.
    const order = (c) => ['settings', 'staff', 'client', 'task', 'visit', 'invoice', 'quote'].indexOf(splitKey(c.key)[0]);
    for (const change of [...changes].sort((a, b) => order(a) - order(b))) {
      const { key } = change;
      const [type] = splitKey(key);
      pushed.add(key);
      const row = getRow(db, key);
      const current = parse(row);
      // An app that does not know offertes yet reports them as removed.
      if (type === 'quote' && change.data === null && !quotes) continue;
      // Staff are never deleted, only marked as removed: a missing one is an app that does not know them.
      if (type === 'staff' && change.data === null) continue;
      if (type === 'invoice') {
        // Invoices are made by the server; only the marks "betaald", "doorgestuurd" and "herinnerd" may change.
        if (current && change.data) {
          const next = { ...current, paid: change.data.paid ?? null };
          // Only a device that changed the mark itself may move it, so a payment does not wipe it.
          if ((change.data.sent ?? null) !== (change.base?.sent ?? null)) next.sent = change.data.sent ?? null;
          if ((change.data.reminded ?? null) !== (change.base?.reminded ?? null)) next.reminded = change.data.reminded ?? null;
          putRecord(db, key, next);
        }
        continue;
      }
      // A device with an outdated task list must not bring removed or moved visits back.
      if (type === 'visit' && !current && change.data?.taskId && !change.data.touched && !fitsTask(db, change.data)) continue;
      if (type === 'client' && change.data === null
        && db.prepare("SELECT 1 FROM records WHERE key LIKE 'invoice:%' AND json_extract(data, '$.client.id') = ?").get(splitKey(key)[1])) continue;
      let incoming = change;
      // Only the server knows which invoice a visit or offerte is on.
      if ((type === 'visit' || type === 'quote') && change.data) {
        const invoiceId = current?.invoiceId ?? change.data.invoiceId ?? null;
        incoming = {
          key,
          base: change.base && { ...change.base, invoiceId },
          data: { ...change.data, invoiceId },
        };
      }
      const { data, conflicts } = resolve(type, incoming, current);
      for (const c of conflicts) {
        db.prepare('INSERT INTO conflicts (key, info, at) VALUES (?, ?, ?)').run(key, JSON.stringify(c), new Date().toISOString());
      }
      if (!row || JSON.stringify(data) !== JSON.stringify(current)) {
        putRecord(db, key, data);
        if (type === 'task') changedTasks.add(splitKey(key)[1]);
      }
    }
    for (const id of changedTasks) dropStaleVisits(db, id);
    for (const id of dismiss) db.prepare('UPDATE conflicts SET done = 1 WHERE id = ?').run(Number(id));
    return pull(db, since, pushed);
  });
}

function pull(db, since, extra = new Set()) {
  const records = db.prepare('SELECT key, data FROM records WHERE seq > ?').all(Number(since) || 0)
    .map((r) => ({ key: r.key, data: parse(r) }));
  const seen = new Set(records.map((r) => r.key));
  for (const key of extra) if (!seen.has(key)) records.push({ key, data: parse(getRow(db, key)) });
  const conflicts = db.prepare('SELECT id, key, info, at FROM conflicts WHERE done = 0').all()
    .map((c) => ({ id: c.id, key: c.key, at: c.at, ...JSON.parse(c.info) }));
  return { seq: lastSeq(db), records, conflicts };
}

/** Turns a draft into a numbered invoice, with the same checks as the app. Safe to repeat. */
export function invoice(db, { requestId, draft }) {
  if (typeof requestId !== 'string' || !draft || !Array.isArray(draft.lines) || !Array.isArray(draft.visitIds)) {
    throw new HttpError(400, 'Ongeldig concept.');
  }
  return transaction(db, () => {
    const done = db.prepare('SELECT result FROM requests WHERE id = ?').get(requestId);
    if (done) return { id: done.result };
    const state = loadState(db);
    let made;
    try {
      made = L.finaliseInvoice(state, draft);
    } catch (err) {
      throw new HttpError(409, err.message);
    }
    putRecord(db, `invoice:${made.id}`, made);
    for (const v of state.visits) if (v.invoiceId === made.id) putRecord(db, `visit:${v.id}`, v);
    if (made.quoteId) putRecord(db, `quote:${made.quoteId}`, state.quotes.find((q) => q.id === made.quoteId));
    const settings = parse(getRow(db, 'settings:settings'));
    putRecord(db, 'settings:settings', { ...settings, counters: state.settings.counters, proefNext: state.settings.proefNext });
    db.prepare('INSERT INTO requests VALUES (?, ?)').run(requestId, made.id);
    return { id: made.id };
  });
}

/** First device only: fills an empty server with that device's data. */
export function importBackup(db, data) {
  let backup;
  try {
    backup = L.readBackup(data);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  return transaction(db, () => {
    if (!isEmpty(db)) throw new HttpError(409, 'De server heeft al gegevens.');
    const { state, photos } = backup;
    for (const [id, photo] of Object.entries(photos)) putPhoto(db, id, photo);
    const s = state.settings;
    putRecord(db, 'settings:settings', Object.fromEntries(SHARED_SETTINGS.map((k) => [k, s[k]])));
    for (const [type, list] of [['client', 'clients'], ['task', 'tasks'], ['visit', 'visits'], ['invoice', 'invoices'], ['quote', 'quotes'], ['staff', 'staff']]) {
      for (const x of state[list]) putRecord(db, `${type}:${x.id}`, x);
    }
    return { ok: true };
  });
}

function putPhoto(db, id, data) {
  if (!/^[\w-]{1,80}$/.test(id) || typeof data !== 'string' || !/^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(data)) {
    throw new HttpError(400, 'Ongeldige foto.');
  }
  db.prepare('INSERT OR IGNORE INTO photos VALUES (?, ?)').run(id, data);
}

async function body(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new HttpError(415, 'Verwacht JSON.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Te groot.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new HttpError(400, 'Geen geldige JSON.');
  }
}

export function createApp(db) {
  // Failed logins per name; behind a proxy every request has the same address.
  const failures = new Map();

  function login({ name, password, label }) {
    const key = String(name ?? '').slice(0, 80);
    const f = failures.get(key);
    if (f && f.count >= 5 && Date.now() - f.at < 15 * 60000) throw new HttpError(429, 'Te veel pogingen. Wacht een kwartier.');
    if (!checkPassword(db, key, password)) {
      if (failures.size > 1000) failures.clear();
      failures.set(key, { count: f && Date.now() - f.at < 15 * 60000 ? f.count + 1 : 1, at: Date.now() });
      throw new HttpError(401, 'Naam of wachtwoord klopt niet.');
    }
    failures.delete(key);
    const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO devices (user, label, token, created) VALUES (?, ?, ?, ?)')
      .run(key, String(label ?? 'toestel').slice(0, 80), sha(token), new Date().toISOString());
    return { token, empty: isEmpty(db) };
  }

  function authorise(req) {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    const device = token && db.prepare('SELECT id FROM devices WHERE token = ?').get(sha(token));
    if (!device) throw new HttpError(401, 'Meld opnieuw aan.');
    db.prepare('UPDATE devices SET seen = ? WHERE id = ?').run(new Date().toISOString(), device.id);
    return device;
  }

  async function api(req, path) {
    const route = `${req.method} ${path}`;
    if (route === 'GET info') return { app: 'tuinplanner-sync', version: 1 };
    if (route === 'POST login') return login(await body(req));
    const device = authorise(req);
    if (route === 'POST logout') { db.prepare('DELETE FROM devices WHERE id = ?').run(device.id); return { ok: true }; }
    if (route === 'POST sync') return sync(db, await body(req));
    if (route === 'POST invoices') return invoice(db, await body(req));
    if (route === 'POST import') return importBackup(db, await body(req));
    const photo = /^photos\/([\w-]{1,80})$/.exec(path)?.[1];
    if (photo && req.method === 'PUT') { putPhoto(db, photo, (await body(req)).data); return { ok: true }; }
    if (photo && req.method === 'GET') {
      const row = db.prepare('SELECT data FROM photos WHERE id = ?').get(photo);
      if (!row) throw new HttpError(404, 'Foto niet gevonden.');
      return { data: row.data };
    }
    throw new HttpError(404, 'Niet gevonden.');
  }

  return createServer(async (req, res) => {
    const headers = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY' };
    const send = (status, type, content) => {
      res.writeHead(status, { ...headers, 'content-type': type, 'cache-control': type === 'application/json' ? 'no-store' : 'no-cache' });
      res.end(content);
    };
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      if (pathname.startsWith('/api/')) {
        send(200, 'application/json', JSON.stringify(await api(req, pathname.slice(5))));
        return;
      }
      const file = pathname === '/' ? 'index.html' : pathname.slice(1);
      if (req.method !== 'GET' || !STATIC.includes(file)) throw new HttpError(404, 'Niet gevonden.');
      send(200, MIME[extname(file)], await readFile(join(ROOT, file)));
    } catch (err) {
      if (!err.status) console.error(err);
      send(err.status || 500, 'application/json', JSON.stringify({ error: err.status ? err.message : 'Fout op de server.' }));
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = openStore(process.env.DATA_DIR || join(ROOT, 'server', 'data'));
  const port = Number(process.env.PORT || 8787);
  createApp(db).listen(port, process.env.HOST || '127.0.0.1', () => console.log(`Tuinmanager-server op poort ${port}`));
}
