import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../logic.js';
import { callTool, handleMcp } from './mcp.js';
import { trialState } from './demo.js';

const today = '2026-12-24';
function setup() {
  let state = trialState(today);
  const store = { load: () => structuredClone(state), save: (s) => { state = s; } };
  const call = (name, args) => callTool(store, name, args, today);
  return { call, state: () => state, client: (part) => state.clients.find((c) => c.name.includes(part)).id };
}
const report = (klant_id) => ({
  klant_id, uren: 3.5, wie: ['Jef'], gedaan: ['Haag snoeien'],
  materiaal: [{ naam: 'boomschors', aantal: 4, eenheid: 'zakken' }, { naam: 'teelaarde', aantal: 1, eenheid: 'kuub' }],
  volgende: { datum: '2026-12-25', omschrijving: 'Snoeiafval ophalen', uren: 1 },
});

test('two clients with the same name are both returned, a misheard name still matches', async () => {
  const { call } = setup();
  assert.equal((await call('zoek_klant', { naam: 'Peeters' })).klanten.length, 2);
  assert.equal((await call('zoek_klant', { naam: 'Peters Lennik' })).klanten.length, 1);
  assert.equal((await call('zoek_klant', { naam: 'Janssens' })).klanten.length, 0);
});

test('a day report fills the planned werkbon and plans the next one, once', async () => {
  const { call, state, client } = setup();
  const args = report(client('Fam. Peeters'));
  const before = structuredClone(state());
  const check = await call('controleer_dagverslag', args);
  assert.ok(check.samenvatting.includes('3,5 uur'), JSON.stringify(check));
  assert.ok(check.samenvatting.includes('alleen als notitie: 1 m³ Teelaarde'));
  assert.deepEqual(state(), before);
  assert.equal((await call('bewaar_dagverslag', { ...args, code: check.code })).bewaard, true);
  const count = state().visits.length;
  assert.equal((await call('bewaar_dagverslag', { ...args, code: check.code })).bewaard, true);
  assert.equal(state().visits.length, count);
  const v = state().visits.find((x) => x.id === 'v_vandaag');
  assert.deepEqual([v.status, v.minutes, v.staff, v.materials.length, v.materials[0].priceCents], ['done', 210, ['p_jef'], 1, 800]);
  assert.ok(L.isBillable(state(), v));
  assert.equal(state().invoices.length, 0);
  assert.equal(state().visits.filter((x) => x.desc === 'Snoeiafval ophalen').length, 1);
});

test('changed data after the check is not saved', async () => {
  const { call, state, client } = setup();
  const args = report(client('Fam. Peeters'));
  const { code } = await call('controleer_dagverslag', args);
  assert.equal((await call('bewaar_dagverslag', { ...args, uren: 8, code })).bewaard, false);
  assert.equal(state().visits.find((x) => x.id === 'v_vandaag').status, 'open');
});

test('doubt leads to a question instead of a guess', async () => {
  const { call, client } = setup();
  const id = client('Fam. Peeters');
  const ask = async (args) => (await call('controleer_dagverslag', { klant_id: id, ...args })).vragen?.join(' ');
  assert.match(await ask({ gedaan: ['Haag'] }), /Hoeveel uren/);
  assert.match(await ask({ uren: 2, wie: ['Karel'] }), /Ik ken geen Karel/);
  assert.match(await ask({ uren: 2, materiaal: [{ naam: 'boomschors', aantal: 2, eenheid: 'm³' }] }), /staat per zak/);
  assert.match(await ask({ uren: 2, datum: '2027-01-02' }), /Op welke dag/);
});

test('a second report on the same day asks before making another werkbon', async () => {
  const { call, client } = setup();
  const args = { klant_id: client('Fam. Peeters'), uren: 3 };
  await call('bewaar_dagverslag', { ...args, code: (await call('controleer_dagverslag', args)).code });
  assert.match((await call('controleer_dagverslag', { ...args, uren: 4 })).vragen[0], /aanvullen of een nieuwe/);
  assert.match((await call('controleer_dagverslag', { ...args, werkbon_id: 'v_vandaag', uren: 4 })).samenvatting, /Uren van 3 naar 4/);
});

test('MCP protocol: initialise, list, call, and nothing that invoices or removes', async () => {
  const store = { load: () => trialState(today), save() {} };
  const rpc = async (method, params) => (await handleMcp(new Request('http://x/mcp', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) }), store)).json();
  assert.ok((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.instructions);
  assert.deepEqual((await rpc('tools/list')).result.tools.map((t) => t.name), ['planning', 'zoek_klant', 'controleer_dagverslag', 'bewaar_dagverslag']);
  assert.ok((await rpc('tools/call', { name: 'planning', arguments: {} })).result.content[0].text.includes('Haag snoeien'));
  assert.equal((await rpc('tools/call', { name: 'verwijder', arguments: {} })).error.code, -32602);
});
