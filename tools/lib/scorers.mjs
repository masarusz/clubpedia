import { extractLinks, findTemplates, plainText, sectionRanges } from './wikitext.mjs';

const LEAGUE_SECTION_NAME = Object.freeze({
  en: /^Premier League$/i,
  es: /^La Liga$/i,
  de: /^Bundesliga$/i,
  it: /^Serie A$/i,
  fr: /^Ligue 1$/i,
});

const CUP_SECTION_NAME = /cup|shield|supercup|supercopa|coppa|coupe|champions league|europa|conference|play-?off|relegation|promotion|trophy|pokal|uefa/i;

const BOX_TEMPLATE = /^football\s*box(?:\s+collapsible)?$/i;

const MONTHS = new Map([
  ['january', 1], ['jan', 1], ['february', 2], ['feb', 2], ['march', 3], ['mar', 3],
  ['april', 4], ['apr', 4], ['may', 5], ['june', 6], ['jun', 6], ['july', 7],
  ['jul', 7], ['august', 8], ['aug', 8], ['september', 9], ['sep', 9], ['sept', 9],
  ['october', 10], ['oct', 10], ['november', 11], ['nov', 11], ['december', 12], ['dec', 12],
]);

function isoDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/** Parse the date values used by cached league football boxes. */
export function parseMatchDate(rawValue, seasonYear = null) {
  const raw = String(rawValue ?? '').trim();
  if (!raw) return null;
  const template = raw.match(/^\{\{\s*(start\s+date|dts|nowrap)\s*\|([\s\S]*?)\}\}$/i);
  if (template) {
    if (/^nowrap$/i.test(template[1])) return parseMatchDate(template[2], seasonYear);
    const numbers = template[2].split('|').map((value) => value.trim())
      .filter((value) => /^\d{1,4}$/.test(value)).map(Number);
    if (numbers.length >= 3) return isoDate(numbers[0], numbers[1], numbers[2]);
  }
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/);
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const text = plainText(raw).replace(/\s+/g, ' ').trim();
  const dmy = text.match(/^(\d{1,2})\s+([A-Za-z]+)(?:\s+(\d{4}))?/);
  if (dmy) {
    const month = MONTHS.get(dmy[2].toLowerCase().replace(/\.$/, ''));
    const year = dmy[3] ? Number(dmy[3]) : (seasonYear == null || !month ? null : seasonYear + (month < 7 ? 1 : 0));
    if (month && year != null) return isoDate(year, month, Number(dmy[1]));
  }
  const mdy = text.match(/^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})/);
  if (!mdy) return null;
  const month = MONTHS.get(mdy[1].toLowerCase().replace(/\.$/, ''));
  return month ? isoDate(Number(mdy[3]), month, Number(mdy[2])) : null;
}

/** A European season runs 1 July through 30 June; 2019-20 extends to 31 August. */
export function dateInSeason(date, seasonYear) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return false;
  const end = seasonYear === 2019 ? '2020-08-31' : `${seasonYear + 1}-06-30`;
  return date >= `${seasonYear}-07-01` && date <= end;
}

/** Sections (any level) whose title textually names this league's top flight. */
function leagueSections(articleText, league) {
  const pattern = LEAGUE_SECTION_NAME[league];
  return sectionRanges(articleText).filter((section) => pattern.test(plainText(section.title).trim()));
}

/**
 * Every {{football box}} / {{football box collapsible}} template in the
 * article that sits inside a section named after this league (never a cup,
 * shield or European section) — the 2023-24 Arsenal Community Shield box
 * (in its own "FA Community Shield" section) never matches "Premier League".
 */
export function leagueFootballBoxes(articleText, league) {
  const sections = leagueSections(articleText, league);
  const templates = findTemplates(articleText).filter((template) => BOX_TEMPLATE.test(template.name));
  const boxes = [];
  for (const template of templates) {
    const containing = sections
      .filter((section) => template.start >= section.bodyStart && template.start < section.end)
      .sort((a, b) => (b.bodyStart - a.bodyStart));
    if (!containing.length) continue;
    // Reject if a more specific (nested, non-league) section name between the
    // league section and the template looks like a cup competition.
    const roundText = plainText(template.params.round ?? '');
    if (CUP_SECTION_NAME.test(roundText)) continue;
    boxes.push(template);
  }
  return boxes;
}

