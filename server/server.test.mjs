import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as L from '../logic.js';
import { applyRemote, clone, localChanges, toRecords, writeRecord } from '../sync-core.js';
import { createApp, importBackup, invoice, openStore, setUser, sync } from './server.mjs';

const today = '2026-12-22';

async function start() {
  const db = openStore(mkdtempSync(join(tmpdir(), 'tp-')));
  setUser(db, 'piet', 'een-lang-wachtwoord');
  const server = createApp(db);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, token, body) => {
    const res = await fetch(`${url}/api/${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body && JSON.stringify(body),
    });
    return { status: res.status, ...(await res.json()) };
  };
  const { token } = await call('POST', 'login', null, { name: 'piet', password: 'een-lang-wachtwoord' });
  return { db, server, url, call, token };
}

/** Two devices that both hold the example data, the first one having filled the server. */
async function twoDevices() {
  const env = await start();
  const state = L.defaultState();
  L.addExampleData(state, today);
  state.visits.sort((a, b) => a.date.localeCompare(b.date));
  await env.call('POST', 'import', env.token, { app: 'tuinplanner', version: 1, state, photos: {} });
  const device = (s) => ({ state: s, base: clone(Object.fromEntries(toRecords(s))), seq: 0 });
  const sync = async (d) => {
    const sent = localChanges(d.state, d.base);
    const answer = await env.call('POST', 'sync', env.token, { since: d.seq, changes: sent });
    assert.equal(answer.status, 200, answer.error);
    applyRemote(d.state, d.base, answer.records, sent);
    d.seq = answer.seq;
    return answer;
  };
  const a = device(clone(state));
  const b = device(clone(state));
  await sync(a);
  await sync(b);
  return { ...env, a, b, sync };
}

const visit = (d, i = 0) => d.state.visits[i];
const visitById = (d, id) => d.state.visits.find((v) => v.id === id);

test('wrong password and missing token are refused', async (t) => {
  const { server, call, url } = await start();
  t.after(() => server.close());
  assert.equal((await call('POST', 'login', null, { name: 'piet', password: 'fout' })).status, 401);
  assert.equal((await call('POST', 'sync', 'onzin', { since: 0 })).status, 401);
  assert.equal((await fetch(`${url}/server/server.mjs`)).status, 404);
  assert.equal((await fetch(`${url}/server/data/tuinplanner.db`)).status, 404);
  assert.equal((await fetch(`${url}/`)).status, 200);
});

test('five wrong passwords block the name', async (t) => {
  const { server, call } = await start();
  t.after(() => server.close());
  for (let i = 0; i < 5; i++) await call('POST', 'login', null, { name: 'piet', password: 'fout' });
  assert.equal((await call('POST', 'login', null, { name: 'piet', password: 'een-lang-wachtwoord' })).status, 429);
});

test('different fields of one visit are both kept; the same field is a conflict', async (t) => {
  const { server, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  Object.assign(visit(a), { remarks: 'poort open', minutes: 60, touched: true });
  Object.assign(visit(b), { minutes: 90, touched: true });
  visit(b).photos.before.push('p1');
  await sync(a);
  const answer = await sync(b);
  await sync(a);
  for (const d of [a, b]) {
    assert.equal(visit(d).remarks, 'poort open');
    assert.equal(visit(d).minutes, 90);
    assert.deepEqual(visit(d).photos.before, ['p1']);
  }
  assert.equal(answer.conflicts.length, 1);
  assert.deepEqual([answer.conflicts[0].path, answer.conflicts[0].other], [['minutes'], 60]);
  assert.equal(localChanges(a.state, a.base).length, 0);
  assert.equal(localChanges(b.state, b.base).length, 0);
});

test('registered work wins against deleting, whichever arrives first', async (t) => {
  const { server, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  for (const [i, order] of [[0, [0, 1]], [1, [1, 0]]]) {
    const id = visit(a, i).id;
    L.deleteVisit(visitById(a, id));
    Object.assign(visitById(b, id), { remarks: 'gedaan', touched: true });
    for (const n of order) await sync([a, b][n]);
    await sync(a);
    await sync(b);
    assert.equal(visitById(a, id).status, 'open', `volgorde ${order}`);
    assert.equal(visitById(b, id).remarks, 'gedaan');
  }
});

test('a removed task stays removed, also for a device that generates its visits again', async (t) => {
  const { server, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  const task = a.state.tasks[0];
  L.removeTask(a.state, task.id);
  await sync(a);
  L.generateVisits(b.state, today, '2027-06-01');
  await sync(b);
  await sync(a);
  for (const d of [a, b]) assert.equal(d.state.visits.filter((v) => v.taskId === task.id).length, 0);
  assert.equal(b.state.tasks.some((x) => x.id === task.id), false);
});

test('both devices generating the same new visits gives no doubles or conflicts', async (t) => {
  const { server, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  L.generateVisits(a.state, today, '2027-06-01');
  L.generateVisits(b.state, today, '2027-06-01');
  await sync(a);
  const answer = await sync(b);
  assert.equal(answer.conflicts.length, 0);
  assert.equal(new Set(b.state.visits.map((v) => v.id)).size, b.state.visits.length);
  assert.equal(b.state.visits.length, a.state.visits.length);
});

test('the server numbers invoices and refuses to bill a visit twice', async (t) => {
  const { server, call, token, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  const [first, second] = a.state.visits;
  for (const v of [first, second]) Object.assign(v, { status: 'done', touched: true, minutes: 60 });
  await sync(a);
  await sync(b);
  const draft = (d, id) => L.makeDraft(d.state, visitById(d, id).clientId, [id], today);
  const one = await call('POST', 'invoices', token, { requestId: 'r1', draft: draft(a, first.id) });
  const again = await call('POST', 'invoices', token, { requestId: 'r1', draft: draft(a, first.id) });
  assert.equal(again.id, one.id);
  const twice = await call('POST', 'invoices', token, { requestId: 'r2', draft: draft(b, first.id) });
  assert.equal(twice.status, 409);
  await call('POST', 'invoices', token, { requestId: 'r3', draft: draft(b, second.id) });
  await sync(a);
  await sync(b);
  assert.deepEqual(a.state.invoices.map((i) => i.number), ['PROEF-001', 'PROEF-002']);
  assert.equal(b.state.settings.proefNext, 3);
  assert.equal(visitById(b, first.id).invoiceId, one.id);
  // Only the payment status of an invoice can change.
  a.state.invoices[0].paid = today;
  a.state.invoices[0].totalCents = 1;
  await sync(a);
  await sync(b);
  assert.equal(b.state.invoices[0].paid, today);
  assert.notEqual(b.state.invoices[0].totalCents, 1);
  assert.notEqual(a.state.invoices[0].totalCents, 1);
  // The mark "doorgestuurd" travels too, and a payment noted elsewhere leaves it alone.
  a.state.invoices[1].sent = today;
  await sync(a);
  b.state.invoices[1].paid = today;
  await sync(b);
  await sync(a);
  assert.deepEqual([a.state.invoices[1].sent, a.state.invoices[1].paid, b.state.invoices[1].sent], [today, today, today]);
  a.state.invoices[1].sent = null;
  await sync(a);
  await sync(b);
  assert.equal(b.state.invoices[1].sent, null);
});

test('a second import is refused', async (t) => {
  const { server, call, token } = await twoDevices();
  t.after(() => server.close());
  const res = await call('POST', 'import', token, { app: 'tuinplanner', version: 1, state: L.defaultState(), photos: {} });
  assert.equal(res.status, 409);
});

const setEnd = (d, id, end) => {
  d.state.tasks.find((x) => x.id === id).end = end;
  L.regenerateTask(d.state, id, today);
};
const slotsOf = (d, id) => d.state.visits.filter((v) => v.taskId === id && v.status === 'open').map((v) => v.slot).sort();

test('an end date and clearing it reach the other device, also for visits only that one had', async (t) => {
  const { server, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  const { id } = a.state.tasks[0];
  L.generateVisits(b.state, today, '2027-06-01');
  await sync(b);
  setEnd(a, id, '2027-01-15');
  await sync(a);
  await sync(b);
  for (const d of [a, b]) {
    assert.equal(d.state.tasks.find((x) => x.id === id).end, '2027-01-15');
    assert.ok(slotsOf(d, id).every((s) => s <= '2027-01-15'), slotsOf(d, id).join());
  }
  assert.deepEqual(slotsOf(a, id), slotsOf(b, id));
  setEnd(b, id, '');
  await sync(b);
  const answer = await sync(a);
  assert.equal(answer.conflicts.length, 0);
  assert.equal(a.state.tasks.find((x) => x.id === id).end, '');
  assert.ok(slotsOf(a, id).some((s) => s > '2027-01-15'));
  assert.deepEqual(slotsOf(a, id), slotsOf(b, id));
});

test('a device with an old task cannot bring back visits after the end date', async (t) => {
  const { server, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  const { id } = a.state.tasks[0];
  setEnd(a, id, '2027-01-15');
  await sync(a);
  L.generateVisits(b.state, today, '2027-06-01');
  await sync(b);
  await sync(a);
  for (const d of [a, b]) assert.ok(slotsOf(d, id).every((s) => s <= '2027-01-15'), slotsOf(d, id).join());
});

test('edited jobs are not overwritten or doubled by a second device', async (t) => {
  const { server, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  const recurring = a.state.visits.find((v) => v.taskId);
  const single = L.makeVisit({ clientId: recurring.clientId, desc: 'Losse klus', date: '2027-01-05', touched: true });
  single.checklist = [{ text: single.desc, done: false }];
  a.state.visits.push(single);
  await sync(a);
  await sync(b);
  const count = a.state.visits.length;
  L.editVisit(recurring, { desc: 'Aangepast', date: '2027-01-07', hours: 4 });
  L.editVisit(single, { desc: 'Andere klus', date: '2027-01-08' });
  await sync(a);
  // The other device has not seen the edits and changes the series.
  b.state.tasks.find((x) => x.id === recurring.taskId).priceCents = 9900;
  L.regenerateTask(b.state, recurring.taskId, today);
  await sync(b);
  await sync(a);
  await sync(b);
  for (const d of [a, b]) {
    assert.equal(d.state.visits.length, count);
    const one = visitById(d, recurring.id);
    assert.deepEqual([one.desc, one.date, one.hours, one.touched], ['Aangepast', '2027-01-07', 4, true]);
    assert.deepEqual(one.checklist.map((c) => c.text), recurring.checklist.map((c) => c.text));
    assert.deepEqual(visitById(d, single.id).checklist.map((c) => c.text), ['Andere klus']);
    assert.deepEqual([visitById(d, single.id).desc, visitById(d, single.id).date], ['Andere klus', '2027-01-08']);
    assert.equal(d.state.visits.filter((v) => v.taskId === recurring.taskId && v.slot === recurring.slot).length, 1);
  }
});

test('a task stored before end dates existed does not erase an end date set elsewhere', async (t) => {
  const { server, a, b, sync, db } = await twoDevices();
  t.after(() => server.close());
  const { id } = a.state.tasks[0];
  const key = `task:${id}`;
  db.prepare("UPDATE records SET data = json_remove(data, '$.end') WHERE key = ?").run(key);
  for (const d of [a, b]) delete d.base[key].end;
  setEnd(a, id, '2027-01-15');
  await sync(a);
  const answer = await sync(b);
  assert.equal(answer.conflicts.length, 0);
  assert.equal(b.state.tasks.find((x) => x.id === id).end, '2027-01-15');
});

test('every file the service worker caches is served, the logo as SVG', async (t) => {
  const { server, url } = await start();
  t.after(() => server.close());
  const logo = await fetch(`${url}/logo.svg`);
  assert.deepEqual([logo.status, logo.headers.get('content-type')], [200, 'image/svg+xml']);
  const sw = await (await fetch(`${url}/sw.js`)).text();
  for (const [, file] of sw.match(/const FILES = \[([\s\S]*?)\]/)[1].matchAll(/'\.\/([^']*)'/g)) {
    assert.equal((await fetch(`${url}/${file}`)).status, 200, file);
  }
});

test('offertes reach the other device, the server invoices them, and an old app cannot remove them', async () => {
  const { server, call, token, a, b, sync } = await twoDevices();
  try {
    const clientId = a.state.clients[0].id;
    const quote = L.newQuote(a.state, { clientId, title: 'Terras', today });
    quote.lines.push({ id: 'l1', desc: 'Aanleg', qty: '1', unit: 'stuk', price: '500' });
    quote.status = 'accepted';
    a.state.quotes.push(quote);
    await sync(a);
    await sync(b);
    assert.equal(b.state.quotes[0].title, 'Terras');

    // The test devices send no `quotes` flag, like an app from before the offertes.
    await call('POST', 'sync', token, { since: 0, changes: [{ key: `quote:${quote.id}`, base: clone(quote), data: null }] });
    const after = await call('POST', 'sync', token, { since: 0, changes: [] });
    assert.ok(after.records.find((r) => r.key === `quote:${quote.id}`).data);

    const made = await call('POST', 'invoices', token, { requestId: 'r-quote', draft: L.makeQuoteDraft(b.state, quote.id, [], today) });
    assert.equal(made.status, 200, made.error);
    await sync(a);
    assert.equal(a.state.quotes[0].invoiceId, made.id);
    const again = await call('POST', 'invoices', token, { requestId: 'r-twice', draft: L.makeQuoteDraft(b.state, quote.id, [], today) });
    assert.equal(again.status, 409);
  } finally {
    server.close();
  }
});

test('a werkbon billed in parts by one device leaves the rest for the other, never twice', async () => {
  const db = openStore(mkdtempSync(join(tmpdir(), 'tuin-')));
  const server = createApp(db);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const state = L.defaultState();
    state.clients.push({ id: 'c1', name: 'Klant', contact: '', street: '', zip: '', city: '', vat: '' });
    state.visits.push(L.loggedVisit({ clientId: 'c1', date: '2027-04-05', hours: 3, desc: 'Snoeien' }));
    const id = state.visits[0].id;
    importBackup(db, JSON.parse(JSON.stringify({ app: 'tuinplanner', version: 1, state, photos: {} })));
    const draft = L.makeDraft(state, 'c1', [id], '2027-04-06');
    const stale = L.makeDraft(state, 'c1', [id], '2027-04-06');
    draft.lines[0].qty = '1';
    invoice(db, { requestId: 'r1', draft });
    assert.throws(() => invoice(db, { requestId: 'r2', draft: stale }), /niet meer beschikbaar/);
    const other = L.normalizeState(state);
    for (const { key, data } of sync(db, {}).records) writeRecord(other, key, data);
    assert.deepEqual(other.invoices[0].billed, [{ visitId: id, part: 'work', qty: 1 }]);
    assert.equal(L.openParts(other, other.visits[0])[0].qty, 2);
    invoice(db, { requestId: 'r3', draft: L.makeDraft(other, 'c1', [id], '2027-04-07') });
    assert.throws(() => invoice(db, { requestId: 'r4', draft: L.makeDraft(other, 'c1', [id], '2027-04-07') }), /niet meer beschikbaar/);
  } finally {
    server.close();
  }
});

test('staff and assignments reach the other device, and an app without staff cannot remove them', async (t) => {
  const { server, call, token, a, b, sync: run } = await twoDevices();
  t.after(() => server.close());
  a.state.staff.push({ id: 'p1', name: 'A', phone: '0470', color: '', active: true, removed: false });
  Object.assign(visit(a), { staff: ['p1'], touched: true });
  a.state.tasks[0].staff = ['p1'];
  await run(a);
  await run(b);
  assert.equal(b.state.staff[0].name, 'A');
  assert.deepEqual(visitById(b, visit(a).id).staff, ['p1']);
  assert.deepEqual(b.state.tasks.find((x) => x.id === a.state.tasks[0].id).staff, ['p1']);
  // An app from before staff received the record but reports it as removed.
  await call('POST', 'sync', token, { since: 0, changes: [{ key: 'staff:p1', base: b.state.staff[0], data: null }] });
  await run(a);
  assert.equal(a.state.staff.length, 1);
  L.removeStaff(b.state, 'p1');
  await run(b);
  await run(a);
  assert.equal(a.state.staff[0].removed, true);
  assert.equal(a.state.staff[0].phone, '');
  assert.deepEqual(a.state.tasks[0].staff, []);
});

test('signatures and reminder dates reach the other device', async (t) => {
  const { server, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  const quote = L.newQuote(a.state, { clientId: a.state.clients[0].id, title: 'Terras', today });
  quote.lines = [{ id: 'l1', desc: 'Terras', qty: '1', unit: 'stuk', price: '100' }];
  a.state.quotes.push(quote);
  L.signQuote(quote, { name: 'A', date: today, path: '1 1,200 1', of: L.quoteContent(quote) });
  const done = visit(a);
  Object.assign(done, { status: 'done', touched: true, minutes: 60 });
  done.signature = { name: 'A', date: today, path: '1 1,200 1', of: L.visitContent(done) };
  await sync(a);
  await sync(b);
  assert.equal(L.quoteSignature(b.state.quotes[0]).name, 'A');
  assert.equal(L.visitSignature(visitById(b, done.id)).name, 'A');
  L.markReminded(b.state.quotes[0], today);
  delete visitById(b, done.id).signature;
  await sync(b);
  await sync(a);
  assert.equal(a.state.quotes[0].reminded, today);
  assert.equal(visitById(a, done.id).signature, undefined);
});

test('the reminder date of an invoice can be set and cleared, the rest stays', async (t) => {
  const { db, server } = await start();
  t.after(() => server.close());
  const old = { id: 'f1', totalCents: 100, paid: null };
  db.prepare('INSERT INTO records VALUES (?, ?, ?)').run('invoice:f1', JSON.stringify(old), 1);
  const push = (base, data) => sync(db, { changes: [{ key: 'invoice:f1', base, data }] }).records.find((r) => r.key === 'invoice:f1').data;
  const marked = push(old, { ...old, reminded: today, totalCents: 5 });
  assert.equal(marked.reminded, today);
  assert.equal(marked.totalCents, 100);
  // A device that never saw the mark does not wipe it by marking a payment.
  assert.equal(push(old, { ...old, paid: today }).reminded, today);
  assert.equal(push(marked, { ...marked, reminded: null }).reminded, null);
});

test('a voorschot made on the server is taken off the final invoice from another device', async (t) => {
  const { server, call, token, a, b, sync } = await twoDevices();
  t.after(() => server.close());
  const quote = L.newQuote(a.state, { clientId: a.state.clients[0].id, title: 'Terras', today });
  Object.assign(quote, { lines: [{ id: 'l1', desc: 'Aanleg', qty: '1', unit: 'stuk', price: '1000' }], status: 'accepted', decided: today });
  a.state.quotes.push(quote);
  await sync(a);
  await sync(b);
  const stale = L.makeQuoteDraft(b.state, quote.id, [], today);
  const deposit = await call('POST', 'invoices', token, { requestId: 'd1', draft: L.makeDepositDraft(a.state, quote.id, 30, today) });
  assert.equal(deposit.status, 200, deposit.error);
  const last = await call('POST', 'invoices', token, { requestId: 'd2', draft: stale });
  assert.equal(last.status, 200, last.error);
  await sync(a);
  const [first, second] = [deposit.id, last.id].map((id) => a.state.invoices.find((i) => i.id === id));
  assert.equal(first.totalCents + second.totalCents, 121000);
  assert.equal(a.state.quotes[0].invoiceId, last.id);
});
