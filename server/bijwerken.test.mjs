import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(root, 'server', 'bijwerken', 'tuinplanner-bijwerken.sh');

const freePort = () => new Promise((done) => {
  const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); });
});

test('installs a newer tag, rolls back a broken one and refuses unsigned or old ones', async (t) => {
  // Resolved: the server only starts when its path matches the one it was called with (macOS links /var).
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'tp-up-')));
  const [repo, app, data, state] = ['repo', 'app', 'data', 'state'].map((n) => join(dir, n));
  const port = await freePort();
  cpSync(root, repo, { recursive: true, filter: (p) => !/[\\/](\.git|data)$/.test(p) });
  cpSync(repo, app, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'tag.gpgSign=false', '-c', 'commit.gpgSign=false', ...args]);
  const release = (tag, file, text) => {
    writeFileSync(join(repo, file), text);
    git('add', '-A');
    git('commit', '-qm', tag);
    git('tag', tag);
  };
  git('init', '-q');

  // Stands in for systemctl: restarts the server from whatever is in the app folder now.
  const pid = join(dir, 'pid');
  const systemctl = join(dir, 'systemctl');
  writeFileSync(systemctl, `#!/bin/sh
[ -f "${pid}" ] && kill "$(cat "${pid}")" 2>/dev/null
sleep 0.3
DATA_DIR="${data}" PORT=${port} nohup "${process.execPath}" "${app}/server/server.mjs" >"${dir}/server.log" 2>&1 9>&- &
echo $! > "${pid}"
`);
  chmodSync(systemctl, 0o755);
  t.after(() => {
    if (existsSync(pid)) spawnSync('kill', [readFileSync(pid, 'utf8').trim()]);
    rmSync(dir, { recursive: true, force: true });
  });
  const env = {
    ...process.env, REPO: repo, APP: app, STATE: state, DATA_DIR: data, BACKUPS: join(dir, 'backups'),
    SIGNERS: join(dir, 'signers'), URL: `http://127.0.0.1:${port}`, SYSTEMCTL: systemctl, AS_USER: '',
    NODE: process.execPath, TRIES: '5',
  };
  const update = () => spawnSync('bash', [script], { env, encoding: 'utf8' });
  const installed = () => readFileSync(join(state, 'versie'), 'utf8').trim();
  const served = async () => (await fetch(`http://127.0.0.1:${port}/style.css`)).text();

  release('nas-v1', 'style.css', '/* een */');
  let run = update();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual([installed(), await served()], ['nas-v1', '/* een */']);
  assert.ok(existsSync(join(dir, 'backups', 'nas-v1')), 'database copy before the update');

  release('nas-v2', 'server/server.mjs', `${readFileSync(join(repo, 'server', 'server.mjs'), 'utf8')}\nthrow new Error('kapot');\n`);
  run = update();
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.match(run.stdout, /vorige versie terugzetten/);
  assert.deepEqual([installed(), await served()], ['nas-v1', '/* een */']);
  run = update();
  assert.deepEqual([run.status, run.stdout], [0, ''], 'a failed tag is not tried again');

  // nas-v3 repairs it, but a list of signers makes an unsigned tag unacceptable.
  cpSync(join(root, 'server', 'server.mjs'), join(repo, 'server', 'server.mjs'));
  release('nas-v3', 'style.css', '/* drie */');
  writeFileSync(env.SIGNERS, '');
  run = update();
  assert.equal(run.status, 1);
  assert.match(run.stdout, /niet ondertekend/);
  assert.equal(installed(), 'nas-v1');

  // A signed tag from a listed key is installed.
  const key = join(dir, 'key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  writeFileSync(env.SIGNERS, `test@example.invalid ${readFileSync(`${key}.pub`, 'utf8')}`);
  git('-c', 'gpg.format=ssh', '-c', `user.signingkey=${key}`, 'tag', '-s', '-m', 'vier', 'nas-v4');
  run = update();
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.deepEqual([installed(), await served()], ['nas-v4', '/* drie */']);

  git('tag', '-d', 'nas-v4');
  run = update();
  assert.deepEqual([run.status, installed()], [0, 'nas-v4'], 'never back to an older tag');
});
