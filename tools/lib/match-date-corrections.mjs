import { dateInSeason } from './scorers.mjs';

const FIELDS = ['date', 'match', 'reviewedBy', 'season', 'source', 'sourceDate'];

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

/** Apply reviewed CC BY-SA match-date decisions after every date source has
 * been loaded. OpenLigaDB-only dates remain in the separate ODbL output. */
export function applyMatchDateCorrections(seasons, corrections) {
  if (!Array.isArray(corrections)) throw new Error('Match-date corrections must be an array');
  const seasonById = new Map(seasons.map((season) => [season.id, season]));
  const seen = new Set();
  for (const correction of corrections) {
    const keys = correction && typeof correction === 'object' && !Array.isArray(correction)
      ? Object.keys(correction).sort() : [];
    if (keys.length !== FIELDS.length || keys.some((key, index) => key !== FIELDS[index])
      || !FIELDS.every((key) => typeof correction[key] === 'string')
      || !correction.source.trim() || !correction.reviewedBy.trim()) {
      throw new Error('Invalid match-date correction shape');
    }
    if (!validDate(correction.date) || !validDate(correction.sourceDate)) {
      throw new Error(`Invalid match-date correction date for ${correction.match}`);
    }
    if (seen.has(correction.match)) throw new Error(`Duplicate match-date correction: ${correction.match}`);
    seen.add(correction.match);
    const season = seasonById.get(correction.season);
    if (!season) throw new Error(`Unknown match-date correction season: ${correction.season}`);
    const match = season.matches.find((item) => item.key === correction.match);
    if (!match) throw new Error(`Unknown match-date correction match: ${correction.match}`);
    if (!dateInSeason(correction.date, season.year) || !dateInSeason(correction.sourceDate, season.year)) {
      throw new Error(`Match-date correction outside season: ${correction.match}`);
    }
    if (!match.date && match.openLigaDate) {
      throw new Error(`Match-date correction ${correction.match} has only an OpenLigaDB date; refusing to move ODbL data`);
    }
    if (match.date === correction.date) continue;
    if (match.date === correction.sourceDate) { match.date = correction.date; continue; }
    throw new Error(`Match-date correction ${correction.match}: source changed; review again`);
  }
}
