// Een kleine MCP-server (Streamable HTTP, zonder sessies) op de standaard Request en Response,
// zodat ze zowel in Node als in een Cloudflare Worker draait. Geen dependencies.
import * as L from '../logic.js';
import { planning, prepare, zoekKlant } from './tools.js';

const INSTRUCTIONS = `Dit is de planning en het werkbonnenboek van een tuinman. Hij praat met je, vaak in de auto.
Antwoord in Vlaams Nederlands, in korte zinnen die goed klinken als ze voorgelezen worden: geen lijstjes, geen id's, geen codes.
Gok nooit een klant, medewerker, materiaal, datum of getal. Stel bij twijfel één korte vraag per keer.
Verwerk een dagverslag zo: zoek_klant, dan controleer_dagverslag, lees de samenvatting voor en vraag "Klopt dat?".
Pas na een duidelijke ja roep je bewaar_dagverslag aan met dezelfde gegevens en de code. Verbetert hij iets, controleer dan opnieuw.
Zeg nooit dat iets bewaard is voor bewaar_dagverslag dat bevestigt.
Facturen maken of versturen en iets verwijderen kan niet met de stem: dat doet hij zelf in de app.`;

const str = (description) => ({ type: 'string', description });
const num = (description) => ({ type: 'number', description });
const names = { type: 'array', items: { type: 'string' }, description: 'Voornamen van medewerkers die meewerkten, zoals gezegd' };
const REPORT = {
  klant_id: str('Uit zoek_klant of planning'),
  datum: str('Dag waarop het werk gedaan is, JJJJ-MM-DD. Leeg = vandaag'),
  werkbon_id: str('Bestaande werkbon die aangevuld wordt'),
  nieuwe_werkbon: { type: 'boolean', description: 'Alleen als hij zegt dat het een aparte, nieuwe werkbon is' },
  uren: num('Gewerkte uren in totaal, niet maal het aantal personen. Niet invullen als hij het niet zei'),
  wie: names,
  materiaal: {
    type: 'array',
    items: {
      type: 'object', required: ['naam', 'aantal'],
      properties: { naam: str('Zoals gezegd'), aantal: num('Zoals gezegd'), eenheid: str('Alleen als hij die noemde, bv. zak of m²') },
    },
  },
  gedaan: { type: 'array', items: { type: 'string' }, description: 'Uitgevoerde taken, kort' },
  notitie: str('Interne opmerking'),
  volgende: {
    type: 'object', required: ['datum', 'omschrijving'], description: 'Alleen als er een nieuwe werkbon ingepland moet worden',
    properties: {
      datum: str('JJJJ-MM-DD'), omschrijving: str('Wat er moet gebeuren'), uren: num('Geschatte uren'), wie: names,
      toch_extra: { type: 'boolean', description: 'Alleen nadat hij bevestigde dat er een tweede werkbon bij die klant op die dag mag' },
    },
  },
};
const schema = (properties, required = []) => ({ type: 'object', properties, required });
const read = { readOnlyHint: true, openWorldHint: false };

export const TOOLS = [
  { name: 'planning', title: 'Planning bekijken', annotations: read, description: 'Werkbonnen van een dag of periode, met de datum van vandaag en het personeel.', inputSchema: schema({ datum: str('JJJJ-MM-DD, leeg = vandaag'), dagen: num('Aantal dagen, 1 tot 14') }) },
  { name: 'zoek_klant', title: 'Klant zoeken', annotations: read, description: 'Zoekt een klant op naam of gemeente, met de recente en geplande werkbonnen.', inputSchema: schema({ naam: str('Naam zoals gezegd') }, ['naam']) },
  { name: 'controleer_dagverslag', title: 'Dagverslag controleren', annotations: read, description: 'Bewaart niets. Geeft vragen terug, of een samenvatting om voor te lezen en een code. Ook om alleen een werkbon in te plannen (geef dan enkel klant_id en volgende).', inputSchema: schema(REPORT, ['klant_id']) },
  { name: 'bewaar_dagverslag', title: 'Dagverslag bewaren', annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }, description: 'Bewaart wat gecontroleerd en door hem bevestigd is. Geef exact dezelfde gegevens als bij de controle, plus de code.', inputSchema: schema({ ...REPORT, code: str('Uit controleer_dagverslag') }, ['klant_id', 'code']) },
];

