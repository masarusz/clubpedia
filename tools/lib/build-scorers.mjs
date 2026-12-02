import { clubSeasonTitle, parseWikitables, plainText, sectionRanges } from './wikitext.mjs';
import { dateInSeason, leagueFootballBoxes, parseGoalSide, parseMatchDate, resolveBoxClub } from './scorers.mjs';
import { normalizeTitle, resolveClub } from './core-data.mjs';

export function minuteValue(value) {
  const match = String(value ?? '').match(/^(\d+)(?:\+(\d+))?$/);
  return match ? [Number(match[1]), Number(match[2] ?? 0)] : [Number.MAX_SAFE_INTEGER, 0];
}

export function compareGoalMinutes(a, b) {
  const left = minuteValue(a.minute); const right = minuteValue(b.minute);
  return left[0] - right[0] || left[1] - right[1];
}

function displayKey(value) {
  return String(value ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/gu, '').replace(/[^a-z0-9]/gu, '');
}

function compatibleScorer(a, b) {
  if (a.isPenalty !== b.isPenalty || a.ownGoal !== b.ownGoal) return false;
  if (a.player && b.player) return a.player === b.player;
  return Boolean(displayKey(a.display)) && displayKey(a.display) === displayKey(b.display);
}

/**
 * Merge up to two independent readings (home club's article, away club's
 * article) of the same side's scorers. They agree structurally when they
 * name the same minutes with the same penalty/own-goal flags; one article
 * leaving a scorer unlinked while the other links it is not a disagreement
 * (the linked identity wins). A real conflict is either a different set of
 * minutes, or two different resolved player identities for the same minute.
 */
export function mergeReadings(list, scoringClub, opposingClub) {
  if (!list.length) return { ok: false };
  const groups = [...list[0].events].sort(compareGoalMinutes).map((event) => [{ source: list[0].source, event }]);
  for (const reading of list.slice(1)) {
    if (reading.events.length !== groups.length) return { ok: false };
    const remaining = [...reading.events].sort(compareGoalMinutes);
    for (const group of groups) {
      const index = remaining.findIndex((event) => compatibleScorer(group[0].event, event));
      if (index < 0) return { ok: false };
      group.push({ source: reading.source, event: remaining.splice(index, 1)[0] });
    }
  }
  const events = groups.map((group) => {
    const exemplar = group.find(({ event }) => event.player)?.event ?? group[0].event;
    const ownClub = exemplar.ownGoal ? opposingClub : scoringClub;
    const preferred = group.find(({ source }) => source === ownClub)?.event ?? group[0].event;
    return { ...preferred, player: exemplar.player ?? null, display: preferred.display ?? exemplar.display ?? null };
  }).sort(compareGoalMinutes);
  return { ok: true, events };
}

function parseScorePair(value) {
  const found = String(value ?? '').match(/(\d{1,2})\s*[–—−-]\s*(\d{1,2})/);
  return found ? [Number(found[1]), Number(found[2])] : null;
}

function targetScore(match) {
  // Awarded matches: reconcile scorers against the score actually played on
  // the pitch, not the ruling. "as in the grid" / "abandoned" pitchScore
  // values fall back to the results-grid score (still the pitch score).
  if (match.status === 'awarded') return parseScorePair(match.pitchScore) ?? parseScorePair(match.gridValue);
  if (match.status === 'double-defeat' || match.unreconciled) return parseScorePair(match.gridValue) ?? [match.homeGoals, match.awayGoals];
  return [match.homeGoals, match.awayGoals];
}

const VILLA_DATE_TABLES = Object.freeze({
  'en-2008': '2008–09 Aston Villa F.C. season',
  'en-2010': '2010–11 Aston Villa F.C. season',
});

const VILLA_EMPTY_SCORER_MATCHES = new Set([
  'en-2008-Q18711-Q1130849',
  'en-2008-Q18711-Q18656',
  'en-2008-Q18711-Q18708',
  'en-2008-Q18711-Q18750',
  'en-2010-Q18711-Q19444',
]);

