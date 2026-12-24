// Verzonnen gegevens voor de proef. Bewust met twee families Peeters en materiaal zonder prijs.
import * as L from '../logic.js';

export function trialState(today) {
  const state = L.defaultState();
  L.addStandardMaterials(state);
  L.addExampleData(state, today);
  state.settings.proef = true;
  const prices = { 'std-boomschors': 800, 'std-meststof': 2400, 'std-groenafval': 3500, 'std-graszaad': 900 };
  state.settings.materials = state.settings.materials.filter((m) => m.id.startsWith('std-'))
    .map((m) => ({ ...m, priceCents: prices[m.id] ?? null }));
  const [first] = state.clients;
  state.clients.push({ ...first, id: 'c_peeters_lennik', name: 'Jan Peeters (voorbeeld)', street: 'Kerkweg 12', city: 'Lennik', notes: '' });
  state.staff = [['p_jef', 'Jef', 0], ['p_noor', 'Noor', 1]]
    .map(([id, name, color]) => ({ id, name, phone: '', color: L.STAFF_COLORS[color][0], active: true, removed: false }));
  // Alleen de werkbonnen hieronder, zodat het overzicht kort blijft.
  state.tasks = [];
  state.visits = [];
  const jobs = [['v_vandaag', first.id, 0, 'Haag snoeien', 3], ['v_smet', state.clients[1].id, 0, 'Gazon verticuteren', 2], ['v_morgen', state.clients[2].id, 1, 'Borders wieden', 4]];
  for (const [id, clientId, offset, desc, hours] of jobs) {
    state.visits.push(L.makeVisit({ id, clientId, desc, hours, date: L.addDays(today, offset), billing: 'hourly', priceCents: null, touched: true, checklist: [{ text: desc, done: false }] }));
  }
  return state;
}