// Wat Claude meestuurt komt in de databank: alleen wat precies de beschreven vorm heeft.
function clearArgs(spec, value) {
  if (spec.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const out = {};
    for (const [key, field] of Object.entries(value)) {
      if (field == null || field === '') continue;
      if (!Object.hasOwn(spec.properties, key)) continue;
      const checked = clearArgs(spec.properties[key], field);
      if (checked === undefined) return undefined;
      out[key] = checked;
    }
    return (spec.required ?? []).every((key) => key in out) ? out : undefined;
  }
  if (spec.type === 'array') {
    if (!Array.isArray(value) || value.length > 30) return undefined;
    const out = value.map((item) => clearArgs(spec.items, item));
    return out.includes(undefined) ? undefined : out;
  }
  if (spec.type === 'string') return typeof value === 'string' && value.length <= 500 ? value : undefined;
  if (spec.type === 'number') return Number.isFinite(value) ? value : undefined;
  return typeof value === spec.type ? value : undefined;
}

export const todayInBelgium = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Brussels' }).format(now);

/** store: { load(): state, save(state) } */
export async function callTool(store, name, input, today = todayInBelgium()) {
  const args = clearArgs(TOOLS.find((t) => t.name === name).inputSchema, input ?? {});
  if (!args) return { bewaard: false, fout: 'Die gegevens kloppen niet van vorm. Getallen als getal, teksten kort.' };
  const state = await store.load();
  if (name === 'planning') return planning(state, today, args);
  if (name === 'zoek_klant') return zoekKlant(state, today, args);
  const result = await prepare(state, today, args);
  const { apply, ...answer } = result;
  if (name === 'controleer_dagverslag') {
    return result.al_bewaard ? { al_bewaard: true, zeg: 'Dat staat er al in.' } : answer;
  }
  if (result.al_bewaard) return { bewaard: true, zeg: 'Dat stond er al in, ik heb niets dubbel gemaakt.' };
  if (result.vragen) return { bewaard: false, vragen: result.vragen };
  if (args.code !== result.code) return { bewaard: false, fout: 'De gegevens verschillen van wat gecontroleerd is. Controleer opnieuw en lees het voor.' };
  apply();
  await store.save(state);
  return { bewaard: true, zeg: 'Bewaard.' };
}

export async function handleMcp(request, store) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  let message;
  try {
    message = await request.json();
  } catch {
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Geen geldige JSON' } }, { status: 400 });
  }
  const { id, method, params = {} } = message ?? {};
  if (id === undefined) return new Response(null, { status: 202 });
  // Nieuwere clients proberen dit eerst; een lege 400 doet hen terugvallen op deze versie.
  if (method === 'server/discover') return new Response(null, { status: 400 });
  const stream = /text\/event-stream/.test(request.headers.get('accept') ?? '');
  const send = (body) => stream
    ? new Response(`event: message\ndata: ${JSON.stringify(body)}\n\n`, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
    : Response.json(body);
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  const error = (code, text) => send({ jsonrpc: '2.0', id, error: { code, message: text } });
  if (method === 'initialize') {
    return reply({ protocolVersion: params.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'tuinmanager', version: '0.1' }, instructions: INSTRUCTIONS });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: TOOLS });
  if (method === 'tools/call') {
    if (!TOOLS.some((t) => t.name === params.name)) return error(-32602, 'Onbekende functie');
    try {
      const result = await callTool(store, params.name, params.arguments ?? {});
      return reply({ content: [{ type: 'text', text: JSON.stringify(result) }] });
    } catch (err) {
      console.error(err);
      return reply({ content: [{ type: 'text', text: 'Er ging iets mis, niets bewaard.' }], isError: true });
    }
  }
  return error(-32601, 'Niet ondersteund');
}

/** Wat er nu in de proefgegevens staat, om na een gesprek na te kijken. */
export function overview(state, today = todayInBelgium()) {
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const cards = state.visits.filter((v) => v.status !== 'deleted' && v.date >= L.addDays(today, -7) && v.date <= L.addDays(today, 14))
    .sort((a, b) => a.date.localeCompare(b.date)).map((v) => {
      const lines = [
        v.status === 'done' ? `Uitgevoerd, ${L.decStr(v.minutes / 60)} uur` : `Gepland, ${L.decStr(v.hours)} uur`,
        L.staffOn(state, v).map((p) => p.name).join(', '),
        v.materials.map((m) => `${L.decStr(m.qty)} ${m.unit} ${m.name}`).join(', '),
        v.checklist.filter((c) => c.done).map((c) => c.text).join(', '),
        v.remarks,
      ].filter(Boolean);
      return `<li><b>${esc(L.fmtDay(v.date))} · ${esc(state.clients.find((c) => c.id === v.clientId)?.name ?? '')}</b><br>${esc(v.desc)}<br>${lines.map(esc).join('<br>').replace(/\n/g, '<br>')}</li>`;
    }).join('');
  return `<!doctype html><html lang="nl"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Proefgegevens</title><style>body{font:16px/1.4 system-ui;max-width:32rem;margin:1rem auto;padding:0 1rem}li{margin:0 0 1rem}ul{padding:0;list-style:none}</style><h1>Proefgegevens (verzonnen)</h1><ul>${cards}</ul></html>`;
}