/** Strict, two-page-only date fallback for Aston Villa's league wikitables. */
export function villaTableDates(articleText, { season, metadata }) {
  if (!VILLA_DATE_TABLES[season.id]) return { ok: false, reason: 'season is not allowlisted', seasonId: season.id, dates: new Map(), zeroDraws: new Set() };
  const sections = sectionRanges(articleText).filter((section) => plainText(section.title).trim() === 'Premier League');
  const tables = sections.flatMap((section) => parseWikitables(section.content)).filter((table) => {
    const headers = (table[0] ?? []).map((cell) => plainText(cell).trim().toLowerCase());
    return headers.includes('date') && headers.some((header) => /^opponents?$/.test(header)) && headers.includes('result');
  });
  if (tables.length !== 1) return { ok: false, reason: `expected one Premier League match table, found ${tables.length}`, seasonId: season.id, dates: new Map(), zeroDraws: new Set() };
  const table = tables[0];
  const headers = table[0].map((cell) => plainText(cell).trim().toLowerCase());
  const dateIndex = headers.indexOf('date');
  const opponentIndex = headers.findIndex((header) => /^opponents?$/.test(header));
  const venueIndex = headers.findIndex((header) => /^(?:h\/a|venue)$/.test(header));
  const resultIndex = headers.indexOf('result');
  const villa = 'Q18711';
  const dates = new Map();
  const zeroDraws = new Set();
  try {
    if ([dateIndex, opponentIndex, venueIndex, resultIndex].some((index) => index < 0)) throw new Error('match table is missing a required column');
    for (const row of table.slice(1).filter((cells) => cells.some((cell) => plainText(cell).trim()))) {
      if (Math.max(dateIndex, opponentIndex, venueIndex, resultIndex) >= row.length) throw new Error('match row has missing cells');
      const opponent = resolveBoxClub(row[opponentIndex], { metadata, season, resolveClub, normalizeTitle });
      if (!opponent || opponent === villa) throw new Error(`unresolved opponent ${JSON.stringify(plainText(row[opponentIndex]).trim())}`);
      const venue = plainText(row[venueIndex]).trim().toUpperCase();
      if (venue !== 'H' && venue !== 'A') throw new Error(`invalid venue ${JSON.stringify(venue)}`);
      const home = venue === 'H' ? villa : opponent;
      const away = venue === 'H' ? opponent : villa;
      const match = season.matches.find((item) => item.key === `${season.id}-${home}-${away}`);
      if (!match) throw new Error(`fixture ${home}-${away} does not exist`);
      const resultText = plainText(row[resultIndex]).trim();
      if (/^P\s*[–—−-]\s*P$/i.test(resultText)) continue;
      const score = resultText.match(/(\d{1,2})\s*[–—−-]\s*(\d{1,2})/);
      if (!score) throw new Error(`fixture ${match.key} has no score`);
      const villaGoals = Number(score[1]); const opponentGoals = Number(score[2]);
      const expectedVilla = venue === 'H' ? match.homeGoals : match.awayGoals;
      const expectedOpponent = venue === 'H' ? match.awayGoals : match.homeGoals;
      if (villaGoals !== expectedVilla || opponentGoals !== expectedOpponent) throw new Error(`fixture ${match.key} score does not match official score`);
      if (villaGoals === 0 && opponentGoals === 0) zeroDraws.add(match.key);
      const date = parseMatchDate(row[dateIndex], season.year);
      if (!date || !dateInSeason(date, season.year)) throw new Error(`fixture ${match.key} has invalid date`);
      if (dates.has(match.key)) throw new Error(`fixture ${match.key} appears more than once`);
      dates.set(match.key, date);
    }
    const villaFixtures = season.matches.filter((match) => match.home === villa || match.away === villa);
    if (villaFixtures.length !== 38 || dates.size !== 38 || villaFixtures.some((match) => !dates.has(match.key))) {
      throw new Error(`expected every one of 38 fixtures exactly once; found ${dates.size}`);
    }
    return { ok: true, reason: null, seasonId: season.id, dates, zeroDraws };
  } catch (error) {
    return { ok: false, reason: error.message, seasonId: season.id, dates: new Map(), zeroDraws: new Set() };
  }
}

/** Apply the owner-approved Villa-only empty scorer lists after reviewed score
 * corrections. `openLigaMatchKeys` is the complete set of ODbL scorer-list
 * keys produced by the build, so an unexpected England entry is refused. */
