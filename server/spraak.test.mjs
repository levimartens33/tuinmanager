import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as L from '../logic.js';
import { trialState } from '../spraak/demo.js';
import { todayInBelgium } from '../spraak/mcp.js';
import { importBackup, openStore, setUser, sync } from './server.mjs';
import { createSpraak } from './spraak.mjs';

const callback = 'https://claude.ai/api/mcp/auth_callback';
const password = 'een-lang-wachtwoord';

async function start() {
  const db = openStore(mkdtempSync(join(tmpdir(), 'tp-spraak-')));
  setUser(db, 'piet', password);
  importBackup(db, { app: 'tuinplanner', version: 1, state: trialState(todayInBelgium()), photos: {} });
  const server = createSpraak(db, { publicUrl: 'https://tuin.example' });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${server.address().port}`;
  const form = (path, data) => fetch(url + path, { method: 'POST', redirect: 'manual', body: new URLSearchParams(data) });
  return { db, server, url, form };
}

async function register(env, redirect = callback) {
  return fetch(`${env.url}/oauth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [redirect], client_name: 'Claude' }) });
}

async function login(env) {
  const { client_id } = await (await register(env)).json();
  const verifier = 'v'.repeat(50);
  const ask = { client_id, redirect_uri: callback, response_type: 'code', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 'xyz' };
  assert.equal((await fetch(`${env.url}/oauth/authorize?${new URLSearchParams(ask)}`)).status, 200);
  assert.equal((await env.form('/oauth/authorize', { ...ask, name: 'piet', password: 'fout' })).status, 401);
  const answer = await env.form('/oauth/authorize', { ...ask, name: 'piet', password });
  assert.equal(answer.status, 302);
  const back = new URL(answer.headers.get('location'));
  assert.equal(back.origin + back.pathname, callback);
  assert.equal(back.searchParams.get('state'), 'xyz');
  const exchange = { grant_type: 'authorization_code', client_id, redirect_uri: callback, code: back.searchParams.get('code'), code_verifier: verifier };
  const tokens = await (await env.form('/oauth/token', exchange)).json();
  // A code works once.
  assert.equal((await env.form('/oauth/token', exchange)).status, 400);
  return { client_id, ...tokens };
}

const rpc = (env, token, method, params) => fetch(`${env.url}/mcp`, {
  method: 'POST', headers: { accept: 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});
const call = async (env, token, name, args) => JSON.parse((await (await rpc(env, token, 'tools/call', { name, arguments: args })).json()).result.content[0].text);

test('nothing without signing in, and only Claude may be the return address', async (t) => {
  const env = await start();
  t.after(() => env.server.close());
  const refused = await rpc(env, null, 'tools/list');
  assert.equal(refused.status, 401);
  assert.match(refused.headers.get('www-authenticate'), /resource_metadata="https:\/\/tuin\.example\/\.well-known\/oauth-protected-resource"/);
  assert.equal((await (await fetch(`${env.url}/.well-known/oauth-protected-resource`)).json()).resource, 'https://tuin.example/mcp');
  assert.equal((await register(env, 'https://elders.example/terug')).status, 400);
  assert.equal((await fetch(`${env.url}/api/sync`, { method: 'POST' })).status, 404);
});

test('a day report by voice reaches the other devices; signing in again is needed after a new password', async (t) => {
  const env = await start();
  t.after(() => env.server.close());
  const { client_id, access_token, refresh_token } = await login(env);
  const [found] = (await call(env, access_token, 'zoek_klant', { naam: 'Peeters Gooik' })).klanten;
  const args = { klant_id: found.klant_id, uren: 3.5, wie: ['Jef'], materiaal: [{ naam: 'boomschors', aantal: 4 }] };
  const check = await call(env, access_token, 'controleer_dagverslag', args);
  assert.equal((await call(env, access_token, 'bewaar_dagverslag', { ...args, code: check.code })).bewaard, true);
  assert.equal((await call(env, access_token, 'bewaar_dagverslag', { ...args, code: check.code })).bewaard, true);

  const seen = sync(env.db, { since: 0 });
  const visit = seen.records.find((r) => r.key === 'visit:v_vandaag').data;
  assert.deepEqual([visit.status, visit.minutes, visit.materials.length], ['done', 210, 1]);
  assert.equal(seen.records.filter((r) => r.key.startsWith('invoice:')).length, 0);
  assert.equal(seen.conflicts.length, 0);

  const renewed = await (await env.form('/oauth/token', { grant_type: 'refresh_token', client_id, refresh_token })).json();
  assert.equal((await rpc(env, access_token, 'tools/list')).status, 401);
  assert.equal((await env.form('/oauth/token', { grant_type: 'refresh_token', client_id, refresh_token })).status, 400);
  assert.equal((await rpc(env, renewed.access_token, 'tools/list')).status, 200);
  setUser(env.db, 'piet', 'een-ander-wachtwoord');
  assert.equal((await rpc(env, renewed.access_token, 'tools/list')).status, 401);
});

test('guessing passwords stays blocked when the name keeps changing', async (t) => {
  const env = await start();
  t.after(() => env.server.close());
  const { client_id } = await (await register(env)).json();
  const tryLogin = async (name, pass) => (await env.form('/oauth/authorize', { client_id, redirect_uri: callback, response_type: 'code', code_challenge: 'c', code_challenge_method: 'S256', name, password: pass })).status;
  for (let i = 0; i < 5; i++) assert.equal(await tryLogin('piet', 'fout'), 401);
  assert.equal(await tryLogin('piet', password), 429);
  for (let i = 0; i < 25; i++) await tryLogin(`ander${i}`, 'fout');
  assert.equal(await tryLogin('nog-een', 'fout'), 429);
  assert.equal(await tryLogin('piet', password), 429);
});

test('wrong types and far dates never reach the database', async (t) => {
  const env = await start();
  t.after(() => env.server.close());
  const { access_token } = await login(env);
  const [found] = (await call(env, access_token, 'zoek_klant', { naam: 'Peeters Gooik' })).klanten;
  const before = JSON.stringify(sync(env.db, {}).records);
  const id = found.klant_id;
  for (const bad of [{ uren: '3' }, { uren: 3, gedaan: [{ a: 1 }] }, { uren: 3, materiaal: [{ naam: 'zand', aantal: '4' }] }, { uren: 3, notitie: 'x'.repeat(600) }]) {
    assert.ok((await call(env, access_token, 'controleer_dagverslag', { klant_id: id, ...bad })).fout, JSON.stringify(bad));
    assert.ok((await call(env, access_token, 'bewaar_dagverslag', { klant_id: id, ...bad, code: 'x' })).fout);
  }
  const far = await call(env, access_token, 'controleer_dagverslag', { klant_id: id, volgende: { datum: '2207-01-01', omschrijving: 'x', toch_extra: true } });
  assert.ok(far.vragen);
  assert.ok((await call(env, access_token, 'planning', { datum: '9999-01-01' })).fout);
  assert.equal(JSON.stringify(sync(env.db, {}).records), before);
});
