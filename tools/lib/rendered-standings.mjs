const REQUIRED_HEADERS = ['Pos', 'Team', 'Pld', 'W', 'D', 'L', 'GF', 'GA', 'GD', 'Pts'];
const OPTIONAL_HEADERS = new Set(['Qualification or relegation', 'Qualification, relegation or play-offs', 'QR']);

function decodeHtml(value) {
  const named = { amp: '&', apos: "'", gt: '>', lt: '<', nbsp: ' ', quot: '"', ndash: '–', minus: '−' };
  return String(value).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, entity) => {
    if (entity[0] === '#') {
      const number = entity[1].toLowerCase() === 'x' ? Number.parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return Number.isFinite(number) ? String.fromCodePoint(number) : whole;
    }
    return named[entity.toLowerCase()] ?? whole;
  });
}

function text(html, stripLetterMarkers = true) {
  const decoded = decodeHtml(String(html).replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' '));
  return (stripLetterMarkers ? decoded.replace(/\[[a-z]\]/gi, '') : decoded).replace(/\s+/g, ' ').trim();
}

function attribute(markup, name) {
  const match = markup.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match ? decodeHtml(match[1] ?? match[2] ?? match[3]) : null;
}

function stripReferences(html) {
  return html.replace(/<sup\b((?:"[^"]*"|'[^']*'|[^'">])*)>[\s\S]*?<\/sup>/gi, (sup, attributes) =>
    /(?:^|\s)reference(?:\s|$)/i.test(attribute(attributes, 'class') ?? '') ? '' : sup);
}

function cells(row) {
  return [...row.matchAll(/<(th|td)\b([^>]*)>([\s\S]*?)<\/\1>/gi)].map((match) => ({
    kind: match[1].toLowerCase(), attributes: match[2], html: match[3], value: text(match[3]),
  }));
}

function integer(value, context) {
  const normalized = value.replace(/^[−–]/, '-').replace(/^\+/, '');
  if (!/^-?\d+$/.test(normalized)) throw new Error(`${context}: expected integer in ${JSON.stringify(value)}`);
  return Number(normalized);
}

function referenceNotes(html) {
  const notes = new Map();
  for (const match of html.matchAll(/<li\b([^>]*)>([\s\S]*?)<\/li>/gi)) {
    const id = attribute(match[1], 'id');
    if (id?.startsWith('cite_note-')) notes.set(`#${id}`, text(stripReferences(match[2])).replace(/^\^\s*/, '').trim());
  }
  return notes;
}

function teamLink(cell, context) {
  for (const match of cell.html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const title = attribute(match[1], 'title');
    const href = attribute(match[1], 'href');
    if (title && href?.startsWith('/wiki/') && !href.includes('#')) return { title, name: text(match[2]) };
  }
  throw new Error(`${context}: Team cell has no article link`);
}

function* linkedNotes(cell, notes) {
  for (const match of cell.html.matchAll(/<a\b([^>]*)>/gi)) {
    const href = attribute(match[1], 'href');
    if (notes.has(href)) yield notes.get(href);
  }
}

const SMALL_NUMBERS = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const UNIT = SMALL_NUMBERS.slice(1, 10).join('|');
const UNDER_HUNDRED = `(?:${TENS.join('|')})(?:[- ](?:${UNIT}))?|${SMALL_NUMBERS.join('|')}`;
const AMOUNT = `(?:\\d+|(?:${UNIT}) hundred(?: (?:and )?(?:${UNDER_HUNDRED}))?|${UNDER_HUNDRED}|an?)`;
const AMOUNTS = `${AMOUNT}(?:(?: (?:or|and|to) |[-–])${AMOUNT})*`;
const POINTS = `(?:${AMOUNTS}[- ]+)?points?\\b`;

