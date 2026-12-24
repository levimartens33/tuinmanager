// Wat Claude met de gegevens mag doen. Puur: krijgt de toestand, geeft tekst en (bij bewaren) een
// gewijzigde toestand. Geen facturen, niets verwijderen: daar bestaat hier geen functie voor.
import * as L from '../logic.js';

// Verder vooruit plannen zou duizenden werkbonnen aanmaken, bv. bij een verkeerd verstaan jaartal.
const MAX_AHEAD_DAYS = 366;

const clean = (s) => String(s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
  .replace(/\(voorbeeld\)|\bfam(ilie)?\b\.?|\bmevrouw\b|\bmeneer\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();

function distance(a, b) {
  let row = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
const near = (a, b) => a === b || (Math.min(a.length, b.length) > 3 && distance(a, b) <= 1 + (a.length > 7));

/** Best matches only: exact words first, otherwise words that sound almost the same. */
export function findByName(list, query, label = (x) => x.name) {
  const words = clean(query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const score = (x) => {
    const have = clean(label(x)).split(' ');
    return words.reduce((t, w) => t + (have.includes(w) ? 2 : have.some((h) => near(h, w)) ? 1 : 0), 0);
  };
  const scored = list.map((x) => [score(x), x]).filter(([s]) => s > 0);
  const best = Math.max(0, ...scored.map(([s]) => s));
  return scored.filter(([s]) => s === best).map(([, x]) => x);
}

const clientName = (state, id) => state.clients.find((c) => c.id === id)?.name ?? 'Onbekende klant';
const live = (state) => state.visits.filter((v) => v.status !== 'deleted');
const hoursText = (h) => `${L.decStr(h)} uur`;
const and = (list) => list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} en ${list.at(-1)}`;
const dayText = (date, today) => ({ [today]: 'vandaag', [L.addDays(today, 1)]: 'morgen', [L.addDays(today, -1)]: 'gisteren' })[date] ?? L.fmtDay(date);

function visitLine(state, v) {
  const who = L.staffOn(state, v).map((p) => p.name);
  return {
    werkbon_id: v.id, klant: clientName(state, v.clientId), datum: v.date, omschrijving: v.desc,
    status: v.status === 'open' ? 'gepland' : 'uitgevoerd',
    ...(v.status === 'open' ? { geschatte_uren: v.hours } : { gewerkte_uren: v.minutes / 60 }),
    ...(who.length ? { wie: who } : {}),
  };
}

export function planning(state, today, { datum = today, dagen = 1 } = {}) {
  if (!L.isDate(datum) || datum > L.addDays(today, MAX_AHEAD_DAYS)) return { fout: 'Geef een datum als JJJJ-MM-DD, hoogstens een jaar vooruit.' };
  L.generateVisits(state, today, L.addDays(datum, 31));
  const to = L.addDays(datum, Math.min(Math.max(Math.trunc(dagen) || 1, 1), 14) - 1);
  return {
    vandaag: `${today} (${L.DAY_LONG[L.weekday(today)].toLowerCase()})`,
    werkbonnen: live(state).filter((v) => v.date >= datum && v.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date)).map((v) => visitLine(state, v)),
    personeel: L.activeStaff(state).map((p) => p.name),
  };
}

export function zoekKlant(state, today, { naam }) {
  L.generateVisits(state, today);
  const found = findByName(state.clients.filter((c) => !c.archived), naam, (c) => `${c.name} ${c.contact} ${c.city}`);
  return {
    vandaag: today,
    klanten: found.slice(0, 5).map((c) => ({
      klant_id: c.id, naam: c.name, gemeente: c.city, straat: c.street,
      werkbonnen: live(state).filter((v) => v.clientId === c.id && v.date >= L.addDays(today, -7) && v.date <= L.addDays(today, 14))
        .sort((a, b) => a.date.localeCompare(b.date)).map((v) => visitLine(state, v)),
    })),
    ...(found.length > 1 ? { let_op: 'Meerdere klanten passen. Vraag welke, met gemeente of straat.' } : {}),
    ...(found.length ? {} : { let_op: 'Geen klant gevonden. Vraag de naam opnieuw. Een nieuwe klant maakt hij zelf in de app.' }),
  };
}

function matchStaff(state, names, questions) {
  return (names ?? []).flatMap((name) => {
    const found = findByName(L.activeStaff(state), name);
    if (found.length === 1) return [found[0]];
    questions.push(found.length ? `Bedoel je ${found.map((p) => p.name).join(' of ')}?`
      : `Ik ken geen ${name}. Personeel: ${and(L.activeStaff(state).map((p) => p.name)) || 'niemand'}. Wie bedoel je?`);
    return [];
  });
}

// Zoals je het zegt tegenover zoals het in de app staat.
const UNITS = {
  'm³': ['m3', 'kuub', 'kubiek', 'kubieke meter', 'kubieke meters'],
  'm²': ['m2', 'vierkante meter', 'vierkante meters'],
  kg: ['kg', 'kilo', 'kilos', 'kilogram'],
  zak: ['zak', 'zakken', 'zakje', 'zakjes'],
  stuk: ['stuk', 'stuks', 'plant', 'planten'],
  aanhanger: ['aanhanger', 'aanhangers', 'aanhangwagen', 'remorque', 'remork'],
};
const plain = (u) => String(u ?? '').trim().toLowerCase();
const unitOf = (u) => Object.entries(UNITS).find(([unit, words]) => plain(u) === unit || words.includes(plain(u)))?.[0] ?? plain(u);

// Zonder prijs in de app komt materiaal niet op de rekening: dan wordt het een notitie, met melding.
function matchMaterials(state, clientId, list, questions) {
  const materials = [];
  const unpriced = [];
  for (const { naam, aantal, eenheid } of list ?? []) {
    const found = findByName(state.settings.materials, naam);
    const exact = found.filter((m) => clean(m.name) === clean(naam));
    const hits = exact.length ? exact : found;
    if (!(aantal > 0 && aantal <= 10000)) { questions.push(`Hoeveel ${naam}?`); continue; }
    if (hits.length > 1) { questions.push(`Welk materiaal: ${hits.map((m) => `${m.name} per ${m.unit}`).join(' of ')}?`); continue; }
    const m = hits[0];
    if (m && eenheid && unitOf(eenheid) !== unitOf(m.unit)) {
      questions.push(`${m.name} staat per ${m.unit}. Hoeveel ${m.unit} is dat?`);
      continue;
    }
    if (m?.priceCents != null) materials.push({ name: m.name, unit: m.unit, qty: aantal, priceCents: L.materialPrice(state, clientId, m) });
    else unpriced.push(`${L.decStr(aantal)} ${m?.unit ?? eenheid ?? ''} ${m?.name ?? naam}`.replace(/\s+/g, ' '));
  }
  return { materials, unpriced };
}

async function codeFor(input) {
  const sort = (x) => Array.isArray(x) ? x.map(sort) : x && typeof x === 'object'
    ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sort(x[k])])) : x;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(sort(input))));
  return [...new Uint8Array(hash)].slice(0, 5).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Leest een dagverslag na. Geeft vragen, of een samenvatting met een code en `apply`, dat de toestand
 * wijzigt. Dezelfde invoer geeft dezelfde code, ook na het bewaren: zo wordt niets dubbel gemaakt.
 */
export async function prepare(state, today, input) {
  const { code: _, ...args } = input;
  const date = args.datum ?? today;
  const { klant_id, werkbon_id, nieuwe_werkbon, uren, wie, materiaal, gedaan, notitie, volgende } = args;
  const code = await codeFor({ ...args, datum: date });
  if (state.visits.some((v) => v.spraak?.includes(code))) return { code, al_bewaard: true };

  L.generateVisits(state, today);
  const questions = [];
  const client = state.clients.find((c) => c.id === klant_id && !c.archived);
  if (!client) return { vragen: ['Voor welke klant is dit?'] };
  const work = Boolean(uren != null || materiaal?.length || gedaan?.length || notitie || wie?.length || werkbon_id || nieuwe_werkbon);
  if (!work && !volgende) return { vragen: ['Wat moet ik noteren?'] };

  const parts = [];
  const steps = [];
  if (work) {
    if (!L.isDate(date) || date > today) return { vragen: ['Op welke dag is dat werk gedaan?'] };
    const own = live(state).filter((v) => v.clientId === client.id);
    let visit = null;
    if (werkbon_id) {
      visit = own.find((v) => v.id === werkbon_id);
      if (!visit) return { vragen: ['Die werkbon vind ik niet bij deze klant. Welke bedoel je?'] };
    } else if (!nieuwe_werkbon) {
      const sameDay = own.filter((v) => v.date === date);
      if (sameDay.length === 1 && sameDay[0].status === 'open') visit = sameDay[0];
      else if (sameDay.length) {
        return { vragen: [`Bij ${client.name} staat die dag al: ${sameDay.map((v) => `${v.desc}, ${v.status === 'open' ? 'gepland' : 'uitgevoerd'} (werkbon_id ${v.id})`).join('; ')}. Moet ik die aanvullen of een nieuwe werkbon maken?`] };
      }
    }
    if (visit && L.visitInvoices(state, visit).length) return { vragen: ['Die werkbon staat al op een factuur, die wijzig ik niet. Moet ik een nieuwe maken?'] };
    if (visit?.signature) return { vragen: ['De klant heeft die werkbon getekend, die wijzig ik niet. Moet ik een nieuwe maken?'] };

    const staff = matchStaff(state, wie, questions);
    const { materials, unpriced } = matchMaterials(state, client.id, materiaal, questions);
    const finishes = !visit || visit.status === 'open';
    if (uren == null ? finishes : !(uren > 0 && uren <= 24)) questions.push('Hoeveel uren heb je gewerkt?');

    parts.push(visit
      ? `Bij ${client.name} vul ik de ${visit.status === 'open' ? 'geplande' : 'uitgevoerde'} werkbon "${visit.desc}" van ${dayText(visit.date, today)} aan.`
      : `Bij ${client.name} maak ik een uitgevoerde werkbon voor ${dayText(date, today)}.`);
    if (uren) parts.push(!finishes && visit.minutes ? `Uren van ${L.decStr(visit.minutes / 60)} naar ${L.decStr(uren)}.` : `${hoursText(uren)}.`);
    if (staff.length) parts.push(`Met ${and(staff.map((p) => p.name))}.`);
    if (materials.length) parts.push(`Materiaal: ${and(materials.map((m) => `${L.decStr(m.qty)} ${m.unit} ${m.name}`))}.`);
    if (unpriced.length) parts.push(`Zonder prijs in de app, dus alleen als notitie: ${and(unpriced)}.`);
    if (gedaan?.length) parts.push(`Gedaan: ${and(gedaan)}.`);
    if (notitie) parts.push(`Notitie: ${notitie}.`);

    steps.push(() => {
      let v = visit;
      if (!v) {
        v = L.loggedVisit({ clientId: client.id, date, hours: uren, desc: gedaan?.join(', ') || 'Tuinwerk' });
        v.id = `v_spraak_${code}`;
        state.visits.push(v);
      } else if (v.status === 'open') {
        // Zelfde stappen als "Uitgevoerd" in de app.
        v.plannedDate = v.date;
        Object.assign(v, { status: 'done', date, minutes: Math.round(uren * 60) });
        delete v.workDate;
      } else if (uren) {
        v.minutes = Math.round(uren * 60);
      }
      v.touched = true;
      if (staff.length) v.staff = [...new Set([...(v.staff ?? []), ...staff.map((p) => p.id)])];
      v.materials.push(...materials);
      for (const text of gedaan ?? []) {
        const item = v.checklist.find((c) => clean(c.text) === clean(text));
        if (item) item.done = true;
        else v.checklist.push({ text, done: true });
      }
      const notes = [notitie, unpriced.length && `Materiaal zonder prijs: ${unpriced.join(', ')}`, `Ingesproken via Claude op ${L.fmtDate(today)}`];
      v.remarks = [v.remarks, ...notes].filter(Boolean).join('\n');
      v.spraak = [...(v.spraak ?? []), code];
    });
  }

  if (volgende) {
    const { datum, omschrijving, uren: planned = 1 } = volgende;
    const asked = questions.length;
    if (!L.isDate(datum) || datum < today || datum > L.addDays(today, MAX_AHEAD_DAYS)) questions.push('Op welke dag moet de volgende werkbon?');
    if (!String(omschrijving ?? '').trim()) questions.push('Wat moet er dan gebeuren?');
    if (!(planned > 0 && planned <= 24)) questions.push('Hoeveel uren schat je voor de volgende keer?');
    const people = matchStaff(state, volgende.wie, questions);
    if (questions.length === asked) {
      L.generateVisits(state, today, datum);
      const there = live(state).find((v) => v.clientId === client.id && v.date === datum && v.status === 'open');
      if (there && !volgende.toch_extra) {
        questions.push(`Op ${dayText(datum, today)} staat bij ${client.name} al "${there.desc}" gepland. Toch een extra werkbon?`);
      } else {
        parts.push(`Ik plan ${dayText(datum, today)} bij ${client.name}: ${omschrijving}, ${hoursText(planned)}${people.length ? ` met ${and(people.map((p) => p.name))}` : ''}.`);
        steps.push(() => {
          const v = L.makeVisit({
            id: `v_spraak_${code}_v`, clientId: client.id, date: datum, desc: omschrijving.trim(), hours: planned,
            billing: 'hourly', priceCents: null, touched: true, spraak: [code],
            ...(people.length ? { staff: people.map((p) => p.id) } : {}),
          });
          v.checklist = [{ text: v.desc, done: false }];
          state.visits.push(v);
        });
      }
    }
  }

  if (questions.length) return { vragen: questions };
  return { code, samenvatting: parts.join(' '), apply: () => steps.forEach((s) => s()) };
}
