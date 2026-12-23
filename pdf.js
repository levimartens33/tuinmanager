// Writes an invoice as an A4 PDF with real text, without libraries. Uses the built-in Helvetica fonts,
// so nothing has to be embedded and it works offline. No DOM: the logo comes in as JPEG bytes.

import { SIGN_HEIGHT, SIGN_WIDTH, signatureStrokes } from './logic.js';

// Widths per 1000 units for WinAnsi bytes 32-255 (metrics of Liberation Sans, which match Helvetica).
const WIDTHS = {
  F1: [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,750,556,0,222,556,333,1000,556,556,333,1000,667,333,1000,0,611,0,0,222,222,333,333,350,556,1000,333,1000,500,333,944,0,500,667,278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,552,400,549,333,333,333,576,537,333,333,333,365,556,834,834,834,611,667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,556,556,556,556,556,556,556,549,611,556,556,556,556,500,556,500],
  F2: [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584,750,556,0,278,556,500,1000,556,556,333,1000,667,333,1000,0,611,0,0,278,278,500,500,350,556,1000,333,1000,556,333,944,0,500,667,278,333,556,556,556,556,280,556,333,737,370,556,584,333,737,552,400,549,333,333,333,576,556,333,333,333,365,556,834,834,834,611,722,722,722,722,722,722,1000,722,667,667,667,667,278,278,278,278,722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,556,556,556,556,556,556,889,556,556,556,556,556,278,278,278,278,611,611,611,611,611,611,611,549,611,611,611,611,611,556,611,556],
};

