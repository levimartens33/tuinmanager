// Spraakkoppeling met Claude: een MCP-server met aanmelding (OAuth), als extra toestel op dezelfde databank.
// Apart van server.mjs en op een eigen poort, zodat enkel dit onderdeel publiek hoeft te zijn.
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as L from '../logic.js';
import { clone, localChanges, toRecords, writeRecord } from '../sync-core.js';
import { handleMcp } from '../spraak/mcp.js';
import { checkPassword, openStore, sync } from './server.mjs';

// Enkel hierheen mag na het aanmelden teruggestuurd worden: de vaste terugkeerpagina van Claude.
const REDIRECTS = ['https://claude.ai/api/mcp/auth_callback'];
const ACCESS_SECONDS = 3600;
const REFRESH_MS = 180 * 86400000;
const CODE_MS = 5 * 60000;
// Foute pogingen per kwartier: per naam, en in totaal zodat wisselen van naam niet helpt.
const WINDOW_MS = 15 * 60000;
const MAX_PER_NAME = 5;
const MAX_TOTAL = 30;

const sha = (s) => createHash('sha256').update(s).digest('hex');
const secret = () => randomBytes(32).toString('base64url');

/** De opslag zoals de spraakfuncties ze verwachten, met dezelfde samenvoegregels als elk toestel. */
export function syncStore(db) {
  let base = {};
  let seq = 0;
  return {
    load() {
      const answer = sync(db, { since: 0, changes: [], quotes: true });
      const state = L.defaultState();
      for (const { key, data } of answer.records) writeRecord(state, key, data);
      seq = answer.seq;
      base = clone(Object.fromEntries(toRecords(state)));
      return state;
    },
    save(state) {
      sync(db, { since: seq, changes: localChanges(state, base), quotes: true });
    },
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function loginPage(params, message = '') {
  const hidden = ['client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'response_type', 'state']
    .map((k) => `<input type="hidden" name="${k}" value="${esc(params.get(k) ?? '')}">`).join('');
  return `<!doctype html><html lang="nl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Tuinmanager koppelen</title>
<style>body{font:16px/1.5 system-ui;max-width:24rem;margin:2rem auto;padding:0 1rem}input,button{font:inherit;width:100%;box-sizing:border-box;padding:.6rem;margin:.25rem 0 .75rem}</style>
<h1>Tuinmanager koppelen</h1>
<p><b>${esc(new URL(params.get('redirect_uri')).host)}</b> mag dan de planning lezen, klanten zoeken en werkbonnen noteren. Facturen maken en verwijderen kan het niet.</p>
<p>Klantnamen, adressen, planning en uren worden daarbij naar Claude gestuurd.</p>
<p>Meld je enkel aan als je deze koppeling net zelf in Claude gestart hebt, niet via een link die iemand je stuurde.</p>
${message ? `<p role="alert"><b>${esc(message)}</b></p>` : ''}
<form method="post" action="/oauth/authorize">${hidden}
<label>Naam<input name="name" autocomplete="username" required></label>
<label>Wachtwoord<input name="password" type="password" autocomplete="current-password" required></label>
<button>Koppelen</button></form></html>`;
}

export function createSpraak(db, { publicUrl }) {
  const issuer = new URL(publicUrl).origin;
  const resource = `${issuer}/mcp`;
  const codes = new Map();
  let failures = [];
  const store = syncStore(db);
  let queue = Promise.resolve();

  const json = (status, body, headers = {}) => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const html = (status, body) => ({ status, headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" }, body });
  const oauthError = (error, status = 400) => json(status, { error });

  function client(id) {
    const row = db.prepare('SELECT * FROM voice_clients WHERE id = ?').get(String(id));
    return row && { ...row, redirects: JSON.parse(row.redirects) };
  }

  function register(body) {
    let data;
    try { data = JSON.parse(body); } catch { return oauthError('invalid_client_metadata'); }
    const redirects = data?.redirect_uris;
    if (!Array.isArray(redirects) || !redirects.length || redirects.length > 3 || !redirects.every((u) => REDIRECTS.includes(u))) return oauthError('invalid_redirect_uri');
    // Registreren mag iedereen; wat nooit aangemeld werd, wordt opgeruimd.
    db.prepare('DELETE FROM voice_clients WHERE id NOT IN (SELECT client FROM voice_grants) AND (created < ? OR id IN (SELECT id FROM voice_clients ORDER BY created DESC LIMIT -1 OFFSET 200))')
      .run(Date.now() - 86400000);
    const id = secret();
    db.prepare('INSERT INTO voice_clients VALUES (?, ?, ?, ?)').run(id, String(data.client_name ?? '').slice(0, 80), JSON.stringify(redirects), Date.now());
    return json(201, { client_id: id, redirect_uris: redirects, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] });
  }

  function checkRequest(params) {
    const found = client(params.get('client_id'));
    return !!found && found.redirects.includes(params.get('redirect_uri')) && params.get('response_type') === 'code'
      && params.get('code_challenge_method') === 'S256' && !!params.get('code_challenge');
  }

  function authorize(params, post) {
    if (!checkRequest(params)) return html(400, '<!doctype html><p>Deze koppelaanvraag klopt niet. Verwijder de koppeling in Claude en voeg ze opnieuw toe.</p>');
    if (!post) return html(200, loginPage(params));
    const name = String(params.get('name') ?? '').slice(0, 80);
    failures = failures.filter((f) => Date.now() - f.at < WINDOW_MS);
    if (failures.length >= MAX_TOTAL || failures.filter((f) => f.name === name).length >= MAX_PER_NAME) {
      return html(429, loginPage(params, 'Te veel pogingen. Wacht een kwartier.'));
    }
    if (!checkPassword(db, name, params.get('password'))) {
      failures.push({ name, at: Date.now() });
      return html(401, loginPage(params, 'Naam of wachtwoord klopt niet.'));
    }
    failures = failures.filter((f) => f.name !== name);
    for (const [key, value] of codes) if (value.until < Date.now()) codes.delete(key);
    const code = secret();
    codes.set(sha(code), { user: name, client: params.get('client_id'), redirect: params.get('redirect_uri'), challenge: params.get('code_challenge'), until: Date.now() + CODE_MS });
    const to = new URL(params.get('redirect_uri'));
    to.searchParams.set('code', code);
    if (params.get('state')) to.searchParams.set('state', params.get('state'));
    to.searchParams.set('iss', issuer);
    return { status: 302, headers: { location: to.href }, body: '' };
  }

  function tokens(access, refresh) {
    return json(200, { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh });
  }

  function token(params) {
    const access = secret();
    const refresh = secret();
    const now = Date.now();
    if (params.get('grant_type') === 'authorization_code') {
      const key = sha(params.get('code') ?? '');
      const code = codes.get(key);
      codes.delete(key);
      const proof = createHash('sha256').update(params.get('code_verifier') ?? '').digest('base64url');
      if (!code || code.until < now || code.client !== params.get('client_id') || code.redirect !== params.get('redirect_uri') || code.challenge !== proof) {
        return oauthError('invalid_grant');
      }
      db.prepare('DELETE FROM voice_grants WHERE until < ?').run(now);
      db.prepare('INSERT INTO voice_grants (user, client, access, access_until, refresh, until, created) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(code.user, code.client, sha(access), now + ACCESS_SECONDS * 1000, sha(refresh), now + REFRESH_MS, new Date(now).toISOString());
      return tokens(access, refresh);
    }
    if (params.get('grant_type') === 'refresh_token') {
      const grant = db.prepare('SELECT * FROM voice_grants WHERE refresh = ?').get(sha(params.get('refresh_token') ?? ''));
      if (!grant || grant.until < now || grant.client !== params.get('client_id')) return oauthError('invalid_grant');
      db.prepare('UPDATE voice_grants SET access = ?, access_until = ?, refresh = ?, until = ? WHERE id = ?')
        .run(sha(access), now + ACCESS_SECONDS * 1000, sha(refresh), now + REFRESH_MS, grant.id);
      return tokens(access, refresh);
    }
    return oauthError('unsupported_grant_type');
  }

  async function mcp(req, body) {
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization || '')?.[1];
    const grant = bearer && db.prepare('SELECT id FROM voice_grants WHERE access = ? AND access_until > ?').get(sha(bearer), Date.now());
    if (!grant) return json(401, { error: 'invalid_token' }, { 'www-authenticate': `Bearer resource_metadata="${issuer}/.well-known/oauth-protected-resource"` });
    db.prepare('UPDATE voice_grants SET seen = ? WHERE id = ?').run(new Date().toISOString(), grant.id);
    const request = new Request(resource, { method: req.method, headers: { accept: req.headers.accept ?? '' }, body: req.method === 'POST' ? body : undefined });
    // Eén oproep tegelijk: lezen en bewaren horen bij elkaar.
    const run = queue.then(() => handleMcp(request, store));
    queue = run.catch(() => {});
    const answer = await run;
    return { status: answer.status, headers: Object.fromEntries(answer.headers), body: await answer.text() };
  }

  async function route(req, url, body) {
    const at = `${req.method} ${url.pathname}`;
    if (url.pathname === '/mcp') return mcp(req, body);
    if (at === 'GET /.well-known/oauth-protected-resource' || at === 'GET /.well-known/oauth-protected-resource/mcp') {
      return json(200, { resource, authorization_servers: [issuer] });
    }
    if (at === 'GET /.well-known/oauth-authorization-server') {
      return json(200, {
        issuer, authorization_endpoint: `${issuer}/oauth/authorize`, token_endpoint: `${issuer}/oauth/token`, registration_endpoint: `${issuer}/oauth/register`,
        response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
        code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['none'],
      });
    }
    if (at === 'POST /oauth/register') return register(body);
    if (at === 'GET /oauth/authorize') return authorize(url.searchParams, false);
    if (at === 'POST /oauth/authorize') return authorize(new URLSearchParams(body), true);
    if (at === 'POST /oauth/token') return token(new URLSearchParams(body));
    return json(404, { error: 'not_found' });
  }

  const server = createServer(async (req, res) => {
    const send = ({ status, headers, body }) => {
      res.writeHead(status, { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'cache-control': 'no-store', ...headers });
      res.end(body);
    };
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 64 * 1024) return send(json(413, { error: 'Te groot.' }));
        chunks.push(chunk);
      }
      send(await route(req, new URL(req.url, 'http://localhost'), Buffer.concat(chunks).toString('utf8')));
    } catch (err) {
      console.error(err);
      send(json(500, { error: 'Fout op de server.' }));
    }
  });
  // Publiek bereikbaar: trage of talloze verbindingen mogen niet blijven hangen.
  server.headersTimeout = 10000;
  server.requestTimeout = 15000;
  server.maxConnections = 100;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const publicUrl = process.env.PUBLIC_URL;
  if (!publicUrl?.startsWith('https://')) throw new Error('Zet PUBLIC_URL op het publieke https-adres van deze koppeling.');
  const db = openStore(process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), 'data'));
  const port = Number(process.env.SPRAAK_PORT || 8788);
  createSpraak(db, { publicUrl }).listen(port, '127.0.0.1', () => console.log(`Spraakkoppeling op poort ${port}`));
}