export function applyVillaEmptyScorers({ season, villaTable, blockedFootballBoxes = new Set(), openLigaMatchKeys = new Set() }) {
  const skipped = [];
  const added = [];
  for (const key of [...VILLA_EMPTY_SCORER_MATCHES].filter((item) => item.startsWith(`${season.id}-`)
    || season.matches.some((match) => match.key === item))) {
    const match = season.matches.find((item) => item.key === key);
    let reason = null;
    if (!VILLA_DATE_TABLES[season.id]) reason = 'season is not allowlisted';
    else if (villaTable?.seasonId !== season.id) reason = 'Villa page season does not match';
    else if (!villaTable?.ok) reason = `Villa table failed: ${villaTable?.reason ?? 'missing'}`;
    else if (!match) reason = 'fixture is missing';
    else if (match.home !== 'Q18711') reason = 'Villa are not home';
    else if (!villaTable.zeroDraws?.has(key)) reason = 'Villa row is not exactly 0-0';
    else if (typeof match.homeGoals !== 'number' || typeof match.awayGoals !== 'number'
      || match.homeGoals !== 0 || match.awayGoals !== 0) reason = 'official score is not numeric 0-0';
    else if (match.status !== 'played') reason = 'status is not played';
    else if (['winner', 'pitchScore', 'decidedBy', 'unreconciled', 'correctedFrom'].some((field) => match[field] != null)) reason = 'match has a ruling, correction, or unreconciled marker';
    else if (match.scorers != null) reason = 'scorers already exist';
    else if (blockedFootballBoxes.has(key)) reason = 'football-box reading was unattributed or conflicting';
    else if (openLigaMatchKeys.has(key)) reason = 'OpenLigaDB scorer list exists';
    if (reason) skipped.push({ key, reason });
    else { match.scorers = { home: [], away: [] }; added.push(key); }
  }
  return { added, skipped };
}

/** Resolve a scorer event's link target to a Wikidata id up front, so two
 * readings of the same goal (one saying "Mohamed Salah", the other "Mo
 * Salah") compare as the same player rather than a false conflict. */
function resolveEvent(event, metadata) {
  const meta = event.player ? metadata.get(normalizeTitle(event.player)) : null;
  return { minute: event.minute, isPenalty: event.isPenalty, ownGoal: event.ownGoal, display: event.display, player: meta?.wikibaseItem ?? null };
}

function eventToScorer(event, unresolvedCounter) {
  if (!event.player) unresolvedCounter.count += 1;
  return { player: event.player, display: event.display, minute: event.minute, ...(event.isPenalty ? { penalty: true } : {}), ...(event.ownGoal ? { ownGoal: true } : {}) };
}

/**
 * Read every club-season article for this season, find its league-section
 * football boxes, and reconcile goals1/goals2 against the built (corrected)
 * score. Attaches `scorers: {home, away}` to matching entries in
 * `season.matches` (mutates in place) wherever exactly one reconciled
 * reading exists (or both club articles reconcile and agree); records a
 * conflict when both reconcile but disagree.
 */
