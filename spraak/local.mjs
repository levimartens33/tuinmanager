// Proberen op je eigen computer: node spraak/local.mjs. Het toont het adres met een geheim erin.
// De gegevens staan in het geheugen, zijn verzonnen en beginnen bij elke start opnieuw.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { handleMcp, overview, todayInBelgium } from './mcp.js';
import { trialState } from './demo.js';

let state = trialState(todayInBelgium());
const store = { load: () => structuredClone(state), save: (next) => { state = next; } };

const secret = process.env.SECRET || randomBytes(18).toString('base64url');
const port = Number(process.env.PORT || 8790);

createServer(async (req, res) => {
  if (req.url !== `/${secret}/mcp`) {
    if (req.url !== `/${secret}`) {
      res.writeHead(404);
      return res.end('Niet gevonden');
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(overview(state));
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const request = new Request('http://local/mcp', { method: req.method, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
  const answer = await handleMcp(request, store);
  res.writeHead(answer.status, Object.fromEntries(answer.headers));
  res.end(await answer.text());
}).listen(port, '127.0.0.1', () => console.log(`Koppeling: http://127.0.0.1:${port}/${secret}/mcp\nOverzicht: http://127.0.0.1:${port}/${secret}`));
