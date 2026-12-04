import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { extractLinks, findTemplates, plainText, sectionRanges } from '../tools/lib/wikitext.mjs';
import { safeName } from '../tools/lib/source-api.mjs';
import { seasonTopScorers } from '../tools/lib/core-data.mjs';

const ROOT = resolve(import.meta.dirname, '..');

function splitCells(line, delimiter) {
  const cells = [];
  let start = 0; let braces = 0; let brackets = 0;
  for (let index = 0; index < line.length - 1; index += 1) {
    const pair = line.slice(index, index + 2);
    if (pair === '{{') { braces += 1; index += 1; }
    else if (pair === '}}' && braces) { braces -= 1; index += 1; }
    else if (pair === '[[') { brackets += 1; index += 1; }
    else if (pair === ']]' && brackets) { brackets -= 1; index += 1; }
    else if (!braces && !brackets && pair === delimiter) {
      cells.push(line.slice(start, index)); start = index + 2; index += 1;
    }
  }
  cells.push(line.slice(start));
  return cells;
}

function cell(raw) {
  const text = raw.trim();
  let braces = 0; let brackets = 0;
  for (let index = 0; index < text.length; index += 1) {
    const pair = text.slice(index, index + 2);
    if (pair === '{{') { braces += 1; index += 1; }
    else if (pair === '}}' && braces) { braces -= 1; index += 1; }
    else if (pair === '[[') { brackets += 1; index += 1; }
    else if (pair === ']]' && brackets) { brackets -= 1; index += 1; }
    else if (text[index] === '|' && !braces && !brackets) {
      const attributes = text.slice(0, index);
      return { value: text.slice(index + 1).trim(), rowspan: Number(attributes.match(/rowspan\s*=\s*["']?(\d+)/i)?.[1] ?? 1) };
    }
  }
  return { value: text, rowspan: 1 };
}

function rawRows(table) {
  const rows = [];
  const body = table.split('\n').slice(1, -1).join('\n');
  for (const block of body.split(/^\s*\|-.*$/m)) {
    const cells = []; let pending = '';
    const flush = () => {
      if (!pending) return;
      const marker = pending[0];
      for (const part of splitCells(pending.slice(1), marker === '!' ? '!!' : '||')) cells.push(cell(part));
      pending = '';
    };
    for (const line of block.split('\n')) {
      if (/^\s*\|\+/.test(line)) continue;
      const marked = line.match(/^\s*([|!])(?![}|])([\s\S]*)$/);
      if (marked) { flush(); pending = `${marked[1]}${marked[2]}`; }
      else if (pending) pending += `\n${line}`;
    }
    flush();
    if (cells.length) rows.push(cells);
  }
  return rows;
}

function tablesIn(section) {
  const tables = []; const lines = section.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^\s*\{\|/.test(lines[index])) continue;
    const start = index;
    while (index < lines.length && !/^\s*\|\}\s*$/.test(lines[index])) index += 1;
    if (index === lines.length) throw new Error('top-scorer table is not closed with |}');
    tables.push(lines.slice(start, index + 1).join('\n'));
  }
  return tables;
}

/** Strict source reader for the audit. Deliberately independent from both
 * seasonTopScorers and parseWikitables. */
export function readSourceTopScorers(articleText) {
  let clean = String(articleText).replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref\b[^>]*\/\s*>/gi, '')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref\s*>/gi, '');
  const templates = findTemplates(clean);
  const footnotes = templates.filter((template) => /^(?:refn|efn(?:-[\w-]+)?|notetag|#tag\s*:\s*ref)$/i.test(template.name));
  const outermost = footnotes.filter((template) => !footnotes.some((other) => other.start < template.start && other.end >= template.end));
  for (const template of outermost.sort((a, b) => b.start - a.start)) clean = clean.slice(0, template.start) + clean.slice(template.end);
  const allSections = sectionRanges(clean);
  const sections = allSections.filter((section) => /top\s*(?:goal)?scorers?|goalscorers?/i.test(section.title)
    && !/pichichi/i.test(section.title)
    && !allSections.some((parent) => /pichichi/i.test(parent.title) && parent.start < section.start && parent.end >= section.end));
  const headerFor = (rows) => rows.findIndex((row) => {
    const headers = row.map((item) => plainText(item.value).trim().toLowerCase());
    return headers.includes('player') && headers.includes('goals');
  });
  const candidates = sections.flatMap((section) => {
    let content = section.content;
    const pichichiSections = sectionRanges(content).filter((subheading) => /pichichi/i.test(subheading.title));
    const pichichi = pichichiSections.filter((subheading) => !pichichiSections.some((parent) => parent.start < subheading.start && parent.end >= subheading.end));
    for (const subheading of pichichi.sort((a, b) => b.start - a.start)) content = content.slice(0, subheading.start) + content.slice(subheading.end);
    return tablesIn(content).map(rawRows).filter((rows) => headerFor(rows) >= 0);
  });
  if (candidates.length !== 1) throw new Error(`expected one top-scorer table, found ${candidates.length}`);
  const rows = candidates[0];
  const headerIndex = headerFor(rows);
  const headers = rows[headerIndex].map((item) => plainText(item.value).trim().toLowerCase());
  const columns = (pattern) => headers.map((value, index) => pattern.test(value) ? index : -1).filter((index) => index >= 0);
  const rankColumns = columns(/^rank$/); const playerColumns = columns(/^player$/); const goalColumns = columns(/^goals$/);
  if (rankColumns.length !== 1 || playerColumns.length !== 1 || goalColumns.length !== 1) {
    throw new Error('top-scorer headers are ambiguous');
  }
  const [rankColumn] = rankColumns; const [playerColumn] = playerColumns; const [goalColumn] = goalColumns;
  const width = headers.length;
  const active = Array(width).fill(null);
  const output = [];
  for (const row of rows.slice(headerIndex + 1)) {
    const full = Array(width).fill(null);
    for (let index = 0; index < width; index += 1) if (active[index]) {
      full[index] = active[index].cell;
      active[index].remaining -= 1;
      if (!active[index].remaining) active[index] = null;
    }
    for (const item of row) {
      const index = full.findIndex((value) => value == null);
      if (index < 0) throw new Error('top-scorer row conflicts with an active rowspan');
      full[index] = item;
      if (!Number.isInteger(item.rowspan) || item.rowspan < 1) throw new Error('invalid top-scorer rowspan');
      if (item.rowspan > 1) active[index] = { cell: item, remaining: item.rowspan - 1 };
    }
    if (full.some((item) => item == null)) throw new Error('top-scorer row has a missing cell without rowspan');
    const playerCell = full[playerColumn].value;
    let target = extractLinks(playerCell).find((link) => !/^(?:File|Image|Flag):/i.test(link.target))?.target ?? null;
    if (!target) {
      const template = findTemplates(playerCell).find((item) => /^(?:sortkeyname|sortname|sort name)$/i.test(item.name));
      target = template && (template.params['3'] || [template.params['1'], template.params['2']].filter(Boolean).join(' '));
    }
    const rankText = plainText(full[rankColumn].value).trim();
    const rank = /^\d+$/.test(rankText) ? Number(rankText) : null;
    const goalText = plainText(full[goalColumn].value).replace(/,/g, '').trim();
    let goals = /^\d+$/.test(goalText) ? Number(goalText) : null;
    const split = goalText.match(/^(\d+) \((\d+(?:\/\d+){1,2})\)$/);
    if (split) {
      goals = Number(split[1]);
      if (split[2].split('/').map(Number).reduce((sum, value) => sum + value, 0) !== goals) {
        throw new Error(`top-scorer goals do not add up: ${goalText}`);
      }
    }
    if (!target || !Number.isInteger(rank) || !Number.isInteger(goals)) {
      throw new Error(`unreadable top-scorer row for ${target ?? 'unknown player'} (rank=${rank}, goals=${goals})`);
    }
    output.push({ target, rank, goals });
  }
  if (active[rankColumn] || active[goalColumn]) throw new Error('top-scorer table ended before a rank/goals rowspan was used up');
  if (output.length < 10) throw new Error(`top-scorer table has only ${output.length} rows`);
  const reaches = Math.max(...output.map((row) => row.rank + output.filter((other) => other.rank === row.rank).length - 1));
  if (reaches < 8) throw new Error('top-scorer table does not reach rank 8');
  return output;
}

export function checkSourceCompleteness(articleText, topScorers) {
  const source = readSourceTopScorers(articleText);
  const parsed = topScorers.map((row) => ({ target: row.player, rank: row.rank, goals: row.goals }));
  if (JSON.stringify(source) !== JSON.stringify(parsed)) throw new Error('parsed top scorers do not exactly match source rows');
  return source.length;
}

export function checkInternalConsistency(season) {
  const clubs = new Set(season.table.map((row) => row.club));
  const seen = new Set();
  let prior = Infinity;
  for (const row of season.topScorers) {
    if (!Number.isInteger(row.goals) || row.goals <= 0) throw new Error(`${season.id}: goals must be positive integers`);
    if (row.goals > prior) throw new Error(`${season.id}: goals rise down the list`);
    prior = row.goals;
    const identity = row.playerId ?? row.player;
    if (seen.has(identity)) throw new Error(`${season.id}: duplicate player ${identity}`);
    seen.add(identity);
    const rank = 1 + season.topScorers.filter((item) => item.goals > row.goals).length;
    if (row.rank !== rank) throw new Error(`${season.id}: wrong rank for ${identity}`);
    if (!clubs.has(row.club)) throw new Error(`${season.id}: scorer club is outside the season table`);
  }
  return season.topScorers.length;
}

const identity = (row) => row.playerId ?? row.player;

function matchedRows(baseRows, currentRows) {
  const used = new Set();
  const matches = baseRows.map(() => -1);
  for (let baseIndex = 0; baseIndex < baseRows.length; baseIndex += 1) {
    const old = baseRows[baseIndex];
    if (!old.playerId) continue;
    const index = currentRows.findIndex((row, currentIndex) => !used.has(currentIndex) && row.playerId === old.playerId);
    if (index < 0) continue;
    matches[baseIndex] = index;
    used.add(index);
  }
  for (let baseIndex = 0; baseIndex < baseRows.length; baseIndex += 1) {
    if (matches[baseIndex] >= 0) continue;
    const old = baseRows[baseIndex];
    // A rename plus a lost id cannot be distinguished from a departure, so
    // title fallback is allowed only where at least one side already lacks id.
    const index = currentRows.findIndex((row, currentIndex) => !used.has(currentIndex)
      && row.player === old.player && (!old.playerId || !row.playerId));
    if (index < 0) continue;
    matches[baseIndex] = index;
    used.add(index);
  }
  return baseRows.map((old, index) => [old, matches[index] < 0 ? null : currentRows[matches[index]]]);
}

function sameIdentity(old, current) {
  if (old.playerId && !current.playerId) return false;
  return old.playerId && current.playerId
    ? old.playerId === current.playerId
    : old.player === current.player;
}

export function checkAgainstBase(base, current) {
  if (!base) return 'no-base';
  if (!current) throw new Error(`${base.id}: base season missing from current data`);
  for (const old of base.topScorers) for (const next of current.topScorers) {
    if (old.player === next.player && old.playerId && next.playerId && old.playerId !== next.playerId) {
      throw new Error(`${current.id}: player identity changed for ${old.player}`);
    }
  }
  if (base.inProgress) {
    if (!current.topScorers.length) throw new Error(`${current.id}: current top-scorer list is empty`);
    const cutoff = Math.min(...current.topScorers.map((row) => row.goals));
    for (const [old, next] of matchedRows(base.topScorers, current.topScorers)) {
      if (next && !sameIdentity(old, next)) throw new Error(`${current.id}: player identity changed for ${identity(old)}`);
      if (next && next.goals < old.goals) throw new Error(`${current.id}: goals lowered for ${identity(old)}`);
      if (!next && old.goals >= cutoff) throw new Error(`${current.id}: removed player was not below the new cutoff`);
    }
    const oldTop = Math.max(...base.topScorers.map((row) => row.goals));
    const newTop = Math.max(...current.topScorers.map((row) => row.goals));
    if (newTop < oldTop) throw new Error(`${current.id}: top total went down`);
    return 'in-progress';
  }
  if (base.topScorers.length !== current.topScorers.length) throw new Error(`${current.id}: finished-season entries changed`);
  for (const [old, next] of matchedRows(base.topScorers, current.topScorers)) {
    if (!next || !sameIdentity(old, next)
      || old.goals !== next.goals || old.rank !== next.rank || old.club !== next.club) {
      throw new Error(`${current.id}: finished-season scorer changed`);
    }
  }
  return 'finished';
}

/** Select every season whose source must be audited in this run. */
export function seasonsForSourceChecks(tagSeasons, currentSeasons) {
  const currentInProgress = [...currentSeasons.values()].filter((season) => season.inProgress === true);
  const tagInProgress = [...tagSeasons.values()].filter((season) => season.inProgress === true);
  if (!currentInProgress.length && tagInProgress.some((season) => !currentSeasons.has(season.id))) {
    throw new Error('no current in-progress seasons, but a tag in-progress season did not finish');
  }
  const selected = [...currentSeasons.values()].filter((season) => season.inProgress === true
    || (!tagSeasons.has(season.id) && season.inProgress !== true)
    || (tagSeasons.get(season.id)?.inProgress === true && season.inProgress !== true));
  const tagAlsoHadNone = !currentInProgress.length && !tagInProgress.length;
  if (!selected.length && !tagAlsoHadNone) throw new Error('top-scorer source/internal checks covered zero seasons');
  return { seasons: selected, offSeason: !currentInProgress.length, tagAlsoHadNone };
}

export function compareTagSeasons(tagSeasons, currentSeasons, allowChange = () => false) {
  const counts = { tag: tagSeasons.size, checked: 0, inProgress: 0, finished: 0, new: 0 };
  for (const [id, base] of tagSeasons) {
    const current = currentSeasons.get(id);
    const kind = allowChange(base, current) ? (current.inProgress ? 'in-progress' : 'finished') : checkAgainstBase(base, current);
    counts.checked += 1;
    counts[kind === 'in-progress' ? 'inProgress' : 'finished'] += 1;
  }
  for (const id of currentSeasons.keys()) if (!tagSeasons.has(id)) counts.new += 1;
  if (!counts.tag || !counts.checked) throw new Error('top-scorer tag check covered zero seasons');
  return counts;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
}

function newestTag() {
  const tag = git(['tag', '--list', 'v*', '--sort=-version:refname']).trim().split('\n').find(Boolean);
  if (!tag) throw new Error('no v* tag can be read');
  git(['rev-parse', '--verify', `${tag}^{commit}`]);
  return tag;
}

export function readTagSeasons(tag, runGit = git) {
  const paths = runGit(['ls-tree', '-r', '--name-only', tag, '--', 'public/data/s'])
    .trim().split('\n').filter((path) => /^public\/data\/s\/[^/]+\.json$/.test(path));
  const seasons = new Map();
  for (const path of paths) {
    const season = JSON.parse(runGit(['show', `${tag}:${path}`]));
    if (seasons.has(season.id)) throw new Error(`duplicate tag season ${season.id}`);
    seasons.set(season.id, season);
  }
  return seasons;
}

function ranked(scores, prefix = 'P') {
  return scores.map((goals, index) => ({ player: `${prefix}${index}`, playerId: `${prefix}${index}`, club: `C${index}`, goals, rank: 1 + scores.filter((value) => value > goals).length }));
}

function rerank(rows) {
  return [...rows].sort((a, b) => b.goals - a.goals).map((row, _index, all) => ({ ...row, rank: 1 + all.filter((item) => item.goals > row.goals).length }));
}

function sourceFor(rows, { close = true } = {}) {
  return `==Top scorers==\n{| class="wikitable"\n!Rank!!Player!!Club!!Goals\n${rows.map((row) => `|-\n|${row.rank}\n|[[${row.player}]]\n|Club\n|${row.goals}`).join('\n')}\n${close ? '|}' : ''}`;
}

function mustFail(run, label, expected) {
  let message = '';
  try { run(); } catch (error) { message = error.message; }
  if (!message) throw new Error(`mutation survived: ${label}`);
  if (!message.includes(expected)) throw new Error(`mutation failed for the wrong reason: ${label}: ${message}`);
}

export function register(test, equal) {
  test('top-scorer pure checks accept normal live-table changes', () => {
    const baseRows = ranked([10, 9, 8, 7, 6, 5, 4, 3, 2, 2]);
    const changes = [
      rerank(baseRows.map((row, i) => i ? row : { ...row, goals: 11 })), // leader scores
      rerank(baseRows.slice(0, 8)), // cutoff rises and tied low players leave
      rerank([...baseRows, { player: 'new', playerId: 'new', club: 'new', goals: 5 }]), // new player enters
      rerank(baseRows.slice(0, 8)), // fewer rows than before
      rerank([...baseRows, { player: 'tie', playerId: 'tie', club: 'tie', goals: 2 }]), // more rows because of ties
    ];
    for (const rows of changes) equal(checkAgainstBase({ id: 'x', inProgress: true, topScorers: baseRows }, { id: 'x', inProgress: true, topScorers: rows }), 'in-progress');
  });

  test('top-scorer source and consistency mutations are rejected', () => {
    const rows = ranked([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    equal(checkSourceCompleteness(sourceFor(rows), rows), 10);
    const season = { id: 'x', table: rows.map((row) => ({ club: row.club })), topScorers: rows };
    equal(checkInternalConsistency(season), 10);
    mustFail(() => checkSourceCompleteness(sourceFor(rows.filter((_, i) => i !== 4)), rows), 'middle source row lost', 'only 9 rows');
    mustFail(() => checkSourceCompleteness(sourceFor(rows), rows.slice(0, -1)), 'last parsed row lost', 'do not exactly match');
    mustFail(() => readSourceTopScorers(sourceFor(rows.slice(0, 5))), 'source cut off with close', 'only 5 rows');
    mustFail(() => readSourceTopScorers(sourceFor(rows, { close: false })), 'source cut off without close', 'not closed');
    mustFail(() => readSourceTopScorers('==Top scorers==\nNo table'), 'whole table missing', 'found 0');
    const secondTable = sourceFor(ranked([22, 21, 20, 19, 18, 17, 16, 15, 14, 13], 'Other')).replace('==Top scorers==\n', '');
    mustFail(() => readSourceTopScorers(`${sourceFor(rows)}\n${secondTable}`), 'two top-scorer tables', 'expected one top-scorer table, found 2');
    mustFail(() => readSourceTopScorers(sourceFor(rows).replace('[[P4]]', 'not a player link')), 'unreadable source row', 'unknown player');
    const inherited = sourceFor(rows).replace('|Club\n|11\n|-\n|3', '|Club\n|-\n|3');
    mustFail(() => readSourceTopScorers(inherited), 'goals inherited without rowspan', 'missing cell without rowspan');
    const duplicateOnly = [rows[0], { ...rows[0] }, ...rows.slice(1)];
    mustFail(() => checkInternalConsistency({ ...season, topScorers: duplicateOnly }), 'duplicated player', 'duplicate player');
    mustFail(() => checkInternalConsistency({ ...season, topScorers: rows.map((row, i) => i === 5 ? { ...row, rank: 99 } : row) }), 'wrong rank', 'wrong rank');
  });

  test('top-scorer source reader builds a strict rowspan grid and reads the Goals header', () => {
    const tail = Array.from({ length: 8 }, (_, index) => `|-\n|${index + 3}\n|[[P${index + 3}]]\n|Club\n|${19 - index}\n|${30 + index}`).join('\n');
    const source = `==Top scorers==\n{| class="wikitable"\n ! Rank !! Player !! Club !! Goals !! Age\n |-\n | rowspan=2 | 1\n | [[Leader]]\n | Club\n | rowspan=2 | 21 (9/12)\n | 30\n |-\n | {{sortname|Andy|Cole|Andy Cole}}\n | Club\n | 31\n ${tail}\n |} <!-- trailing comment -->`;
    const parsed = readSourceTopScorers(`<!-- hidden table markers {| |} -->\n${source}`);
    equal(parsed.length, 10);
    equal(JSON.stringify(parsed.slice(0, 2)), JSON.stringify([
      { target: 'Leader', rank: 1, goals: 21 },
      { target: 'Andy Cole', rank: 1, goals: 21 },
    ]));
    mustFail(() => readSourceTopScorers(source.replace('21 (9/12)', '21 (9/11)')), 'split total mismatch', 'do not add up');
    mustFail(() => readSourceTopScorers(source.replace('| {{sortname|Andy|Cole|Andy Cole}}', '| 1\n | {{sortname|Andy|Cole|Andy Cole}}')), 'new rank before rowspan ends', 'conflicts with an active rowspan');
    mustFail(() => readSourceTopScorers(source.replace('|12\n|37\n |}', '| rowspan=2 |12\n|37\n |}')), 'goals rowspan left at table end', 'rowspan was used up');
    mustFail(() => readSourceTopScorers(source.replace('!! Club !! Goals !!', '!! Goals !! Goals !!')), 'two Goals headers', 'headers are ambiguous');
  });

  test('both top-scorer readers require exact headers and skip Pichichi subsections', () => {
    const rows = ranked([20, 19, 18, 17, 16, 15, 14, 13, 12, 11]);
    const official = sourceFor(rows).replace('==Top scorers==\n', '').replaceAll('|Club\n', '|[[Club F.C.|Club]]\n');
    const summary = '{| class="wikitable"\n!Club!!Players used!!Goals scored\n|-\n|[[Club F.C.|Club]]!!25!!50\n|}';
    const pichichi = sourceFor(ranked([30, 29, 28, 27, 26, 25, 24, 23, 22, 21], 'Pichichi'))
      .replace('==Top scorers==\n', '').replaceAll('|Club\n', '|[[Club F.C.|Club]]\n');
    const article = `==Top scorers==\n${summary}\n${official}\n===Pichichi Trophy===\n${pichichi}`;
    const metadata = new Map([['Club F.C.', { title: 'Club F.C.', wikibaseItem: 'Q1' }]]);
    const season = { id: 'fixture-2020', table: [{ club: 'Q1', sourceTitle: 'Club F.C.', sourceName: 'Club' }] };
    const parsed = seasonTopScorers(article, metadata, season);
    equal(parsed.length, 10);
    equal(parsed[0].player, 'P0');
    equal(readSourceTopScorers(article)[0].target, 'P0');
  });

  test('independent reader agrees with the official es-2010 cached table', async () => {
    const lock = JSON.parse(await readFile(join(ROOT, 'tools/sources.lock.json'), 'utf8'));
    const record = lock.seasons['es-2010'];
    const article = JSON.parse(await readFile(join(ROOT, '.cache/sources/enwiki', `${safeName(record.articleTitle)}.json`), 'utf8'));
    const season = JSON.parse(await readFile(join(ROOT, 'public/data/s/es-2010.json'), 'utf8'));
    equal(checkSourceCompleteness(article.content, season.topScorers), 10);
  });

  test('top-scorer source reader ignores captions, multiline refs, and outer footnotes', () => {
    const rows = ranked([12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    const source = sourceFor(rows)
      .replace('{| class="wikitable"', '{| class="wikitable"\n|+ Leading scorers')
      .replace('!Rank!!Player!!Club!!Goals', '!Rank!!Player<ref>{{cite web\n|title=header source}}</ref>!!Club!!Goals')
      .replace('[[P0]]', '[[P0]]<ref>{{cite web\n|title=row source}}</ref>{{efn-ua|note [[Not a player]]}}');
    const parsed = readSourceTopScorers(source);
    equal(parsed.length, 10);
    equal(JSON.stringify(parsed[0]), JSON.stringify({ target: 'P0', rank: 1, goals: 12 }));
    const prefixedFootnote = sourceFor(rows).replace('[[P0]]', '{{notetag|[[Not a player]]}}[[P0]]');
    equal(readSourceTopScorers(prefixedFootnote)[0].target, 'P0');
    const midCaption = sourceFor(rows).replace('!Rank!!Player!!Club!!Goals', '!Rank!!Player!!Club!!Goals\n|+ Repeated caption');
    equal(readSourceTopScorers(midCaption).length, 10);
    const adjacentRefs = sourceFor(rows).replace('[[P0]]', '<ref name="short" />[[P0]]<ref>multi-line\nsource</ref>');
    equal(readSourceTopScorers(adjacentRefs)[0].target, 'P0');
  });

  test('top-scorer tag mutations are rejected', () => {
    const oldRows = ranked([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    const base = { id: 'x', inProgress: true, topScorers: oldRows };
    mustFail(() => checkAgainstBase(base, { id: 'x', inProgress: true, topScorers: oldRows.map((row, i) => i === 4 ? { ...row, goals: row.goals - 1 } : row) }), 'goals lowered', 'goals lowered');
    mustFail(() => checkAgainstBase(base, { id: 'x', inProgress: true, topScorers: oldRows.filter((_, index) => index !== 8) }), 'player at or above cutoff removed from source and parsed data', 'not below the new cutoff');
    const finished = { id: 'y', topScorers: oldRows };
    mustFail(() => checkAgainstBase(finished, { id: 'y', topScorers: oldRows.slice(0, -1) }), 'finished entry lost', 'entries changed');
    mustFail(() => checkAgainstBase(finished, { id: 'y', topScorers: oldRows.map((row, i) => i ? row : { ...row, goals: 11 }) }), 'finished total changed', 'scorer changed');
  });

  test('top-scorer tag matching is one-to-one and ID-first', () => {
    const row = { player: 'Old title', playerId: 'Q1', club: 'C1', goals: 10, rank: 1 };
    const finished = (topScorers) => ({ id: 'x', topScorers });
    equal(checkAgainstBase(finished([row]), finished([{ ...row, player: 'Renamed title' }])), 'finished');
    equal(checkAgainstBase(finished([{ ...row, playerId: undefined }]), finished([row])), 'finished');
    mustFail(() => checkAgainstBase(finished([row]), finished([{ ...row, playerId: undefined }])), 'player id lost', 'scorer changed');
    mustFail(() => checkAgainstBase(finished([row]), finished([{ ...row, playerId: 'Q2' }])), 'different player with same goals', 'identity changed');
    const duplicate = { ...row, player: 'Duplicate title', playerId: undefined };
    equal(checkAgainstBase(finished([duplicate, duplicate]), finished([duplicate, duplicate])), 'finished');
    mustFail(() => checkAgainstBase(finished([duplicate, duplicate]), finished([duplicate, { ...duplicate, club: 'C2' }])), 'duplicate rows are matched one-to-one', 'scorer changed');
    equal(checkAgainstBase(finished([duplicate, row]), finished([{ ...row, player: 'Renamed title' }, duplicate])), 'finished');
    const low = { player: 'Same title', playerId: 'Q-low', club: 'C-low', goals: 1, rank: 10 };
    const changedId = { ...low, playerId: 'Q-other' };
    mustFail(() => checkAgainstBase({ id: 'x', inProgress: true, topScorers: [row, low] }, { id: 'x', inProgress: true, topScorers: [row, { player: 'New cutoff', playerId: 'Q-new', club: 'C-new', goals: 5, rank: 2 }, changedId] }), 'same title changed id below cutoff', 'identity changed');
  });

  test('source-check season selection covers live, newly finished, and off-season cases', () => {
    const live = { id: 'live', inProgress: true };
    const old = { id: 'old' };
    const added = { id: 'added' };
    let selection = seasonsForSourceChecks(new Map([['live', live], ['old', old]]), new Map([['live', live], ['old', old], ['added', added]]));
    equal(JSON.stringify(selection.seasons.map((season) => season.id)), JSON.stringify(['live', 'added']));
    selection = seasonsForSourceChecks(new Map([['live', live], ['old', old]]), new Map([['live', { id: 'live' }], ['old', old]]));
    equal(JSON.stringify(selection.seasons.map((season) => season.id)), JSON.stringify(['live']));
    equal(selection.offSeason, true);
    selection = seasonsForSourceChecks(new Map([['old', old]]), new Map([['old', old]]));
    equal(selection.seasons.length, 0); equal(selection.tagAlsoHadNone, true);
    mustFail(() => seasonsForSourceChecks(new Map([['live', live]]), new Map()), 'tag live season vanished off-season', 'did not finish');
  });

  test('tag season comparison covers tag seasons, current-only seasons, and missing current data', () => {
    const row = { player: 'P1', playerId: 'Q1', club: 'C1', goals: 10, rank: 1 };
    const old = { id: 'old', topScorers: [row] };
    const live = { id: 'live', inProgress: true, topScorers: [row] };
    const counts = compareTagSeasons(new Map([['old', old], ['live', live]]), new Map([
      ['old', old], ['live', live], ['new', { id: 'new', topScorers: [row] }],
    ]));
    equal(JSON.stringify(counts), JSON.stringify({ tag: 2, checked: 2, inProgress: 1, finished: 1, new: 1 }));
    mustFail(() => compareTagSeasons(new Map([['old', old], ['missing', { ...old, id: 'missing' }]]), new Map([['old', old]])), 'tag season missing from current file or index', 'base season missing');
  });

  test('tag season reader lists every file and propagates every git error', () => {
    const files = ['public/data/s/a.json', 'public/data/s/b.json'];
    const calls = [];
    const fakeGit = (args) => {
      calls.push(args);
      if (args[0] === 'ls-tree') return `${files.join('\n')}\n`;
      const id = args[1].endsWith('a.json') ? 'a' : 'b';
      return JSON.stringify({ id, topScorers: [] });
    };
    equal(readTagSeasons('v1', fakeGit).size, 2);
    equal(calls.filter((args) => args[0] === 'show').length, 2);
    mustFail(() => readTagSeasons('v1', () => { throw new Error('git failed'); }), 'ls-tree git error', 'git failed');
    mustFail(() => readTagSeasons('v1', (args) => {
      if (args[0] === 'ls-tree') return `${files[0]}\n`;
      throw new Error('git failed');
    }), 'git show error', 'git failed');
  });

  test('live top-scorer sources, internals, and newest tag are complete', async () => {
    const index = JSON.parse(await readFile(join(ROOT, 'public/data/index.json'), 'utf8'));
    const lock = JSON.parse(await readFile(join(ROOT, 'tools/sources.lock.json'), 'utf8'));
    const current = new Map();
    for (const summary of index.seasons) current.set(summary.id, JSON.parse(await readFile(join(ROOT, 'public/data/s', `${summary.id}.json`), 'utf8')));
    const tag = newestTag();
    const tagSeasons = readTagSeasons(tag);
    const selection = seasonsForSourceChecks(tagSeasons, current);
    let sourceCount = 0; let internalCount = 0;
    for (const season of selection.seasons) {
      const record = lock.seasons[season.id];
      const article = JSON.parse(await readFile(join(ROOT, '.cache/sources/enwiki', `${safeName(record.articleTitle)}.json`), 'utf8'));
      checkSourceCompleteness(article.content, season.topScorers); sourceCount += 1;
      checkInternalConsistency(season); internalCount += 1;
    }
    if ((!sourceCount || !internalCount) && !selection.tagAlsoHadNone) throw new Error('top-scorer source/internal checks covered zero seasons');
    const counts = compareTagSeasons(tagSeasons, current, (base, next) => next?.id === 'es-2010'
      && base.topScorers.length === 20 && next.topScorers.length === 10
      && JSON.stringify(base.topScorers.slice(0, 10)) === JSON.stringify(next.topScorers));
    console.log(`Top-scorer checks: selected ${selection.seasons.length}; source ${sourceCount}; internal ${internalCount}; off season ${selection.offSeason}; tag ${counts.tag}; checked ${counts.checked}; in progress ${counts.inProgress}; finished ${counts.finished}; new ${counts.new}`);
  });
}