export async function attachScorers({ season, lock, metadata, readCached, cacheRoot, unresolvedScorers, overrides = [] }) {
  const matchByKey = new Map(season.matches.map((match) => [match.key, match]));
  // side -> array of { source, events } readings, gathered from up to two
  // club articles (the home club's and the away club's own season page).
  const readings = new Map();
  const dateReadings = new Map();
  const blockedFootballBoxes = new Set();
  let villaDateFallback = null;
  let ambiguousBoxes = 0;
  let droppedDates = 0;
  const unresolvedCounter = { count: 0 };

  for (const row of season.table) {
    const title = clubSeasonTitle(season.year, row.sourceTarget ?? row.sourceTitle);
    const lockEntry = lock.enwiki[title];
    if (!lockEntry || lockEntry.missing) continue;
    const article = await readCached(cacheRoot, 'enwiki', title);
    if (row.club === 'Q18711' && title === VILLA_DATE_TABLES[season.id]) {
      villaDateFallback = villaTableDates(article.content, { season, metadata });
    }
    const boxes = leagueFootballBoxes(article.content, season.league);
    for (const box of boxes) {
      const home = resolveBoxClub(box.params.team1 ?? '', { metadata, season, resolveClub, normalizeTitle });
      const away = resolveBoxClub(box.params.team2 ?? '', { metadata, season, resolveClub, normalizeTitle });
      if (!home || !away || home === away) { ambiguousBoxes += 1; continue; }
      const match = matchByKey.get(`${season.id}-${home}-${away}`);
      if (!match) { ambiguousBoxes += 1; continue; }
      const rawDate = box.params.date?.trim();
      if (rawDate) {
        const date = parseMatchDate(rawDate, season.year);
        if (date && dateInSeason(date, season.year)) {
          const list = dateReadings.get(match.key) ?? [];
          list.push({ source: row.club, date });
          dateReadings.set(match.key, list);
        } else droppedDates += 1;
      }
      const target = targetScore(match);
      if (!target) { ambiguousBoxes += 1; continue; }
      const [targetHome, targetAway] = target;
      const parsedHome = parseGoalSide(box.params.goals1 ?? '');
      const parsedAway = parseGoalSide(box.params.goals2 ?? '');
      const homeEvents = parsedHome.some((event) => event.unattributed) ? null : parsedHome.map((event) => resolveEvent(event, metadata));
      const awayEvents = parsedAway.some((event) => event.unattributed) ? null : parsedAway.map((event) => resolveEvent(event, metadata));
      if (!homeEvents || !awayEvents || homeEvents.length || awayEvents.length || targetHome !== 0 || targetAway !== 0) {
        blockedFootballBoxes.add(match.key);
      }
      const entry = readings.get(match.key) ?? { home: [], away: [] };
      if (homeEvents && homeEvents.length === targetHome) entry.home.push({ source: row.club, events: homeEvents });
      if (awayEvents && awayEvents.length === targetAway) entry.away.push({ source: row.club, events: awayEvents });
      readings.set(match.key, entry);
    }
  }

  const coverage = { matches: season.matches.length, wikipedia: 0, confirmedByBoth: 0, ambiguousBoxes, conflicts: 0, dateWikipedia: 0, dateDisagreements: 0, droppedDates, villaDateFallback: villaDateFallback ? (villaDateFallback.ok ? 'used' : `failed: ${villaDateFallback.reason}`) : null };
  for (const [key, list] of dateReadings) {
    const match = matchByKey.get(key);
    if (!match) continue;
    const homeDate = list.find((item) => item.source === match.home)?.date;
    const awayDate = list.find((item) => item.source === match.away)?.date;
    if (homeDate && awayDate && homeDate !== awayDate) coverage.dateDisagreements += 1;
    match.date = homeDate ?? awayDate ?? list[0].date;
    coverage.dateWikipedia += 1;
  }
  if (villaDateFallback?.ok) for (const [key, date] of villaDateFallback.dates) {
    const match = matchByKey.get(key);
    if (match && !match.date) { match.date = date; coverage.dateWikipedia += 1; }
  }
  const conflictMatches = new Set();
  for (const [key, entry] of readings) {
    const match = matchByKey.get(key);
    if (!match) continue;
    const sides = {};
    let bothSidesConfirmed = true;
    for (const side of ['home', 'away']) {
      const list = entry[side];
      if (!list.length) { bothSidesConfirmed = false; continue; }
      if (list.length === 1) {
        sides[side] = list[0].events;
        bothSidesConfirmed = false;
      } else {
        const scoringClub = side === 'home' ? match.home : match.away;
        const opposingClub = side === 'home' ? match.away : match.home;
        const merged = mergeReadings(list, scoringClub, opposingClub);
        if (merged.ok) sides[side] = merged.events;
        else {
          bothSidesConfirmed = false;
          const override = overrides.find((item) => item.season === season.id && item.match === key && item.side === side);
          if (override) {
            sides[side] = override.scorers.map((scorer) => ({ minute: scorer.minute ?? null, isPenalty: Boolean(scorer.penalty), ownGoal: Boolean(scorer.ownGoal), player: scorer.player ?? null, display: scorer.display ?? null }));
          } else {
            coverage.conflicts += 1;
            conflictMatches.add(key);
            blockedFootballBoxes.add(key);
            unresolvedScorers.conflicts.push({ season: season.id, match: key, side, readings: list.map((item) => ({ club: item.source, events: item.events })) });
          }
        }
      }
    }
    // Only attach scorers once BOTH sides have a resolved reading (single
    // source, agreeing sources, or a curated override) -- never a match with
    // one side confirmed and the other a live conflict, which would both
    // read as "no scorers" for that side and wrongly block the Bundesliga
    // OpenLigaDB fallback for a match Wikipedia did not fully reconcile.
    if (sides.home && sides.away) {
      match.scorers = {
        home: sides.home.map((event) => eventToScorer(event, unresolvedCounter)).sort(compareGoalMinutes),
        away: sides.away.map((event) => eventToScorer(event, unresolvedCounter)).sort(compareGoalMinutes),
      };
      coverage.wikipedia += 1;
      if (bothSidesConfirmed) coverage.confirmedByBoth += 1;
    }
  }
  coverage.conflictMatches = conflictMatches.size;
  coverage.noMatchingBox = season.matches.filter((match) => !match.scorers && !readings.has(match.key)).length;
  coverage.partialOrCountMismatch = season.matches.filter((match) => !match.scorers && readings.has(match.key) && !conflictMatches.has(match.key)).length;
  coverage.villaTable = villaDateFallback;
  coverage.blockedFootballBoxes = blockedFootballBoxes;
  unresolvedScorers.unlinked += unresolvedCounter.count;
  return coverage;
}