// Characters outside Latin-1 that Windows-1252 does have, plus letters that do not decompose.
const CP1252 = { '€': 128, '‚': 130, 'ƒ': 131, '„': 132, '…': 133, '†': 134, '‡': 135, 'ˆ': 136, '‰': 137, 'Š': 138, '‹': 139, 'Œ': 140, 'Ž': 142, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, '˜': 152, '™': 153, 'š': 154, '›': 155, 'œ': 156, 'ž': 158, 'Ÿ': 159 };
const PLAIN = { 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ı': 'i', '−': '-', '‑': '-' };

/** The bytes (as a string of codes below 256) that show `text` with WinAnsiEncoding. */
export function winAnsi(text) {
  let out = '';
  for (const ch of String(text).normalize('NFC')) {
    const code = ch.codePointAt(0);
    if ((code >= 32 && code < 127) || (code >= 160 && code < 256)) out += ch;
    else if (CP1252[ch]) out += String.fromCharCode(CP1252[ch]);
    else if (/\s/.test(ch)) out += ' ';
    else if (PLAIN[ch]) out += PLAIN[ch];
    else {
      const base = ch.normalize('NFD')[0];
      out += base >= ' ' && base <= '~' ? base : '?';
    }
  }
  return out;
}

const width = (bytes, font, size) => {
  let w = 0;
  for (let i = 0; i < bytes.length; i++) w += WIDTHS[font][bytes.charCodeAt(i) - 32] || 556;
  return (w * size) / 1000;
};

/** Splits [text, font] parts into lines no wider than `max`; a word wider than a line is cut. */
function wrap(parts, size, max) {
  const lines = [[]];
  let used = 0;
  const space = (font) => width(' ', font, size);
  for (const [text, font] of parts) {
    for (let word of winAnsi(text).split(' ').filter(Boolean)) {
      let line = lines.at(-1);
      const gap = line.length ? space(font) : 0;
      if (line.length && used + gap + width(word, font, size) > max) {
        lines.push(line = []);
        used = 0;
      }
      while (!line.length && width(word, font, size) > max && word.length > 1) {
        let n = word.length - 1;
        while (n > 1 && width(word.slice(0, n), font, size) > max) n--;
        line.push({ text: word.slice(0, n), font, x: 0 });
        word = word.slice(n);
        lines.push(line = []);
      }
      const x = line.length ? used + space(font) : 0;
      line.push({ text: word, font, x });
      used = x + width(word, font, size);
    }
  }
  return lines;
}

const PAGE = { w: 595.28, h: 841.89, margin: 42 };
const LEFT = PAGE.margin;
const RIGHT = PAGE.w - PAGE.margin;
const BOTTOM = PAGE.h - PAGE.margin - 14;
const GREY = '0.33 0.38 0.34';
const BLACK = '0.09 0.13 0.1';
const num = (n) => String(Math.round(n * 100) / 100);
const escape = (bytes) => bytes.replace(/[\\()]/g, '\\$&');

/**
 * doc: the result of invoiceText() in logic.js. logo: { bytes, width, height } of a JPEG, or null.
 * Returns the PDF file as a Uint8Array.
 */
export function invoicePdf(doc, logo = null) {
  const pages = [];
  let ops;
  let y; // distance from the top of the page

  // One line of text; `at` is its left edge, or its right edge with align 'right'.
  const text = (value, at, top, { font = 'F1', size = 10, align = 'left', color = BLACK } = {}) => {
    const bytes = winAnsi(value);
    const x = align === 'right' ? at - width(bytes, font, size) : at;
    ops.push(`BT /${font} ${size} Tf ${color} rg ${num(x)} ${num(PAGE.h - top)} Td (${escape(bytes)}) Tj ET`);
  };
  const rule = (top) => ops.push(`0.85 0.87 0.84 RG 0.6 w ${num(LEFT)} ${num(PAGE.h - top)} m ${num(RIGHT)} ${num(PAGE.h - top)} l S`);
  const newPage = () => {
    ops = [];
    pages.push(ops);
    y = PAGE.margin;
  };
  const room = (height) => {
    if (y + height > BOTTOM) newPage();
  };
  // Wrapped text at the current height; returns nothing, moves y down.
  const paragraph = (parts, x, max, { size = 10, leading = 14, color = BLACK, align = 'left' } = {}) => {
    for (const line of wrap(parts, size, max)) {
      room(leading);
      y += leading;
      const last = line.at(-1);
      const shift = align === 'right' && last ? max - last.x - width(last.text, last.font, size) : 0;
      for (const word of line) {
        ops.push(`BT /${word.font} ${size} Tf ${color} rg ${num(x + shift + word.x)} ${num(PAGE.h - y)} Td (${escape(word.text)}) Tj ET`);
      }
    }
  };

  newPage();

  /* header: logo left, own company right */
  let logoBottom = y;
  if (logo) {
    const scale = Math.min(190 / logo.width, 70 / logo.height);
    const w = logo.width * scale;
    const h = logo.height * scale;
    ops.push(`q ${num(w)} 0 0 ${num(h)} ${num(LEFT)} ${num(PAGE.h - y - h)} cm /Logo Do Q`);
    logoBottom = y + h;
  }
  const half = (RIGHT - LEFT) / 2 - 10;
  paragraph([[doc.company.name, 'F2']], RIGHT - half, half, { size: 12, leading: 15, align: 'right' });
  for (const line of doc.company.lines) paragraph([[line, 'F1']], RIGHT - half, half, { align: 'right' });
  y = Math.max(y, logoBottom) + 26;

  /* invoice data left, customer right */
  const top = y;
  y += 16;
  text(doc.heading, LEFT, y, { font: 'F2', size: 16 });
  y += 4;
  for (const [label, value] of doc.meta) {
    text(label, LEFT, y + 14, { color: GREY });
    paragraph([[value, 'F1']], LEFT + 82, 170);
  }
  const metaBottom = y;
  y = top;
  paragraph([[doc.customer.name, 'F2']], LEFT + 290, RIGHT - LEFT - 290, { size: 11, leading: 16 });
  for (const line of doc.customer.lines) paragraph([[line, 'F1']], LEFT + 290, RIGHT - LEFT - 290);
  y = Math.max(y, metaBottom) + 28;
  if (doc.subject) {
    paragraph([[doc.subject, 'F2']], LEFT, RIGHT - LEFT, { size: 12, leading: 16 });
    y += 6;
  }

  /* lines */
  // Right edges of quantity, price and amount; a werkbon only has the quantity, at the far right.
  const cols = [RIGHT - 165, RIGHT - 82, RIGHT].slice(4 - doc.head.length);
  const descWidth = cols[0] - LEFT - 80;
  const tableHead = () => {
    y += 12;
    text(doc.head[0], LEFT, y, { font: 'F2', size: 9, color: GREY });
    doc.head.slice(1).forEach((label, i) => text(label, cols[i], y, { font: 'F2', size: 9, color: GREY, align: 'right' }));
    y += 6;
    rule(y);
  };
  tableHead();
  for (const [desc, ...amounts] of doc.rows) {
    const lines = wrap([[desc, 'F1']], 10, descWidth);
    if (y + lines.length * 14 + 8 > BOTTOM) {
      newPage();
      tableHead();
    }
    amounts.forEach((value, i) => text(value, cols[i], y + 15, { align: 'right' }));
    y += 1;
    paragraph([[desc, 'F1']], LEFT, descWidth);
    y += 6;
    rule(y);
  }

  /* totals, kept together */
  room(doc.totals.length * 17 + 12);
  y += 6;
  doc.totals.forEach(([label, value], i) => {
    const last = i === doc.totals.length - 1;
    const style = { font: last ? 'F2' : 'F1', size: last ? 12 : 10 };
    y += last ? 20 : 16;
    text(label, RIGHT - 210, y, style);
    text(value, RIGHT, y, { ...style, align: 'right' });
  });
  y += 24;

  /* payment */
  const full = RIGHT - LEFT;
  if (doc.vatText) {
    paragraph([[doc.vatText, 'F1']], LEFT, full);
    y += 8;
  }
  if (doc.payment) {
    room(48);
    paragraph([[doc.payment.before, 'F1'], [`${doc.payment.ogm}.`, 'F2']], LEFT, full);
  } else {
    // Room to sign below the last sentence.
    room(130);
    for (const sentence of doc.closing) {
      paragraph([[sentence, 'F1']], LEFT, full);
      y += 8;
    }
    if (doc.signature) {
      // Drawn as lines, 210 wide and 70 high, just above the rule.
      const scale = 210 / SIGN_WIDTH;
      const at = ([px, py]) => `${num(LEFT + px * scale)} ${num(PAGE.h - y - py * scale)}`;
      for (const stroke of signatureStrokes(doc.signature.path)) {
        ops.push(`${BLACK} RG 1.3 w 1 J 1 j ${at(stroke[0])} m ${(stroke.length > 1 ? stroke.slice(1) : stroke).map((p) => `${at(p)} l`).join(' ')} S`);
      }
      y += SIGN_HEIGHT * scale;
    } else y += 50;
    rule(y);
  }
  if (doc.footer) {
    y += 10;
    for (const line of doc.footer.split('\n')) {
      if (line.trim()) paragraph([[line, 'F1']], LEFT, full, { color: GREY });
      else y += 10;
    }
  }

  /* stamp and page numbers go on top of every page */
  pages.forEach((page, i) => {
    ops = page;
    if (pages.length > 1) text(`Pagina ${i + 1} van ${pages.length}`, RIGHT, PAGE.h - 28, { size: 8, color: GREY, align: 'right' });
    if (!doc.watermark) return;
    const bytes = winAnsi(doc.watermark);
    const size = 34;
    const angle = (32 * Math.PI) / 180;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const w = width(bytes, 'F2', size);
    const x = PAGE.w / 2 - (cos * w) / 2;
    const base = PAGE.h / 2 - (sin * w) / 2;
    ops.push(`q /Faded gs BT /F2 ${size} Tf 0.75 0.12 0.12 rg ${num(cos)} ${num(sin)} ${num(-sin)} ${num(cos)} ${num(x)} ${num(base)} Tm (${escape(bytes)}) Tj ET Q`);
  });

  return assemble(pages.map((p) => p.join('\n')), logo, doc.title);
}

const latin1 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));

