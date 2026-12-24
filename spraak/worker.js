// Proefopstelling op Cloudflare Workers: alleen verzonnen gegevens, in één Durable Object.
// Het adres bevat een geheim (wrangler secret put SECRET); zonder dat bestaat er niets.
import { DurableObject } from 'cloudflare:workers';
import { handleMcp, overview, todayInBelgium } from './mcp.js';
import { trialState } from './demo.js';

export class Proef extends DurableObject {
  queue = Promise.resolve();

  // Eén verzoek tegelijk, zodat twee oproepen elkaar niet overschrijven.
  fetch(request) {
    const run = this.queue.then(() => this.handle(request));
    this.queue = run.catch(() => {});
    return run;
  }

  async handle(request) {
    const store = {
      load: async () => {
        let state = await this.ctx.storage.get('state');
        if (!state) await this.ctx.storage.put('state', state = trialState(todayInBelgium()));
        return state;
      },
      save: (state) => this.ctx.storage.put('state', state),
    };
    const action = new URL(request.url).pathname.split('/')[2] ?? '';
    if (action === 'mcp') return handleMcp(request, store);
    if (action === 'opnieuw' && request.method === 'POST') {
      await this.ctx.storage.delete('state');
      return new Response('Proefgegevens staan terug op het begin.\n');
    }
    if (action === '' && request.method === 'GET') {
      return new Response(overview(await store.load()), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    }
    return new Response('Niet gevonden', { status: 404 });
  }
}

export default {
  fetch(request, env) {
    const secret = new URL(request.url).pathname.split('/')[1];
    if (!env.SECRET || env.SECRET.length < 24 || secret !== env.SECRET) return new Response('Niet gevonden', { status: 404 });
    return env.PROEF.get(env.PROEF.idFromName('proef')).fetch(request);
  },
};
