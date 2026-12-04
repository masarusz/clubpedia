import { isDeepStrictEqual } from 'node:util';

const FIELDS = ['match', 'reviewedBy', 'scorers', 'season', 'source', 'sourceScorers'];
const SCORER_FIELDS = new Set(['display', 'minute', 'ownGoal', 'penalty', 'player']);

function validScorers(value, allowNameless = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'away,home') return false;
  return ['home', 'away'].every((side) => Array.isArray(value[side]) && value[side].every((event) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) return false;
    const keys = Object.keys(event);
    if (keys.some((key) => !SCORER_FIELDS.has(key))
      || (!(typeof event.display === 'string' && event.display.trim()) && !(allowNameless && event.display === null))
      || typeof event.minute !== 'string' || !/^\d+(?:\+\d+)?$/.test(event.minute)
      || ('player' in event && event.player !== null && (typeof event.player !== 'string' || !/^Q\d+$/.test(event.player)))
      || ('penalty' in event && event.penalty !== true)
      || ('ownGoal' in event && event.ownGoal !== true)) return false;
    return true;
  }));
}

/** Apply reviewed scorer decisions after Wikipedia lists are final and before
 * any scorer-derived aggregate is built. OpenLigaDB events are never merged. */
export function applyMatchScorerCorrections(seasons, corrections) {
  if (!Array.isArray(corrections)) throw new Error('Match-scorer corrections must be an array');
  const seasonById = new Map(seasons.map((season) => [season.id, season]));
  const seen = new Set();
  for (const correction of corrections) {
    const keys = correction && typeof correction === 'object' && !Array.isArray(correction)
      ? Object.keys(correction).sort() : [];
    if (keys.length !== FIELDS.length || keys.some((key, index) => key !== FIELDS[index])
      || typeof correction.season !== 'string' || typeof correction.match !== 'string'
      || typeof correction.source !== 'string' || !correction.source.trim()
      || typeof correction.reviewedBy !== 'string' || !correction.reviewedBy.trim()
      || !validScorers(correction.scorers)
      || (correction.sourceScorers !== null && !validScorers(correction.sourceScorers, true))) {
      throw new Error('Invalid match-scorer correction shape');
    }
    if (seen.has(correction.match)) throw new Error(`Duplicate match-scorer correction: ${correction.match}`);
    seen.add(correction.match);
    const season = seasonById.get(correction.season);
    if (!season) throw new Error(`Unknown match-scorer correction season: ${correction.season}`);
    const match = season.matches.find((item) => item.key === correction.match);
    if (!match) throw new Error(`Unknown match-scorer correction match: ${correction.match}`);
    if (match.openLigaScorers || match.scorersSource === 'OpenLigaDB') {
      throw new Error(`Match-scorer correction ${correction.match} uses separate OpenLigaDB output; refusing to move ODbL data`);
    }
    if (isDeepStrictEqual(match.scorers ?? null, correction.scorers)) continue;
    if (isDeepStrictEqual(match.scorers ?? null, correction.sourceScorers)) {
      match.scorers = structuredClone(correction.scorers);
      continue;
    }
    throw new Error(`${correction.match}: source changed; review again`);
  }
}