/** Objects, cross-reference table and trailer. */
function assemble(contents, logo, title) {
  const objects = []; // object n is objects[n - 1]: a list of strings and byte arrays
  const add = (...chunks) => objects.push(chunks);
  const stream = (dict, data) => [`<< ${dict} /Length ${data.length} >>\nstream\n`, data, '\nendstream'];

  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(''); // page tree, filled in below
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  add('<< /Type /ExtGState /ca 0.28 >>');
  add(`<< /Title (${escape(winAnsi(title))}) >>`);
  let xobject = '';
  if (logo) {
    add(...stream(`/Type /XObject /Subtype /Image /Width ${logo.width} /Height ${logo.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, logo.bytes));
    xobject = `/XObject << /Logo ${objects.length} 0 R >>`;
  }
  const kids = contents.map((content) => {
    add(...stream('', latin1(content)));
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Contents ${objects.length} 0 R /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /ExtGState << /Faded 5 0 R >> ${xobject} >> >>`);
    return `${objects.length} 0 R`;
  });
  objects[1] = [`<< /Type /Pages /Count ${kids.length} /Kids [${kids.join(' ')}] >>`];

  const chunks = [latin1('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')];
  let length = chunks[0].length;
  const push = (chunk) => {
    const bytes = typeof chunk === 'string' ? latin1(chunk) : chunk;
    chunks.push(bytes);
    length += bytes.length;
  };
  const offsets = objects.map((parts, i) => {
    const offset = length;
    push(`${i + 1} 0 obj\n`);
    parts.forEach(push);
    push('\nendobj\n');
    return offset;
  });
  const xref = length;
  push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) push(`${String(offset).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`);

  const out = new Uint8Array(length);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}