function pointAmount(amount) {
  if (/^\d+$/.test(amount)) return Number(amount);
  if (amount === 'a' || amount === 'an') return 1;
  const words = amount.split(/[- ]+/);
  const hundreds = words[1] === 'hundred' ? SMALL_NUMBERS.indexOf(words.shift()) * 100 : 0;
  return words.reduce((total, word) => {
    if (TENS.includes(word)) return total + (TENS.indexOf(word) + 2) * 10;
    return total + Math.max(0, SMALL_NUMBERS.indexOf(word));
  }, hundreds);
}

function adjustmentPattern(verb, noun) {
  const action = `(?:${verb})`;
  const change = `(?:${noun})`;
  return new RegExp(
    `\\b(?:${action} ${POINTS}|${POINTS} (?:(?:was|were|have been|has been|had been) )?${action}\\b|${POINTS}[- ]${change}\\b|${change} of ${POINTS})`,
    'gi',
  );
}

const ADJUSTMENT_PATTERNS = [
  [-1, adjustmentPattern('deducted|docked', 'deduction|docking')],
  [1, adjustmentPattern('awarded|restored', 'award|restoration')],
];
const POINT_AMOUNTS = new RegExp(`\\b(${AMOUNTS})[- ]+points?\\b`, 'gi');
const AMOUNT_TOKEN = new RegExp(`\\b${AMOUNT}\\b`, 'g');