function foldName(value) {
  return plainText(value).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/\b(?:afc|cf|fc|cfc|sc|ac)\b/g, '').replace(/[^a-z0-9]/g, '');
}

/**
 * Resolve a football-box team1/team2 raw wikitext value to a club id already
 * present in this season's table. The article's own club is often left
 * unlinked ("team1 = Arsenal"); fall back to folded-name matching against the
 * season's clubs (never guessing across clubs the season does not contain).
 */
export function resolveBoxClub(rawValue, { metadata, season, resolveClub, sourceClub }) {
  const link = extractLinks(rawValue)[0];
  if (link) {
    try {
      const meta = resolveClub(metadata, link.target, 'scorer box team');
      if (season.table.some((row) => row.club === meta.wikibaseItem)) return meta.wikibaseItem;
      return null;
    } catch { /* fall through to name folding below */ }
  } else if (rawValue.trim() === 'Inter') {
    return season.id === 'it-1992' && sourceClub === 'Q631' && season.table.some((row) => row.club === 'Q631') ? 'Q631' : null;
  }
  const wanted = foldName(rawValue);
  if (!wanted) return null;
  const candidates = season.table.filter((row) => {
    const names = [foldName(row.sourceTitle), foldName(row.sourceName)];
    return names.some((name) => name === wanted);
  });
  return candidates.length === 1 ? candidates[0].club : null;
}

const MINUTE = /^\d{1,3}(?:\+\d{1,2})?$/;
const PEN_FLAG = /^(?:pen\.?|penalty)$/i;
const OG_FLAG = /^(?:o\.?g\.?|og|own\s*goal)$/i;
const CARD_ONLY = /^(?:yel|red|sent\s*off|sentoff|booked|subst|substituted|inj|penmiss)$/i;

/** Goal-family templates within one scorer line: {{goal}}, {{pengoal}}, {{ogoal}}. */
function goalEventsFromTemplates(entryText) {
  const events = [];
  for (const template of findTemplates(entryText)) {
    const name = template.name.toLowerCase();
    if (name === 'goal') {
      let current = null;
      for (const key of Object.keys(template.params).filter((k) => /^\d+$/.test(k)).sort((a, b) => Number(a) - Number(b))) {
        const value = template.params[key].trim();
        if (!value) continue;
        if (MINUTE.test(value)) { current = { minute: value, isPenalty: false, ownGoal: false }; events.push(current); }
        else if (PEN_FLAG.test(value) && current) current.isPenalty = true;
        else if (OG_FLAG.test(value) && current) current.ownGoal = true;
      }
    } else if (name === 'pengoal') {
      const minute = Object.values(template.params).find((value) => MINUTE.test(value.trim()));
      events.push({ minute: minute ? minute.trim() : null, isPenalty: true, ownGoal: false });
    } else if (name === 'ogoal') {
      const minute = Object.values(template.params).find((value) => MINUTE.test(value.trim()));
      events.push({ minute: minute ? minute.trim() : null, isPenalty: false, ownGoal: true });
    }
  }
  return events;
}

