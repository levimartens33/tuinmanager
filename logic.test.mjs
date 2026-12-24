process.env.TZ = 'Europe/Brussels';

import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from './logic.js';
import { invoicePdf, winAnsi } from './pdf.js';

const ALL = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
const slots = (start, freq, from, to, months = ALL) => L.taskSlots({ start, freq, months }, from, to);

function stateWithTask(today, extra = {}) {
  const s = L.defaultState();
  s.clients.push({ id: 'c1', name: 'Klant', contact: '', street: 'A 1', zip: '1000', city: 'Brussel', vat: '', phone: '', archived: false });
  s.tasks.push({ id: 't1', clientId: 'c1', desc: 'Maaien', freq: 'w1', months: ALL, start: today, since: today, hours: 1, billing: 'fixed', priceCents: 7500, checklist: [], ...extra });
  L.generateVisits(s, today);
  return s;
}
const dates = (s) => s.visits.filter((v) => v.status !== 'deleted').map((v) => v.date).sort();

test('local date string, also just after midnight', () => {
  assert.equal(L.todayStr(new Date(2027, 0, 1, 0, 30)), '2027-01-01');
  assert.equal(L.todayStr(new Date(2027, 2, 28, 23, 59)), '2027-03-28');
});

test('date arithmetic across DST and year boundaries', () => {
  assert.equal(L.addDays('2027-03-27', 1), '2027-03-28');
  assert.equal(L.addDays('2027-03-28', 1), '2027-03-29');
  assert.equal(L.addDays('2027-10-31', 1), '2027-11-01');
  assert.equal(L.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(L.diffDays('2027-03-22', '2027-03-29'), 7);
  assert.equal(L.addMonths('2027-11-30', 3), '2028-02-29');
  assert.equal(L.weekday('2027-04-05'), 0);
  assert.equal(L.startOfWeek('2027-01-03'), '2026-12-28');
  assert.equal(L.nextWorkday('2027-04-10'), '2027-04-12');
  assert.equal(L.isDate('2027-02-29'), false);
});

test('weekly recurrence keeps its weekday through DST and new year', () => {
  assert.deepEqual(slots('2027-03-22', 'w1', '2027-03-22', '2027-04-05'), ['2027-03-22', '2027-03-29', '2027-04-05']);
  assert.deepEqual(slots('2026-12-21', 'w2', '2026-12-22', '2027-01-20'), ['2027-01-04', '2027-01-18']);
  assert.deepEqual(slots('2027-10-25', 'w1', '2027-10-25', '2027-11-08'), ['2027-10-25', '2027-11-01', '2027-11-08']);
  assert.deepEqual(slots('2027-04-05', 'w3', '2027-04-05', '2027-05-20'), ['2027-04-05', '2027-04-26', '2027-05-17']);
});

test('quarterly, half-yearly and active months', () => {
  assert.deepEqual(slots('2027-01-31', 'q', '2027-01-01', '2027-12-31'), ['2027-01-31', '2027-04-30', '2027-07-31', '2027-10-31']);
  assert.deepEqual(slots('2027-05-10', 'h', '2027-01-01', '2028-06-30'), ['2027-05-10', '2027-11-10', '2028-05-10']);
  assert.deepEqual(slots('2027-10-18', 'w2', '2027-10-18', '2028-03-20', [3, 10]), ['2027-10-18', '2028-03-06', '2028-03-20']);
});

test('months a task can fall in follow from the start date for quarterly and half-yearly', () => {
  assert.deepEqual(L.slotMonths('q', '2027-01-12'), [1, 4, 7, 10]);
  assert.deepEqual(L.slotMonths('q', '2027-11-30'), [2, 5, 8, 11]);
  assert.deepEqual(L.slotMonths('h', '2027-09-01'), [3, 9]);
  assert.equal(L.slotMonths('w2', '2027-01-12').length, 12);
  assert.equal(L.slotMonths('q', '').length, 12);
  assert.deepEqual(slots('2027-01-12', 'q', '2027-01-01', '2027-12-31', [1, 4, 10]), ['2027-01-12', '2027-04-12', '2027-10-12']);
});

test('a task runs without end unless it has an end date, which is inclusive', () => {
  assert.equal(slots('2027-01-12', 'q', '2036-01-01', '2036-12-31').length, 4);
  const task = { start: '2027-01-12', freq: 'q', months: ALL, end: '2027-07-12' };
  assert.deepEqual(L.taskSlots(task, '2027-01-01', '2029-01-01'), ['2027-01-12', '2027-04-12', '2027-07-12']);
});

test('setting an end date removes the untouched visits after it', () => {
  const s = stateWithTask('2027-04-05');
  L.moveVisit(s.visits[3], '2027-04-28');
  s.tasks[0].end = '2027-04-12';
  L.regenerateTask(s, 't1', '2027-04-05');
  assert.deepEqual(dates(s).sort(), ['2027-04-05', '2027-04-12', '2027-04-28']);
});

test('at least 8 weeks ahead, and regeneration never duplicates', () => {
  const s = stateWithTask('2026-12-22');
  assert.ok(dates(s).at(-1) >= L.addDays('2026-12-22', 56));
  const n = s.visits.length;
  assert.equal(L.generateVisits(s, '2026-12-22'), 0);
  L.regenerateTask(s, 't1', '2026-12-22');
  assert.equal(s.visits.length, n);
  L.generateVisits(s, '2027-01-05');
  assert.equal(new Set(s.visits.map((v) => v.id)).size, s.visits.length);
});

test('moved, completed and deleted visits never come back', () => {
  const s = stateWithTask('2027-04-05');
  const [a, b, c] = s.visits;
  L.moveVisit(a, '2027-04-07');
  b.status = 'done'; b.touched = true;
  L.deleteVisit(c);
  L.generateVisits(s, '2027-04-05');
  L.regenerateTask(s, 't1', '2027-04-05');
  assert.equal(s.visits.filter((v) => v.slot === '2027-04-05').length, 1);
  assert.equal(s.visits.find((v) => v.slot === '2027-04-05').date, '2027-04-07');
  assert.equal(s.visits.filter((v) => v.slot === '2027-04-12').length, 1);
  assert.equal(s.visits.find((v) => v.slot === '2027-04-12').status, 'done');
  assert.equal(s.visits.filter((v) => v.slot === '2027-04-19').length, 1);
  assert.equal(s.visits.find((v) => v.slot === '2027-04-19').status, 'deleted');
});

test('editing a task changes only future untouched visits', () => {
  const s = stateWithTask('2027-04-05');
  L.moveVisit(s.visits[1], '2027-04-14');
  Object.assign(s.tasks[0], { priceCents: 8000, freq: 'w2' });
  L.regenerateTask(s, 't1', '2027-04-19');
  const by = (slot) => s.visits.find((v) => v.slot === slot);
  assert.equal(by('2027-04-05').priceCents, 7500);
  assert.equal(by('2027-04-12').priceCents, 7500);
  assert.equal(by('2027-04-19').priceCents, 8000);
  assert.equal(by('2027-04-26'), undefined);
});

test('removing a task keeps done work', () => {
  const s = stateWithTask('2027-04-05');
  s.visits[0].status = 'done';
  L.removeTask(s, 't1');
  assert.equal(s.visits.length, 1);
});

test('rain day moves and undoes', () => {
  const s = stateWithTask('2027-04-10');
  const rain = L.rainMove(s, '2027-04-10');
  assert.equal(rain.to, '2027-04-12');
  assert.equal(s.visits[0].date, '2027-04-12');
  L.undoRain(s, rain);
  assert.equal(s.visits[0].date, '2027-04-10');
  assert.equal(s.visits[0].touched, false);
});

test('timer rounds up to quarters', () => {
  assert.equal(L.timerMinutes(30000), 0);
  assert.equal(L.timerMinutes(61000), 15);
  assert.equal(L.timerMinutes(15 * 60000), 15);
  assert.equal(L.timerMinutes(16 * 60000), 30);
});

test('decimal input accepts comma', () => {
  assert.equal(L.parseCents('12,5'), 1250);
  assert.equal(L.parseCents('1.234,56'), 123456);
  assert.equal(L.parseCents('€ 45'), 4500);
  assert.equal(L.parseCents('1,005'), 101);
  assert.equal(L.parseCents('-10,50'), -1050);
  assert.ok(Number.isNaN(L.parseCents('abc')));
  assert.ok(Number.isNaN(L.parseCents('')));
});

test('cent rounding and VAT', () => {
  assert.equal(L.lineAmount(1.5, 333), 500);
  assert.equal(L.lineAmount(0.25, 4550), 1138);
  assert.equal(L.lineAmount(-0.25, 4550), -1138);
  const lines = [{ qty: 1, priceCents: 7550 }, { qty: 3, priceCents: 10 }];
  assert.deepEqual(L.totals(lines, '21'), { rate: 21, subtotalCents: 7580, vatCents: 1592, totalCents: 9172 });
  assert.equal(L.totals([{ qty: 1, priceCents: 75 }], '6').vatCents, 5);
  assert.equal(L.totals(lines, 'reverse').totalCents, 7580);
  assert.equal(L.totals(lines, 'small').vatCents, 0);
  assert.equal(L.euro(123456), '€ 1.234,56');
  assert.equal(L.euro(-5), '-€ 0,05');
});

test('structured communication', () => {
  // 2027000001 mod 97 = 13
  assert.equal(L.structuredComm(2027, 1), `+++202/7000/001${String(2027000001 % 97).padStart(2, '0')}+++`);
  let zero = 1;
  while (Number(`2027${String(zero).padStart(6, '0')}`) % 97) zero++;
  assert.ok(L.structuredComm(2027, zero).endsWith('97+++'));
  assert.match(L.structuredComm(2027, 42), /^\+\+\+\d{3}\/\d{4}\/\d{5}\+\+\+$/);
});

function billingState() {
  const s = stateWithTask('2027-04-05');
  s.visits[0].status = 'done';
  s.visits[1].status = 'done';
  return s;
}
const real = (s) => {
  s.settings.proef = false;
  Object.assign(s.settings.company, { name: 'T', street: 'S 1', zip: '1000', city: 'B', vat: 'BE0', iban: 'BE68' });
  return s;
};

test('numbering is gapless per year and failures use no number', () => {
  const s = real(billingState());
  const draft = (date) => ({ ...L.makeDraft(s, 'c1', [], date), lines: [{ desc: 'x', qty: '1', unit: '', price: '10' }] });
  assert.equal(L.finaliseInvoice(s, draft('2026-12-31')).number, '2026-001');
  assert.throws(() => L.finaliseInvoice(s, { ...draft('2027-01-02'), lines: [] }));
  assert.equal(L.finaliseInvoice(s, draft('2027-01-02')).number, '2027-001');
  assert.equal(L.finaliseInvoice(s, draft('2027-01-02')).number, '2027-002');
  assert.throws(() => L.finaliseInvoice(s, draft('2027-01-01')), /vroeger/);
  assert.throws(() => L.setNextSeq(s, 2027, 2));
  L.setNextSeq(s, 2027, 10);
  assert.equal(L.finaliseInvoice(s, draft('2027-02-01')).number, '2027-010');
});

test('invoice snapshots and bills werkbonnen once', () => {
  const s = real(billingState());
  const ids = [s.visits[0].id, s.visits[1].id];
  const draft = L.makeDraft(s, 'c1', ids, '2027-04-20');
  assert.equal(draft.dueDate, '2027-05-04');
  const inv = L.finaliseInvoice(s, draft);
  assert.equal(inv.totalCents, 18150);
  assert.deepEqual(inv.workDates, ['2027-04-05', '2027-04-12']);
  s.clients[0].name = 'Andere';
  s.settings.company.name = 'Anders';
  assert.equal(inv.client.name, 'Klant');
  assert.equal(inv.company.name, 'T');
  assert.equal(L.billableVisits(s).length, 0);
  assert.throws(() => L.finaliseInvoice(s, draft));
});

test('proef invoices use their own counter and release werkbonnen afterwards', () => {
  const s = billingState();
  const inv = L.finaliseInvoice(s, L.makeDraft(s, 'c1', [s.visits[0].id], '2027-04-20'));
  assert.equal(inv.number, 'PROEF-001');
  assert.equal(L.billableVisits(s).length, 1);
  real(s);
  assert.equal(L.billableVisits(s).length, 2);
  assert.equal(L.finaliseInvoice(s, L.makeDraft(s, 'c1', [s.visits[0].id], '2027-04-20')).number, '2027-001');
});

test('reverse charge needs a client VAT number; example company cannot invoice for real', () => {
  const s = real(billingState());
  const d = { ...L.makeDraft(s, 'c1', [s.visits[0].id], '2027-04-20'), vatMode: 'reverse' };
  assert.throws(() => L.finaliseInvoice(s, d), /btw-nummer/);
  s.clients[0].vat = 'BE0123';
  s.settings.company.example = true;
  assert.throws(() => L.finaliseInvoice(s, d), /voorbeeld/);
});

test('backup round trip and validation', () => {
  const s = L.defaultState();
  L.addExampleData(s, '2026-12-22');
  L.finaliseInvoice(s, { ...L.makeDraft(s, s.clients[0].id, [], '2026-12-22'), lines: [{ desc: 'x', qty: '1', unit: '', price: '1' }] });
  const data = JSON.parse(JSON.stringify({ app: 'tuinplanner', version: 1, state: s, photos: { p: 'data:image/jpeg;base64,AA==' } }));
  const out = L.readBackup(data);
  assert.deepEqual(out.state.visits, s.visits);
  assert.deepEqual(out.state.settings, s.settings);
  assert.throws(() => L.readBackup({ app: 'iets' }));
  assert.throws(() => L.readBackup({ ...data, photos: { p: 'javascript:alert(1)' } }));
  assert.throws(() => L.readBackup({ ...data, state: { ...data.state, clients: null } }));
});

const inv = (number, dueDate, extra = {}) => ({ number, dueDate, date: '2027-04-01', client: { name: 'Peeters' }, proef: false, paid: null, totalCents: 100, ...extra });

test('unpaid invoices leave out proef and paid ones', () => {
  const s = L.defaultState();
  s.invoices.push(inv('a', '2027-05-01'), inv('b', '2027-04-02'), inv('c', '2027-05-01', { proef: true }), inv('d', '2027-05-01', { paid: '2027-04-03' }));
  const u = L.unpaidInvoices(s, '2027-04-10');
  assert.deepEqual(u.list.map((i) => i.number), ['b', 'a']);
  assert.equal(u.totalCents, 200);
  assert.equal(u.overdue, 1);
});

test('invoice table filter and search', () => {
  const all = [inv('2027-001', '2027-04-02'), inv('2027-002', '2027-05-01'), inv('2027-003', '2027-05-01', { paid: '2027-04-03', client: { name: 'Claes' } })];
  const numbers = (f) => L.filterInvoices(all, f, '2027-04-10').map((i) => i.number);
  assert.deepEqual(numbers({}), ['2027-003', '2027-002', '2027-001']);
  assert.deepEqual(numbers({ status: 'open' }), ['2027-002', '2027-001']);
  assert.deepEqual(numbers({ status: 'overdue' }), ['2027-001']);
  assert.deepEqual(numbers({ status: 'paid' }), ['2027-003']);
  assert.deepEqual(numbers({ query: 'clae' }), ['2027-003']);
  assert.deepEqual(numbers({ query: '002', status: 'paid' }), []);
});

test('client rows count tasks and find the next open visit', () => {
  const s = stateWithTask('2027-04-05');
  s.visits[0].status = 'done';
  const [row] = L.clientRows(s, 'kla', false, '2027-04-05');
  assert.equal(row.tasks, 1);
  assert.equal(row.next, '2027-04-12');
  assert.equal(L.clientRows(s, 'zzz', false, '2027-04-05').length, 0);
  s.clients[0].archived = true;
  assert.equal(L.clientRows(s, '', false, '2027-04-05').length, 0);
  assert.equal(L.clientRows(s, '', true, '2027-04-05').length, 1);
});

test('month grid is monday first, across the year boundary and daylight saving', () => {
  const dec = L.monthGrid('2026-12-15');
  assert.equal(dec[0][0], '2026-11-30');
  assert.equal(dec.at(-1)[6], '2027-01-03');
  assert.equal(dec.length, 5);
  const jan = L.monthGrid('2027-01-31');
  assert.equal(jan[0][0], '2026-12-28');
  assert.equal(jan.at(-1)[6], '2027-01-31');
  for (const month of ['2027-03-01', '2027-10-01']) {
    const all = L.monthGrid(month).flat();
    assert.equal(new Set(all).size, all.length);
    all.forEach((d, i) => { assert.equal(L.weekday(d), i % 7); if (i) assert.equal(L.diffDays(all[i - 1], d), 1); });
  }
  assert.equal(L.monthGrid('2027-02-10').length, 4);
  assert.equal(L.monthGrid('2027-08-10').length, 6);
});

test('price precedence: task or job, then client, then settings', () => {
  const s = stateWithTask('2027-04-05', { billing: 'hourly', priceCents: null });
  const v = s.visits[0];
  const material = { id: 'm1', priceCents: 800 };
  assert.equal(L.visitPrice(s, v), 4500);
  assert.equal(L.materialPrice(s, 'c1', material), 800);
  Object.assign(s.clients[0], { rateCents: 5000, materialPrices: { m1: 650 } });
  assert.equal(L.visitPrice(s, v), 5000);
  assert.equal(L.materialPrice(s, 'c1', material), 650);
  assert.equal(L.linesFromVisits(s, [v])[0].price, '50,00');
  assert.equal(L.visitPrice(s, { ...v, priceCents: 6000 }), 6000);
  s.clients[0].rateCents = 0;
  assert.equal(L.visitPrice(s, v), 0);
});

test('a client rate change never alters a final invoice', () => {
  const s = stateWithTask('2027-04-05', { billing: 'hourly', priceCents: null });
  Object.assign(s.visits[0], { status: 'done', minutes: 120 });
  s.clients[0].rateCents = 5000;
  const inv = L.finaliseInvoice(s, L.makeDraft(s, 'c1', [s.visits[0].id], '2027-04-20'));
  const before = JSON.stringify(inv);
  s.clients[0].rateCents = 9000;
  s.settings.rateCents = 100;
  assert.equal(JSON.stringify(inv), before);
  assert.equal(inv.subtotalCents, 10000);
});

test('data without client rates loads, and inherited prices survive a reload', () => {
  const old = stateWithTask('2027-04-05', { billing: 'hourly', priceCents: 4000 });
  delete old.clients[0].rateCents;
  delete old.clients[0].materialPrices;
  const loaded = L.normalizeState(JSON.parse(JSON.stringify(old)));
  assert.equal(loaded.clients[0].rateCents, null);
  assert.deepEqual(loaded.clients[0].materialPrices, {});
  assert.equal(L.visitPrice(loaded, loaded.visits[0]), 4000);
  const fresh = stateWithTask('2027-04-05', { billing: 'hourly', priceCents: null });
  const again = L.normalizeState(JSON.parse(JSON.stringify(fresh)));
  assert.equal(again.tasks[0].priceCents, null);
  assert.equal(again.visits[0].priceCents, null);
  fresh.clients[0].rateCents = 'veel';
  fresh.clients[0].materialPrices = { a: -1, b: 'x', c: 5 };
  const clean = L.normalizeState(fresh).clients[0];
  assert.equal(clean.rateCents, null);
  assert.deepEqual(clean.materialPrices, { c: 5 });
});

test('editing one recurring visit keeps its work and leaves the series alone', () => {
  const s = stateWithTask('2027-04-05');
  const [first, second] = s.visits;
  const count = s.visits.length;
  Object.assign(first, { minutes: 45, remarks: 'nat' });
  first.checklist[0].done = true;
  first.checklist.push({ text: 'Eigen punt', done: false });
  assert.equal(L.editVisit(first, { desc: 'Maaien en snoeien', date: '2027-04-07', hours: 3 }), true);
  assert.deepEqual(first.checklist.map((c) => [c.text, c.done]), [['Maaien en snoeien', true], ['Eigen punt', false]]);
  assert.deepEqual([first.minutes, first.remarks, first.touched], [45, 'nat', true]);
  assert.equal(second.desc, 'Maaien');
  assert.deepEqual(L.taskChecklist(s.tasks[0], first), ['Maaien', 'Eigen punt']);
  L.regenerateTask(s, 't1', '2027-04-05');
  assert.equal(s.visits.length, count);
  assert.equal(s.visits.filter((v) => v.slot === first.slot).length, 1);
  assert.equal(s.visits.find((v) => v.id === first.id).date, '2027-04-07');
});

test('editing without a change, or a finished visit, does nothing', () => {
  const [v] = stateWithTask('2027-04-05').visits;
  assert.equal(L.editVisit(v, { desc: v.desc, date: v.date, hours: v.hours }), false);
  assert.equal(v.touched, false);
  v.status = 'done';
  assert.equal(L.editVisit(v, { desc: 'Anders' }), false);
  assert.equal(v.desc, 'Maaien');
});

test('standard materials come once, without price and without doubling existing ones', () => {
  const s = L.defaultState();
  s.settings.materials = [{ id: 'm1', name: 'boomschors ', unit: 'zak', priceCents: 800 }];
  assert.equal(L.addStandardMaterials(s), true);
  assert.equal(s.settings.materials.filter((m) => /boomschors/i.test(m.name)).length, 1);
  assert.equal(s.settings.materials[0].priceCents, 800);
  assert.equal(s.settings.materials.find((m) => m.id === 'std-grind').priceCents, null);
  assert.deepEqual(L.pricedMaterials(s).map((m) => m.id), ['m1']);
  s.settings.materials = s.settings.materials.filter((m) => m.id !== 'std-grind');
  const reloaded = L.normalizeState(JSON.parse(JSON.stringify(s)));
  assert.equal(L.addStandardMaterials(reloaded), false);
  assert.ok(!reloaded.settings.materials.some((m) => m.id === 'std-grind'));
});

test('example data prices the standard materials instead of doubling them', () => {
  const s = L.defaultState();
  L.addStandardMaterials(s);
  const count = s.settings.materials.length;
  L.addExampleData(s, '2027-04-02');
  assert.equal(s.settings.materials.length, count);
  assert.equal(L.pricedMaterials(s).length, 3);
});

test('an approved offerte becomes one invoice and its werkbonnen are not billed again', () => {
  const s = L.defaultState();
  L.addExampleData(s, '2027-04-02');
  const clientId = s.clients[0].id;
  const visit = L.loggedVisit({ clientId, date: '2027-04-02', hours: 3, desc: 'Terras' });
  s.visits.push(visit);
  const quote = L.newQuote(s, { clientId, title: 'Terras', today: '2027-03-01' });
  assert.equal(quote.number, 'OFF-2027-001');
  quote.lines.push({ id: 'l1', desc: 'Aanleg terras', qty: '1', unit: 'stuk', price: '500' });
  s.quotes.push(quote);
  assert.equal(L.quoteStatusKey(s, quote, '2027-04-02'), 'expired');
  assert.equal(L.quoteText(s, quote).payment, null);
  assert.throws(() => L.finaliseInvoice(s, L.makeQuoteDraft(s, quote.id, [visit.id], '2027-04-02')), /offerte/);
  quote.status = 'accepted';
  const counters = JSON.stringify(s.settings.counters);
  const inv = L.finaliseInvoice(s, L.makeQuoteDraft(s, quote.id, [visit.id], '2027-04-02'));
  assert.equal(inv.lines.length, 1);
  assert.equal(inv.quoteNumber, 'OFF-2027-001');
  assert.equal(L.isBillable(s, visit), false);
  assert.equal(L.billableQuotes(s).length, 0);
  assert.equal(JSON.stringify(s.settings.counters), counters);
  assert.equal(L.newQuote(s, { clientId, title: '', today: '2027-05-01' }).number, 'OFF-2027-002');
});

test('hours noted afterwards are billed at the client rate, together with the material', () => {
  const s = stateWithTask('2027-04-05');
  s.clients[0].rateCents = 5000;
  const v = L.loggedVisit({ clientId: 'c1', date: '2027-04-02', hours: 3.5, desc: 'Tuinwerk', materials: [{ name: 'Schors', unit: 'zak', qty: 2, priceCents: 800 }] });
  s.visits.push(v);
  assert.equal(L.isBillable(s, v), true);
  const draft = L.makeDraft(s, 'c1', [v.id], '2027-04-05');
  assert.deepEqual(draft.lines.map((l) => [l.qty, l.unit, l.price]), [['3,5', 'uur', '50,00'], ['2', 'zak', '8,00']]);
  assert.equal(L.finaliseInvoice(s, draft).subtotalCents, 19100);
});

const pdfText = (bytes) => Buffer.from(bytes).toString('latin1');

/** Every cross-reference offset must point at its object, or readers reject or repair the file. */
function checkPdf(bytes) {
  const s = pdfText(bytes);
  assert.ok(s.startsWith('%PDF-1.4'));
  const xref = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(s)[1]);
  assert.ok(s.startsWith('xref\n', xref));
  const offsets = [...s.slice(xref).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
  offsets.forEach((offset, i) => assert.ok(s.startsWith(`${i + 1} 0 obj\n`, offset), `object ${i + 1}`));
  return s;
}

function exampleInvoice(proef, extraLines = 0) {
  const s = stateWithTask('2027-04-05');
  s.settings.proef = proef;
  s.settings.company = { name: 'Tuinen (Test)', street: 'B 2', zip: '1000', city: 'Brussel', vat: 'BE 1', iban: 'BE68 5390 0754 7034', bic: '', phone: '', email: '', example: false };
  s.visits[0].status = 'done';
  const draft = L.makeDraft(s, 'c1', [s.visits[0].id], '2027-04-05');
  for (let i = 0; i < extraLines; i++) draft.lines.push({ desc: `Extra lijn ${i}`, qty: '1', unit: 'stuk', price: '1' });
  return L.finaliseInvoice(s, draft);
}

test('the PDF holds the invoice, and the PROEF stamp only in proefmodus', () => {
  const proef = exampleInvoice(true);
  const s = checkPdf(invoicePdf(L.invoiceText(proef)));
  for (const word of ['PROEF', 'Tuinen', '\\(Test\\)', proef.ogm, '\x80', 'PROEF-001']) assert.ok(s.includes(word), word);
  assert.ok(!checkPdf(invoicePdf(L.invoiceText(exampleInvoice(false)))).includes('PROEF'));
});

test('a long invoice runs over several pages', () => {
  const s = checkPdf(invoicePdf(L.invoiceText(exampleInvoice(true, 80))));
  const pages = Number(/\/Type \/Pages \/Count (\d+)/.exec(s)[1]);
  assert.ok(pages >= 3);
  assert.equal(s.split('PROEF \x96 geen').length - 1, pages);
  assert.ok(s.includes(`(Pagina ${pages} van ${pages})`));
});

test('characters outside the PDF font are replaced, never dropped', () => {
  assert.equal(winAnsi('€ é – ’ Łukasz č 漢'), '\x80 é \x96 \x92 Lukasz c ?');
});

/* ---------- partial invoicing ---------- */

function hoursState() {
  const s = stateWithTask('2027-04-05');
  s.visits = [L.makeVisit({
    id: 'w1', clientId: 'c1', desc: 'Snoeien', date: '2027-04-05', billing: 'hourly', priceCents: 5000,
    status: 'done', minutes: 180, materials: [{ name: 'Compost', unit: 'zak', qty: 4, priceCents: 800 }],
  })];
  return s;
}
const bill = (s, draft) => L.finaliseInvoice(s, draft);
const rest = (s) => L.openParts(s, s.visits[0]).map((p) => [p.part === 'work' ? 'work' : p.desc, p.qty]);

test('a werkbon billed in parts keeps the rest open and never bills twice', () => {
  const s = hoursState();
  const draft = L.makeDraft(s, 'c1', ['w1'], '2027-04-06');
  draft.lines[0].qty = '2';
  draft.lines.splice(1, 1);
  assert.deepEqual(L.draftRest(s, draft).map((r) => [r.unit, r.qty]), [['uur', 1], ['zak', 4]]);
  const stale = L.makeDraft(s, 'c1', ['w1'], '2027-04-06');
  const first = bill(s, draft);
  assert.equal(first.subtotalCents, 10000);
  assert.deepEqual(rest(s), [['work', 1], ['Compost', 4]]);
  assert.equal(L.billableVisits(s).length, 1);
  assert.throws(() => bill(s, stale), /niet meer beschikbaar/);

  const next = L.makeDraft(s, 'c1', ['w1'], '2027-04-07');
  assert.deepEqual(next.lines.map((l) => l.qty), ['1', '4']);
  assert.equal(bill(s, next).subtotalCents, 5000 + 3200);
  assert.deepEqual(rest(s), []);
  assert.equal(L.billableVisits(s).length, 0);
});

test('a line left out of a draft can be put back, and a free line counts as billed', () => {
  const s = hoursState();
  const draft = L.makeDraft(s, 'c1', ['w1'], '2027-04-06');
  draft.lines[0].qty = '1';
  draft.lines.splice(1, 1);
  for (const r of L.draftRest(s, draft)) L.addRest(s, draft, r);
  assert.deepEqual(draft.lines.map((l) => l.qty), ['3', '4']);
  assert.deepEqual(L.draftRest(s, draft), []);
  draft.lines[1].price = '0';
  assert.equal(bill(s, draft).subtotalCents, 15000);
  assert.deepEqual(rest(s), []);
});

test('a werkbon with no line left on the draft is not on the invoice', () => {
  const s = hoursState();
  const draft = L.makeDraft(s, 'c1', ['w1'], '2027-04-06');
  draft.lines = [{ desc: 'Voorschot', qty: '1', unit: 'stuk', price: '10' }];
  const invoice = bill(s, draft);
  assert.deepEqual([invoice.visitIds, invoice.workDates, s.visits[0].invoiceId], [[], [], null]);
  assert.deepEqual(rest(s), [['work', 3], ['Compost', 4]]);
});

test('invoices and drafts from before partial invoicing cover the whole werkbon', () => {
  const s = hoursState();
  const old = L.makeDraft(s, 'c1', ['w1'], '2027-04-06');
  delete old.parts;
  old.lines = old.lines.slice(0, 1).map(({ desc, qty, unit, price }) => ({ desc, qty, unit, price }));
  const invoice = bill(s, old);
  assert.equal(invoice.billed, undefined);
  assert.deepEqual(rest(s), []);
  const backup = JSON.parse(JSON.stringify({ app: 'tuinplanner', version: 1, state: s, photos: {} }));
  assert.deepEqual(L.openParts(L.readBackup(backup).state, s.visits[0]), []);
});

test('partial invoices survive a back-up, and proef ones let go when proefmodus is off', () => {
  const s = hoursState();
  const draft = L.makeDraft(s, 'c1', ['w1'], '2027-04-06');
  draft.lines.splice(1, 1);
  bill(s, draft);
  const restored = L.readBackup(JSON.parse(JSON.stringify({ app: 'tuinplanner', version: 1, state: s, photos: {} }))).state;
  assert.deepEqual(rest(restored), [['Compost', 4]]);
  s.settings.proef = false;
  assert.deepEqual(rest(s), [['work', 3], ['Compost', 4]]);
});

test('a werkbon closes once all of it is on an invoice, also for nothing', () => {
  const s = hoursState();
  assert.equal(L.isClosed(s, s.visits[0]), false);
  const draft = L.makeDraft(s, 'c1', ['w1'], '2027-04-06');
  draft.lines.splice(1, 1);
  bill(s, draft);
  assert.equal(L.isClosed(s, s.visits[0]), false);
  const free = bill(s, L.makeFreeDraft(s, 'w1', '2027-04-07'));
  assert.deepEqual([free.totalCents, free.paid], [0, '2027-04-07']);
  assert.match(L.invoiceText(free).payment.before, /^Niets te betalen/);
  assert.equal(L.isClosed(s, s.visits[0]), true);
});

/* ---------- werkbonnen linked to an offerte ---------- */

function quotedState() {
  const s = hoursState();
  const quote = L.newQuote(s, { clientId: 'c1', title: 'Haag', today: '2027-04-01' });
  Object.assign(quote, { status: 'accepted', lines: [{ desc: 'Haag', qty: '1', unit: 'stuk', price: '900' }] });
  s.quotes.push(quote);
  return { s, quote };
}

test('a werkbon linked to an offerte cannot be charged on its own', () => {
  const { s, quote } = quotedState();
  assert.equal(L.linkQuote(s, s.visits[0], quote.id), true);
  assert.equal(L.coveringQuote(s, s.visits[0]).id, quote.id);
  assert.throws(() => bill(s, L.makeDraft(s, 'c1', ['w1'], '2027-04-06')), /hoort bij offerte/);
  assert.equal(s.invoices.length, 0);
  L.linkQuote(s, s.visits[0], null);
  assert.equal(bill(s, L.makeDraft(s, 'c1', ['w1'], '2027-04-06')).visitIds.length, 1);
  assert.equal(L.linkQuote(s, s.visits[0], quote.id), false);
});

test('invoicing an offerte also covers linked work that still has to happen', () => {
  const { s, quote } = quotedState();
  const planned = L.makeVisit({ id: 'w2', clientId: 'c1', desc: 'Haag', date: '2027-04-20', billing: 'hourly', priceCents: null, quoteId: quote.id });
  s.visits.push(planned);
  const invoice = bill(s, L.makeQuoteDraft(s, quote.id, [], '2027-04-06'));
  assert.equal(invoice.subtotalCents, 90000);
  assert.deepEqual([invoice.visitIds, invoice.workDates], [[], []]);
  Object.assign(planned, { status: 'done', minutes: 120 });
  assert.equal(L.isBillable(s, planned), false);
  assert.deepEqual(L.visitsOfQuote(s, quote).map((v) => v.id), ['w2']);
  assert.equal(L.quoteOfVisit(s, planned).id, quote.id);
  // A proef invoice releases it again, still under the offerte.
  s.settings.proef = false;
  assert.equal(L.isBillable(s, planned), true);
  assert.equal(L.coveringQuote(s, planned).id, quote.id);
});

test('the link to an offerte survives a back-up', () => {
  const { s, quote } = quotedState();
  L.linkQuote(s, s.visits[0], quote.id);
  const restored = L.readBackup(JSON.parse(JSON.stringify({ app: 'tuinplanner', version: 1, state: s, photos: {} }))).state;
  assert.equal(L.coveringQuote(restored, restored.visits[0]).id, quote.id);
});

/* ---------- follow-up statuses ---------- */

test('the example set has an offerte, werkbon and factuur in every status, on proef numbers only', () => {
  const s = L.demoState('2027-04-06');
  const found = (list) => [...new Set(list)].sort();
  assert.deepEqual(found(s.quotes.map((q) => L.quoteStep(s, q, '2027-04-06'))), ['accepted', 'declined', 'draft', 'invoiced', 'sent', 'workorder']);
  assert.deepEqual(found(s.invoices.map((i) => L.invoiceStep(i, '2027-04-06'))), ['overdue', 'paid', 'sent', 'unsent']);
  assert.deepEqual(found(s.visits.map((v) => v.status === 'done' && !L.isBillable(s, v))), [false, true]);
  assert.ok(s.invoices.every((i) => i.proef));
  assert.equal(L.unpaidInvoices(s, '2027-04-06').totalCents, 0);
  assert.deepEqual(s.settings.counters, {});
});

test('an offerte changed after sending counts as not sent', () => {
  const { s, quote } = quotedState();
  quote.status = 'open';
  L.markQuoteSent(quote, '2027-04-02');
  assert.equal(L.quoteStep(s, quote, '2027-04-03'), 'sent');
  quote.lines[0].price = '950';
  assert.equal(L.quoteStep(s, quote, '2027-04-03'), 'draft');
});

test('staff on a task follows into its visits and changes nothing about hours or price', () => {
  const today = '2027-04-05';
  const s = stateWithTask(today);
  s.staff.push({ id: 'p1', name: 'A', phone: '', color: '', active: true, removed: false });
  const before = s.visits.map((v) => [v.date, v.hours, v.priceCents]);
  const [moved, other] = s.visits.slice(1);
  L.moveVisit(moved, '2027-04-13');
  L.editVisit(other, { staff: [] });
  other.staff = ['p2'];
  other.touched = true;
  const task = s.tasks[0];
  L.followTaskStaff(s, task, ['p1'], today);
  task.staff = ['p1'];
  L.regenerateTask(s, task.id, today);
  assert.deepEqual(s.visits.find((v) => v.id === moved.id).staff, ['p1']);
  assert.deepEqual(s.visits.find((v) => v.id === other.id).staff, ['p2']);
  assert.deepEqual(s.visits.find((v) => v.date === today).staff, ['p1']);
  assert.equal(s.visits.length, before.length);
  assert.ok(s.visits.every((v) => v.hours === 1 && v.priceCents === 7500));
});

test('a removed person stays on finished werkbonnen and leaves the planning', () => {
  const today = '2027-04-05';
  const s = stateWithTask(today, { staff: ['p1'] });
  s.staff.push({ id: 'p1', name: 'A', phone: '0470', color: '', active: true, removed: false });
  const done = s.visits.find((v) => v.date === today);
  done.status = 'done';
  L.removeStaff(s, 'p1');
  assert.deepEqual(L.listedStaff(s), []);
  assert.deepEqual(L.staffOn(s, done).map((p) => p.name), ['A']);
  assert.equal(s.staff[0].phone, '');
  assert.deepEqual(s.tasks[0].staff, []);
  assert.ok(s.visits.filter((v) => v.status === 'open').every((v) => !v.staff.length));
});

test('staff survive a back-up, and older back-ups without them still load', () => {
  const s = L.defaultState();
  s.staff.push({ id: 'p1', name: 'A', phone: '', color: '#2f6fb0', active: true, removed: false });
  const backup = (state) => ({ app: 'tuinplanner', version: 1, state: JSON.parse(JSON.stringify(state)), photos: {} });
  assert.equal(L.readBackup(backup(s)).state.staff[0].name, 'A');
  const old = backup(s);
  delete old.state.staff;
  assert.deepEqual(L.readBackup(old).state.staff, []);
  old.state.staff = [{ id: 'p1' }];
  assert.throws(() => L.readBackup(old), /personeel/);
});

test('a signature lapses when the offerte or werkbon changes', () => {
  const today = '2027-04-05';
  const s = stateWithTask(today);
  const quote = L.newQuote(s, { clientId: 'c1', title: 'Terras', today });
  quote.lines = [{ id: 'l1', desc: 'Terras', qty: '1', unit: 'stuk', price: '100' }];
  s.quotes.push(quote);
  const sign = (of) => ({ name: 'A', date: today, path: '1 1,200 1', of });
  L.signQuote(quote, sign(L.quoteContent(quote)));
  assert.equal(quote.status, 'accepted');
  assert.equal(quote.decided, today);
  assert.equal(L.quoteText(s, quote).signature.name, 'A');
  quote.lines[0].price = '150';
  assert.equal(L.quoteSignature(quote), null);
  assert.equal(L.quoteText(s, quote).signature, null);
  L.setQuoteStatus(quote, 'open', today);
  assert.equal(quote.signature, undefined);

  const v = s.visits[0];
  Object.assign(v, { status: 'done', materials: [{ name: 'Zand', unit: 'm³', qty: 1, priceCents: 100 }] });
  v.signature = sign(L.visitContent(v));
  assert.equal(L.visitSignature(v).name, 'A');
  v.materials[0].qty = 2;
  assert.equal(L.visitSignature(v), null);
  v.materials[0].qty = 1;
  v.status = 'open';
  assert.equal(L.visitSignature(v), null);
  L.deleteVisit(v);
  assert.equal(v.signature, undefined);
});

test('signatures and reminder dates survive a back-up; a damaged signature is dropped', () => {
  const s = L.demoState('2027-04-05');
  const back = L.readBackup({ app: 'tuinplanner', version: 1, state: JSON.parse(JSON.stringify(s)), photos: {} }).state;
  assert.equal(back.quotes.filter((q) => L.quoteSignature(q)).length, 1);
  assert.equal(back.visits.filter((v) => L.visitSignature(v)).length, 1);
  assert.equal(back.invoices.filter((i) => i.reminded).length, 1);
  back.quotes.forEach((q) => { if (q.signature) q.signature = { name: 1 }; });
  assert.equal(L.normalizeState(back).quotes.filter((q) => 'signature' in q).length, 0);
});

test('phone numbers for WhatsApp', () => {
  const mobile = { number: '32470123456', mobile: true };
  for (const n of ['0470 12 34 56', '0470/12.34.56', '+32 470 12 34 56', '+32 (0)470 12 34 56', '0032470123456', '32470123456', '470123456', '+32 0470 12 34 56']) {
    assert.deepEqual(L.phoneInfo(n), mobile, n);
  }
  assert.deepEqual(L.phoneInfo('02 123 45 67'), { number: '3221234567', mobile: false });
  assert.deepEqual(L.phoneInfo('+31 6 12345678'), { number: '31612345678', mobile: true });
  assert.deepEqual(L.phoneInfo('00352 621 123 456'), { number: '352621123456', mobile: true });
  // A Dutch number without country code must not become a Belgian one.
  for (const n of ['06 12345678', '', 'bel Jan', '0470 12 34 56 of 02 123 45 67', '12345', undefined]) assert.equal(L.phoneInfo(n), null, String(n));
});

test('reminders: only when due, with the reference and without costs', () => {
  const today = '2027-04-05';
  const s = L.demoState(today);
  const due = s.invoices.filter((i) => L.canRemindInvoice(i, today));
  assert.ok(due.length >= 1 && due.every((i) => !i.paid && i.dueDate < today));
  const text = L.invoiceReminder(due[0]).body;
  assert.ok(text.includes(due[0].ogm) && text.includes(due[0].number));
  assert.doesNotMatch(text, /kost|intrest|aanmaning/i);
  const sent = s.quotes.find((q) => L.canRemindQuote(s, q, today));
  assert.ok(L.quoteReminder(s, sent, today).body.includes(sent.number));
  L.markReminded(sent, sent.sent);
  assert.equal(L.quoteReminded(sent), sent.sent);
  L.markQuoteSent(sent, today);
  assert.equal(L.quoteReminded(sent), null);
});

test('a signed werkbon and offerte fit in the PDF', () => {
  const s = L.demoState('2027-04-05');
  const bytes = (doc) => Buffer.from(invoicePdf(doc)).toString('latin1');
  const bon = bytes(L.werkbonText(s, s.visits.find((v) => L.visitSignature(v))));
  assert.match(bon, /\(ondertekend\)/);
  assert.match(bon, /1\.3 w 1 J 1 j [\d. ]+ m /);
  assert.doesNotMatch(bon, /€|\x80/);
  assert.match(bytes(L.quoteText(s, s.quotes.find((q) => L.quoteSignature(q)))), /1\.3 w 1 J/);
});

test('an invoice needs its sender and an account number', () => {
  const full = { name: 'Groen', street: 'Dorp 1', zip: '1755', city: 'Gooik', vat: 'BE 0', iban: 'BE68' };
  assert.deepEqual(L.missingCompanyFields(full), []);
  assert.deepEqual(L.missingCompanyFields({ ...full, name: ' ', iban: '' }), ['name', 'iban']);
  assert.equal(L.missingCompanyFields({}).length, 6);
});

/* ---------- voorschotten and offerte against werkbonnen ---------- */

function stateWithQuote(lines, mode = '21') {
  const s = L.defaultState();
  s.clients.push({ id: 'c1', name: 'Klant', contact: '', street: 'A 1', zip: '1000', city: 'Brussel', vat: 'BE 0123', phone: '', archived: false });
  const q = L.newQuote(s, { clientId: 'c1', title: 'Terras', today: '2027-04-01' });
  Object.assign(q, { lines, vatMode: mode, status: 'accepted', decided: '2027-04-01' });
  s.quotes.push(q);
  return { s, q };
}
const line = (desc, qty, unit, price) => ({ desc, qty, unit, price });
const invoice = (s, draft) => L.finaliseInvoice(s, draft);
const worked = (s, q, id, hours, materials = [], staff) => s.visits.push(L.makeVisit({
  id, clientId: 'c1', desc: 'Terras', date: '2027-04-05', status: 'done', minutes: hours * 60, billing: 'hourly', priceCents: null, quoteId: q.id, materials, ...(staff ? { staff } : {}),
}));

test('voorschotten and the final invoice add up to the offerte, to the cent', () => {
  for (const mode of ['21', '6', 'reverse', 'small']) {
    for (const price of ['1000,05', '10,01', '333,33', '2850', '99,99']) {
      for (const parts of [[30], [30, 30], [33.3, 33.3, 33.3], [50, 25]]) {
        const { s, q } = stateWithQuote([line('Terras', '1', 'stuk', price)], mode);
        const invoices = parts.map((p) => invoice(s, L.makeDepositDraft(s, q.id, p, '2027-04-02')));
        invoices.push(invoice(s, L.makeQuoteDraft(s, q.id, [], '2027-04-10')));
        const full = L.totals(L.parseLines(q.lines), mode);
        for (const key of ['subtotalCents', 'vatCents', 'totalCents']) {
          assert.equal(invoices.reduce((t, i) => t + i[key], 0), full[key], `${mode} ${price} ${parts} ${key}`);
        }
        const last = invoices.at(-1);
        assert.equal(last.lines.reduce((t, l) => t + l.amountCents, 0), last.subtotalCents);
        assert.equal(last.deducted.length, parts.length);
      }
    }
  }
});

test('a voorschot leaves the offerte and its werkbonnen open; the final invoice closes them', () => {
  const { s, q } = stateWithQuote([line('Terras', '1', 'stuk', '1000')]);
  s.visits.push(L.makeVisit({ id: 'v1', clientId: 'c1', desc: 'Terras', date: '2027-04-20', quoteId: q.id }));
  const deposit = invoice(s, L.makeDepositDraft(s, q.id, 30, '2027-04-02'));
  assert.equal(deposit.totalCents, 36300);
  assert.equal(q.invoiceId, null);
  assert.equal(s.visits[0].invoiceId, null);
  assert.ok(L.isQuoteBillable(s, q));
  assert.ok(L.coveringQuote(s, s.visits[0]));
  assert.throws(() => L.makeDepositDraft(s, q.id, 70, '2027-04-02'), /onder 70%/);
  const last = invoice(s, L.makeQuoteDraft(s, q.id, [], '2027-04-21'));
  assert.equal(last.totalCents, 84700);
  assert.equal(q.invoiceId, last.id);
  assert.equal(s.visits[0].invoiceId, last.id);
  assert.match(L.invoiceText(last).rows.at(-1)[0], /voorschot op factuur/i);
});

test('a voorschot made after the final draft is still taken off, and another btw is refused', () => {
  const { s, q } = stateWithQuote([line('Terras', '1', 'stuk', '1000')]);
  const last = L.makeQuoteDraft(s, q.id, [], '2027-04-10');
  invoice(s, L.makeDepositDraft(s, q.id, 40, '2027-04-02'));
  assert.throws(() => invoice(s, { ...last, vatMode: '6' }), /dezelfde btw/);
  assert.throws(() => invoice(s, { ...last, lines: [line('Terras', '1', 'stuk', '300')] }), /creditnota/);
  assert.equal(invoice(s, last).subtotalCents, 60000);
});

test('more hours and materials than the offerte: compared, and added on a line of their own', () => {
  const { s, q } = stateWithQuote([line('Werkuren', '20', 'uur', '45'), line('Boomschors', '5', 'zak', '8')]);
  worked(s, q, 'v1', 18, [{ name: 'Boomschors', unit: 'zak', qty: 8, priceCents: 900 }], ['a', 'b']);
  worked(s, q, 'v2', 12, [{ name: 'Compost', unit: 'm³', qty: 2, priceCents: 3000 }]);
  const draft = L.makeQuoteDraft(s, q.id, ['v1', 'v2'], '2027-04-10');
  assert.equal(L.aboveQuote(s, draft), 0);
  const found = L.compareQuote(s, draft);
  assert.equal(found.team, 1);
  assert.deepEqual(found.rows.map((r) => [r.name, r.offered, r.worked, r.charged]), [['Werkuren', 20, 30, 20], ['Boomschors', 5, 8, 5], ['Compost', null, 2, 0]]);
  L.takeWorked(s, draft, found.rows[0]);
  L.takeWorked(s, draft, found.rows[1]);
  assert.deepEqual(draft.lines.map((l) => [l.desc, l.qty, l.price]), [['Werkuren', '20', '45'], ['Boomschors', '5', '8'], ['Meerwerk: werkuren', '10', '45'], ['Meerwerk: Boomschors', '3', '8']]);
  assert.equal(L.aboveQuote(s, draft), 47400);
  assert.deepEqual(L.compareQuote(s, draft).rows.map((r) => L.canTakeWorked(r)), [false, false, true]);
});

test('fewer hours lower the offerte line; a fixed price offers no hours to change', () => {
  const { s, q } = stateWithQuote([line('Werkuren', '20', 'uur', '45')]);
  worked(s, q, 'v1', 16);
  const draft = L.makeQuoteDraft(s, q.id, ['v1'], '2027-04-10');
  L.takeWorked(s, draft, L.compareQuote(s, draft).rows[0]);
  assert.deepEqual(draft.lines.map((l) => l.qty), ['16']);
  const fixed = stateWithQuote([line('Aanleg terras', '1', 'stuk', '2850')]);
  worked(fixed.s, fixed.q, 'v1', 30);
  const row = L.compareQuote(fixed.s, L.makeQuoteDraft(fixed.s, fixed.q.id, ['v1'], '2027-04-10')).rows[0];
  assert.equal(row.offered, null);
  assert.equal(L.canTakeWorked(row), false);
});

test('a wrong IBAN or Belgian VAT number gets a hint, a right or foreign one does not', () => {
  for (const ok of ['', 'BE68 5390 0754 7034', 'be68539007547034', 'NL91 ABNA 0417 1643 00']) assert.equal(L.companyHint('iban', ok), '', ok);
  for (const wrong of ['abc', 'BE68 5390 0754 7035', 'BE68 5390 0754 703']) assert.ok(L.companyHint('iban', wrong), wrong);
  for (const ok of ['', 'BE 0403.170.701', '0403170701', 'NL000099998B57']) assert.equal(L.companyHint('vat', ok), '', ok);
  for (const wrong of ['123', 'BE 0403.170.702']) assert.ok(L.companyHint('vat', wrong), wrong);
});