function adjustmentReason(reasons, adjustment, context) {
  let candidate = null;
  const signs = new Set();
  const amounts = new Set();
  for (const reason of reasons) {
    const matches = ADJUSTMENT_PATTERNS.filter(([, pattern]) => [...reason.matchAll(pattern)].some((match) => {
      const prefix = reason.slice(0, match.index).split(/[.!?]/).at(-1);
      return !/\b(?:not|never|no|without|if|could|would|may|might|will|cannot|neither|nor|none)\b|\b\w+n['’]t\b/i.test(prefix)
        && !/^\s+(?:was|were|is|has been)\s+(?:(?:\w+)\s+)*(?:not|never)\b/i.test(reason.slice(match.index + match[0].length));
    }));
    if (!matches.length) continue;
    candidate ??= reason;
    for (const [sign] of matches) signs.add(sign);
    for (const [, quantity] of reason.toLowerCase().matchAll(POINT_AMOUNTS)) {
      for (const [amount] of quantity.matchAll(AMOUNT_TOKEN)) amounts.add(pointAmount(amount));
    }
  }
  const error = `${context}: points adjustment ${adjustment}`;
  if (!candidate) throw new Error(`${error} has no qualifying note`);
  if (signs.size > 1 || amounts.size > 1) throw new Error(`${error} has ambiguous notes or amounts`);
  if (!signs.has(Math.sign(adjustment))) throw new Error(`${error} has a note with the wrong sign`);
  if (amounts.size && !amounts.has(Math.abs(adjustment))) {
    throw new Error(`${error} does not match note amount ${[...amounts][0]}`);
  }
  return candidate;
}

export function haveEqualRankingStats(a, b) {
  return a.points === b.points && a.gf - a.ga === b.gf - b.ga && a.gf === b.gf;
}

/** Parse one MediaWiki-rendered Sports table without trusting browser HTML recovery. */
export function parseRenderedStandings(html, {
  context = 'rendered standings', expectedClubs, pointSystem = { win: 3, draw: 1, loss: 0 }, allowTies = false,
} = {}) {
  if (typeof html !== 'string') throw new Error(`${context}: rendered HTML is missing`);
  const candidates = [...html.matchAll(/<table\b([^>]*)>([\s\S]*?)<\/table>/gi)]
    .filter((match) => /(?:^|\s)wikitable(?:\s|$)/i.test(attribute(match[1], 'class') ?? ''));
  const matches = candidates.map((match) => {
    const rows = [...match[2].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) => cells(row[1]));
    return { html: match[0], rows, headerIndex: rows.findIndex((row) => row.map((cell) => cell.value).join('|').startsWith('Pos|Team|')) };
  }).filter((table) => table.headerIndex >= 0);
  if (matches.length !== 1) throw new Error(`${context}: expected exactly one standings wikitable, found ${matches.length}`);
  const table = matches[0];
  const headers = table.rows[table.headerIndex].map((cell) => cell.value);
  if (headers.slice(0, REQUIRED_HEADERS.length).join('|') !== REQUIRED_HEADERS.join('|')) {
    throw new Error(`${context}: columns are ${headers.join(', ')}; expected ${REQUIRED_HEADERS.join(', ')}`);
  }
  const extras = headers.slice(REQUIRED_HEADERS.length);
  if (extras.some((header) => !OPTIONAL_HEADERS.has(header)) || extras.length > 1) {
    throw new Error(`${context}: unexpected columns ${extras.join(', ') || '(none)'}`);
  }
  const notes = referenceNotes(html);
  const dataRows = table.rows.slice(table.headerIndex + 1).filter((row) => row.some((cell) => cell.kind === 'td'));
  if (Number.isInteger(expectedClubs) && dataRows.length !== expectedClubs) {
    throw new Error(`${context}: row count ${dataRows.length} does not match clubs ${expectedClubs}`);
  }
  const seenPositions = new Set();
  const standings = [];
  for (const [rowIndex, row] of dataRows.entries()) {
    // The optional qualification column uses rowspan, so subsequent rows can
    // legitimately omit that final cell. Required statistical cells never do.
    if (row.length < REQUIRED_HEADERS.length || row.length > headers.length) {
      throw new Error(`${context}: row ${rowIndex + 1} has ${row.length} cells; expected ${REQUIRED_HEADERS.length}${headers.length === REQUIRED_HEADERS.length ? '' : ` or ${headers.length}`}`);
    }
    const values = Object.fromEntries(REQUIRED_HEADERS.filter((header) => header !== 'Team').map((header) => {
      const index = REQUIRED_HEADERS.indexOf(header);
      const cell = row[index];
      const value = header === 'Pts' ? text(stripReferences(cell.html), false) : cell.value;
      return [header, integer(value, `${context} row ${rowIndex + 1} ${header}`)];
    }));
    const team = teamLink(row[1], `${context} row ${rowIndex + 1}`);
    if (values.Pld !== values.W + values.D + values.L) throw new Error(`${context} ${team.title}: Pld does not equal W+D+L`);
    if (values.GD !== values.GF - values.GA) throw new Error(`${context} ${team.title}: GD does not equal GF-GA`);
    const expectedPoints = values.W * pointSystem.win + values.D * pointSystem.draw + values.L * pointSystem.loss;
    const adjustment = values.Pts - expectedPoints;
    const teamNotes = linkedNotes(row[1], notes);
    const reason = adjustment
      ? adjustmentReason([...teamNotes, ...linkedNotes(row[9], notes)], adjustment, `${context} ${team.title}`)
      : teamNotes.next().value ?? null;
    const entry = {
      position: values.Pos, teamTitle: team.title, teamName: team.name, pld: values.Pld,
      w: values.W, d: values.D, l: values.L, gf: values.GF, ga: values.GA, gd: values.GD,
      points: values.Pts, adjustment, adjustmentReason: reason,
    };
    const rankContext = `${context} ${team.title}: position ${entry.position}`;
    const previous = standings.at(-1);
    if (seenPositions.has(entry.position)) {
      if (!allowTies) throw new Error(`${rankContext} is repeated; shared positions are disabled`);
      if (previous.position !== entry.position) throw new Error(`${rankContext} repeats a non-adjacent position`);
      if (!haveEqualRankingStats(previous, entry)) throw new Error(`${rankContext} is repeated with different points, goal difference, or goals scored`);
    } else if (entry.position !== rowIndex + 1) {
      throw new Error(`${rankContext} is out of order; expected position ${rowIndex + 1}`);
    }
    seenPositions.add(entry.position);
    standings.push(entry);
  }
  return standings;
}