/** Plain-text fallback: "Name 12'" with no {{goal}} family template on the line. */
function goalEventsFromPlainText(entryText) {
  if (CARD_ONLY.test(plainText(entryText).trim())) return [];
  if (/\{\{\s*(?:yel|red|sent\s*off|sentoff|booked|penmiss|inj|subst)/i.test(entryText)) return [];
  const found = [...entryText.matchAll(/(\d{1,3}(?:\+\d{1,2})?)\s*[′']/g)];
  if (!found.length) return [];
  const isPenalty = /\(pen\.?\)/i.test(entryText);
  return found.map((match) => ({
    minute: match[1],
    isPenalty,
    ownGoal: /^\s*(?:\(\s*)?o\.?g\.?(?:\s*\))?(?!\p{L})/iu.test(entryText.slice(match.index + match[0].length)),
  }));
}

const PLAYER_LINK = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]/g;
const SEPARATOR = /,|;|<\s*br\s*\/?\s*>|\bbr\s*>/gi;
const BREAK_SEPARATOR = /<\s*br\s*\/?\s*>|\bbr\s*>/gi;
const AUX_TEMPLATE = /^(?:yel|red|sent\s*off|sentoff|booked|subst|substituted|inj|penmiss)$/i;
const NAME_WRAPPER = /^(?:nowrap|nobr|nobreak|small|sortname|sort name|sortkeyname|ill\w*|interlanguage link|sort|lang)$/i;
const LIVE_NAME_WRAPPER = /^(?:nowrap|nobr|nobreak|small)$/i;

function removeOutermostTemplates(text, pattern) {
  let clean = text;
  const templates = findTemplates(clean);
  const candidates = templates.filter((template) => pattern.test(template.name));
  const matches = candidates.filter((template) => !candidates.some((other) => other.start < template.start && other.end >= template.end));
  for (const template of matches.sort((a, b) => b.start - a.start)) clean = clean.slice(0, template.start) + clean.slice(template.end);
  return clean;
}

function cleanGoalText(text) {
  let clean = String(text ?? '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<ref\b[^>]*\/\s*>/gi, '')
    .replace(/<ref\b[^>]*>[\s\S]*?<\/ref\s*>/gi, '')
    .replace(/<sup\b[^>]*>[\s\S]*?<\/sup\s*>/gi, '');
  return removeOutermostTemplates(clean, /^(?:refn|efn(?:-[\w-]+)?|notetag|#tag\s*:\s*ref)$/i);
}

function isMarkerPage(target) {
  return /^(?:Penalty kick|Own goal)(?: \(association football\))?(?:#.*)?$/i.test(target.trim());
}

function isNonPlayerLink(target) {
  return /^(?:File|Image|Flag|Category|Help|Portal|Template):/i.test(target.trim()) || isMarkerPage(target);
}

function linkParts(text) {
  const links = [];
  for (const match of text.matchAll(PLAYER_LINK)) {
    const target = match[1].trim().replace(/_/g, ' ');
    links.push({
      start: match.index,
      end: match.index + match[0].length,
      target,
      display: (match[2] ?? match[1]).trim(),
      marker: isMarkerPage(target),
      nonPlayer: isNonPlayerLink(target),
    });
  }
  return links;
}

function hasExternalOwnGoal(text) {
  if (/\(\s*(?:o\.?g\.?|own\s*goal)\s*\)/i.test(text)) return true;
  return linkParts(text).some((link) => {
    if (!/^Own goal(?: \(association football\))?(?:#.*)?$/i.test(link.target)) return false;
    const before = text.slice(0, link.start).match(/\(\s*$/);
    const after = text.slice(link.end).match(/^\s*\)/);
    return Boolean(before && after) || /^\(\s*[^)]*\s*\)$/.test(link.display);
  });
}

function outsidePlayerLinks(text) {
  const templates = findTemplates(text);
  return linkParts(text).filter((link) => {
    if (link.nonPlayer) return false;
    const containing = templates.filter((template) => link.start >= template.start && link.start < template.end);
    return containing.every((template) => NAME_WRAPPER.test(template.name));
  });
}

function eventsForSpan(text, multiPlayer = false) {
  const templated = goalEventsFromTemplates(text);
  const events = templated.length ? templated : goalEventsFromPlainText(text);
  const externalOwnGoal = hasExternalOwnGoal(text);
  if (externalOwnGoal && events.length > 1 && events.some((event) => !event.ownGoal)) return null;
  if (externalOwnGoal && events.length === 1) events[0].ownGoal = true;
  if (multiPlayer && /\(pen\.?\)/i.test(text) && events.length > 1) return null;
  return events;
}

function entryPlayer(entryText) {
  const outside = outsidePlayerLinks(entryText)[0];
  if (outside) return { target: outside.target, display: outside.display };
  const links = extractLinks(entryText);
  const link = links.find((item) => !isNonPlayerLink(item.target));
  if (link) return { target: link.target, display: link.label };
  if (links.length || /\[\[\s*(?:File|Image|Flag):/i.test(entryText)) return null;
  const text = plainText(entryText)
    .replace(/(\d{1,3}(?:\+\d{1,2})?\s*[′'])\s*o\.?g\.?(?!\p{L})/giu, '$1')
    .replace(/\d{1,3}(?:\+\d{1,2})?\s*[′']/g, '').trim();
  return text ? { target: null, display: text } : null;
}

// These four wrappers use the v1.1.1 display/event path. Their cleaned text is
// only evidence that a second plain name exists; it is never published.
function liveWrapperPlayer(entryText) {
  const link = extractLinks(entryText).find((item) => !/^(?:File|Image|Flag):/i.test(item.target));
  if (link) return { target: link.target, display: link.label };
  const text = plainText(entryText).replace(/\d{1,3}(?:\+\d{1,2})?\s*[′']/g, '').trim();
  return text ? { target: null, display: text } : null;
}

function liveWrapperEvents(entryText) {
  const templated = goalEventsFromTemplates(entryText);
  if (templated.length) return templated;
  if (CARD_ONLY.test(plainText(entryText).trim())) return [];
  if (/\{\{\s*(?:yel|red|sent\s*off|sentoff|penmiss|inj|subst)/i.test(entryText)) return [];
  const found = [...entryText.matchAll(/(\d{1,3}(?:\+\d{1,2})?)\s*[′']/g)];
  const ownGoal = /o\.?g\.?/i.test(entryText);
  const isPenalty = /\(pen\.?\)/i.test(entryText);
  return found.map((match) => ({ minute: match[1], isPenalty, ownGoal }));
}

function outerTemplates(text) {
  const templates = findTemplates(text);
  return templates.filter((template) => !templates.some((other) => other.start < template.start && other.end >= template.end));
}

function plainPlayerParts(text) {
  const wrappers = outerTemplates(text).flatMap((template) => {
    const name = template.name.trim();
    const markerOnlyWrapper = LIVE_NAME_WRAPPER.test(name);
    let display = null;
    if (markerOnlyWrapper) display = template.params['1'];
    else if (/^(?:sortname|sort name|sortkeyname)$/i.test(name)) display = [template.params['1'], template.params['2']].filter(Boolean).join(' ');
    else if (/^(?:ill\w*|interlanguage link)$/i.test(name)) display = template.params['1'];
    else if (/^(?:sort|lang)$/i.test(name)) display = template.params['2'];
    if (!display || extractLinks(template.raw).length) return [];
    display = plainText(display).trim();
    if (markerOnlyWrapper) {
      const withoutMarkers = display.replace(/\d{1,3}(?:\+\d{1,2})?\s*[′']/g, '')
        .replace(/\(\s*(?:p|pen\.?|penalty|o\.?g\.?|og|own\s*goal)\s*\)/giu, '')
        .replace(/(?<![\p{L}.-])(?:pen\.?|penalty|o\.?g\.?|og|own\s*goal)(?![\p{L}-])/giu, '')
        .replace(/^[\s,;:()\[\]–—−-]+|[\s,;:()\[\]–—−-]+$/g, '').trim();
      if (!/\p{L}/u.test(withoutMarkers)) return [];
    }
    return /\p{L}/u.test(display)
      ? [{ start: template.start, end: template.end, target: null, display, liveNameWrapper: markerOnlyWrapper }]
      : [];
  });
  const ranges = [
    ...outerTemplates(text).map(({ start, end }) => [start, end]),
    ...linkParts(text).map(({ start, end }) => [start, end]),
    ...[...text.matchAll(/\d{1,3}(?:\+\d{1,2})?\s*[′']/g)].map((match) => [match.index, match.index + match[0].length]),
    ...[...text.matchAll(/\(\s*(?:p|pen\.?|o\.?g\.?|own\s*goal)\s*\)|(?<![\p{L}.])o\.?g\.?(?!\p{L})/giu)].map((match) => [match.index, match.index + match[0].length]),
    ...[...text.matchAll(/<\s*br\s*\/?\s*>|\bbr\s*>/gi)].map((match) => [match.index, match.index + match[0].length]),
    ...[...text.matchAll(/<\/?[a-z][^>]*>/gi)].map((match) => [match.index, match.index + match[0].length]),
    ...[...text.matchAll(/&(?:[a-z]+|#\d+|#x[\da-f]+);|\bpen\.?\b/gi)].map((match) => [match.index, match.index + match[0].length]),
  ].sort((a, b) => a[0] - b[0]);
  const parts = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) {
      const raw = text.slice(cursor, start);
      const display = raw.replace(/^[\s,;:()\[\]–—−-]+|[\s,;:()\[\]–—−-]+$/g, '').trim();
      if (/\p{L}/u.test(display)) parts.push({ start: cursor, end: start, target: null, display });
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) {
    const raw = text.slice(cursor);
    const display = raw.replace(/^[\s,;:()\[\]–—−-]+|[\s,;:()\[\]–—−-]+$/g, '').trim();
    if (/\p{L}/u.test(display)) parts.push({ start: cursor, end: text.length, target: null, display });
  }
  return [...parts, ...wrappers].sort((a, b) => a.start - b.start);
}

function goalPositions(text) {
  const templates = outerTemplates(text).filter((template) => /^(?:goal|pengoal|ogoal)$/i.test(template.name));
  return [
    ...templates.map((template) => template.start),
    ...[...text.matchAll(/\d{1,3}(?:\+\d{1,2})?\s*[′']/g)].map((match) => match.index),
  ].sort((a, b) => a - b);
}

function markerPositions(text) {
  const positions = [...text.matchAll(/\(\s*(?:pen\.?|o\.?g\.?|own\s*goal)\s*\)|(?<![\p{L}.])o\.?g\.?(?!\p{L})/giu)].map((match) => match.index);
  for (const link of linkParts(text)) if (link.marker) positions.push(link.start);
  return positions.sort((a, b) => a - b);
}

function validPlayerSpan(span, hasNext) {
  const templates = outerTemplates(span);
  const goals = goalPositions(span);
  if (templates.some((template) => /^booked$/i.test(template.name))) return false;
  const hasAux = templates.some((template) => AUX_TEMPLATE.test(template.name));
  if (!goals.length && !hasAux) return false;
  const separators = [...span.matchAll(SEPARATOR)].map((match) => ({ start: match.index, end: match.index + match[0].length, hard: /;|br/i.test(match[0]) }));
  for (const marker of markerPositions(span)) {
    const last = separators.filter((separator) => separator.end <= marker).at(-1)?.end ?? 0;
    if (!goals.some((goal) => goal >= last && goal < marker)) return false;
  }
  const lastHard = separators.filter((separator) => separator.hard).at(-1);
  if (hasNext && lastHard && goals.some((goal) => goal >= lastHard.end)) return false;
  if (hasNext) {
    const goalTemplates = outerTemplates(span).filter((template) => /^(?:goal|pengoal|ogoal)$/i.test(template.name));
    const lastGoal = goalTemplates.at(-1);
    const preceding = lastGoal && separators.filter((separator) => separator.end <= lastGoal.start).at(-1);
    const following = lastGoal && separators.find((separator) => separator.start >= lastGoal.end);
    if (preceding && !following && !span.slice(lastGoal.end).trim()) return false;
  }
  return true;
}

/**
 * Parse one side's goals1/goals2 raw wikitext into scorer events. Supports
 * bullet lists, <br>-separated single-line lists, and (when no goal-family
 * template is present on a line) a plain-text "Name 12'" fallback. Card
 * templates ({{yel}}, {{sent off}}, {{sentoff}}) never produce events.
 */
export function parseGoalSide(rawValue) {
  const cleaned = cleanGoalText(rawValue);
  const links = linkParts(cleaned);
  const value = cleaned.replace(/&(?:[a-z]+|#\d+|#x[\da-f]+);/gi, (entity, offset) => (
    links.some((link) => offset >= link.start && offset < link.end) ? entity : ' '
  ));
  const lines = value.split('\n').map((line) => line.trim()).filter(Boolean);
  const bulletLines = lines.filter((line) => line.startsWith('*'));
  const entries = [];
  if (bulletLines.length) {
    for (const line of bulletLines) entries.push(line.replace(/^\*+\s*/, ''));
  } else if (lines.length) {
    for (const line of lines) {
      const parts = line.split(BREAK_SEPARATOR).map((part) => part.trim()).filter(Boolean);
      entries.push(...parts);
    }
  }
  const scorers = [];
  for (const entry of entries) {
    const oldEvents = goalEventsFromTemplates(entry);
    if (!oldEvents.length) oldEvents.push(...goalEventsFromPlainText(entry));
    if (!oldEvents.length) continue;
    const linkedPlayers = outsidePlayerLinks(entry);
    const linkedTargets = new Set(linkedPlayers.map((link) => link.target));
    const plainPlayers = plainPlayerParts(entry);
    const hasLiveNameWrapper = outerTemplates(entry).some((template) => LIVE_NAME_WRAPPER.test(template.name));
    const legacyMalformedLink = /^\s*\[\[(?:(?!\]\])[\s\S])*\[\[/.test(entry);
    if (legacyMalformedLink) {
      const events = eventsForSpan(entry);
      const player = entryPlayer(entry);
      if (!events) scorers.push({ unattributed: true });
      else for (const event of events) scorers.push({ ...event, player: player?.target ?? null, display: player?.display ?? null });
      continue;
    }
    if (linkedPlayers.length === 1) {
      const goals = goalPositions(entry);
      if (goals.length >= 2 && goals.some((position) => position < linkedPlayers[0].start)
        && goals.some((position) => position > linkedPlayers[0].start)) {
        scorers.push({ unattributed: true }); continue;
      }
    }
    if (linkedPlayers.length && plainPlayers.length) { scorers.push({ unattributed: true }); continue; }
    if (!linkedPlayers.length && plainPlayers.length >= 2) { scorers.push({ unattributed: true }); continue; }
    if (linkedTargets.size <= 1) {
      const playersByPosition = [...linkedPlayers, ...plainPlayers].sort((a, b) => a.start - b.start);
      const plainWithGoal = plainPlayers.some((plain) => {
        const index = playersByPosition.indexOf(plain);
        return goalPositions(entry.slice(plain.end, playersByPosition[index + 1]?.start ?? entry.length)).length > 0;
      });
      if ((linkedPlayers.length === 0 && plainPlayers.length <= 1) || !plainWithGoal) {
        const events = hasLiveNameWrapper ? liveWrapperEvents(entry) : eventsForSpan(entry);
        const wrappedPlayer = plainPlayers.find((plain) => outerTemplates(entry)
          .some((template) => NAME_WRAPPER.test(template.name) && !LIVE_NAME_WRAPPER.test(template.name)
            && template.start === plain.start && template.end === plain.end));
        const fallbackPlain = plainPlayers[0]?.liveNameWrapper ? null : plainPlayers[0];
        const player = hasLiveNameWrapper
          ? liveWrapperPlayer(entry)
          : linkedPlayers[0] ?? wrappedPlayer ?? (linkParts(entry).length ? fallbackPlain : null) ?? entryPlayer(entry);
        if (!events) scorers.push({ unattributed: true });
        else for (const event of events) scorers.push({ ...event, player: player?.target ?? null, display: player?.display ?? null });
        continue;
      }
    }
    const players = [...linkedPlayers, ...plainPlayers].sort((a, b) => a.start - b.start);
    if (plainPlayers.length) { scorers.push({ unattributed: true }); continue; }
    if (players.some((player) => /\(\s*$/.test(entry.slice(0, player.start)) && /^\s*\)/.test(entry.slice(player.end)))) {
      scorers.push({ unattributed: true }); continue;
    }
    const firstGoal = Math.min(
      ...findTemplates(entry).filter((template) => /^(?:goal|pengoal|ogoal)$/i.test(template.name)).map((template) => template.start),
      ...[...entry.matchAll(/\d{1,3}(?:\+\d{1,2})?\s*[′']/g)].map((match) => match.index),
    );
    if (Number.isFinite(firstGoal) && firstGoal < players[0].start) { scorers.push({ unattributed: true }); continue; }
    let unattributed = false;
    for (let index = 0; index < players.length; index += 1) {
      const player = players[index];
      const span = entry.slice(player.start, players[index + 1]?.start ?? entry.length);
      const events = eventsForSpan(span, true);
      if (!events || !validPlayerSpan(span, index + 1 < players.length)) { unattributed = true; break; }
      for (const event of events) scorers.push({ ...event, player: player.target, display: player.display });
    }
    if (unattributed) return [{ unattributed: true }];
  }
  return scorers;
}

function scorerKey(scorer) {
  return `${scorer.player ?? scorer.display ?? ''}|${scorer.minute ?? ''}|${scorer.isPenalty ? 1 : 0}|${scorer.ownGoal ? 1 : 0}`;
}

export function sameScorers(a, b) {
  if (a.length !== b.length) return false;
  const left = [...a].map(scorerKey).sort();
  const right = [...b].map(scorerKey).sort();
  return left.every((value, index) => value === right[index]);
}
