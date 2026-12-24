// Beheer: node server/admin.mjs gebruiker <naam> | toestellen | intrekken <nr> | stem | stem-intrekken <nr> | backup <map>
import { createInterface } from 'node:readline/promises';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, setUser } from './server.mjs';

const dir = process.env.DATA_DIR || join(dirname(fileURLToPath(import.meta.url)), 'data');
const db = openStore(dir);
const [command, arg] = process.argv.slice(2);

if (command === 'gebruiker' && arg) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const password = await rl.question('Wachtwoord (minstens 12 tekens): ');
  rl.close();
  setUser(db, arg, password);
  console.log(`Gebruiker ${arg} bewaard. Aangemelde toestellen van ${arg} zijn afgemeld.`);
} else if (command === 'toestellen') {
  console.table(db.prepare('SELECT id, user, label, created, seen FROM devices').all());
} else if (command === 'intrekken' && arg) {
  const { changes } = db.prepare('DELETE FROM devices WHERE id = ?').run(Number(arg));
  console.log(changes ? 'Toestel afgemeld.' : 'Geen toestel met dat nummer.');
} else if (command === 'stem') {
  console.table(db.prepare('SELECT id, user, created, seen FROM voice_grants').all());
} else if (command === 'stem-intrekken' && arg) {
  const { changes } = db.prepare('DELETE FROM voice_grants WHERE id = ?').run(Number(arg));
  console.log(changes ? 'Spraakkoppeling afgemeld.' : 'Geen koppeling met dat nummer.');
} else if (command === 'backup' && arg) {
  mkdirSync(arg, { recursive: true, mode: 0o700 });
  const file = join(arg, `tuinplanner-${new Date().toISOString().slice(0, 10)}.db`);
  rmSync(file, { force: true });
  db.prepare('VACUUM INTO ?').run(file);
  // Kept: every copy of the last 30 days, and the newest of each of the last 12 months.
  const copies = readdirSync(arg).filter((f) => /^tuinplanner-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort().reverse();
  const months = [];
  const limit = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  for (const copy of copies) {
    const day = copy.slice(12, 22);
    const month = day.slice(0, 7);
    const newest = !months.includes(month);
    if (newest) months.push(month);
    if (day < limit && !(newest && months.length <= 12)) rmSync(join(arg, copy));
  }
  console.log(file);
} else {
  console.log('Gebruik: node server/admin.mjs gebruiker <naam> | toestellen | intrekken <nr> | stem | stem-intrekken <nr> | backup <map>');
  process.exitCode = 1;
}
