import { throws } from 'node:assert/strict';
import { attachScorers } from '../tools/lib/build-scorers.mjs';
import { resolveClub } from '../tools/lib/core-data.mjs';
import { applyMatchScorerCorrections } from '../tools/lib/match-scorer-corrections.mjs';
import { resolveBoxClub } from '../tools/lib/scorers.mjs';
import { clubSeasonTitle } from '../tools/lib/wikitext.mjs';

const table = [
  { club: 'Q631', sourceTitle: 'Inter Milan' },
  { club: 'Q1', sourceTitle: 'Inter City F.C.' },
];
const metadata = new Map([
  ...table.map((row) => [row.sourceTitle, { wikibaseItem: row.club }]),
  ['Test Scorer', { wikibaseItem: 'Q10' }],
]);

export function register(test, equal, deepEqual) {
  test('only Inter Milan’s own boxes supply dates and scorers through plain Inter', async () => {
    for (const [page, team1, team2, home, away, resolves] of [
      ['Inter Milan', 'Inter', '[[Inter City F.C.]]', 'Q631', 'Q1', true],
      ['Inter Milan', '[[Inter City F.C.]]', 'Inter', 'Q1', 'Q631', true],
      ['Inter City F.C.', 'Inter', '[[Inter City F.C.]]', 'Q631', 'Q1', false],
      ['Inter Milan', '[[Inter City F.C.|Inter]]', '[[Inter Milan]]', 'Q1', 'Q631', true],
      ['Inter City F.C.', '[[Inter Milan|Inter]]', '[[Inter City F.C.]]', 'Q631', 'Q1', true],
    ]) {
      const match = { key: `it-1992-${home}-${away}`, home, away, homeGoals: 1, awayGoals: 0 };
      const season = { id: 'it-1992', year: 1992, league: 'it', table, matches: [match] };
      const content = `==Serie A==\n{{football box
| team1 = ${team1}
| team2 = ${team2}
| date = 13 September 1992
| goals1 = [[Test Scorer]] {{goal|25}}
}}`;
      await attachScorers({
        season, metadata, lock: { enwiki: { [clubSeasonTitle(season.year, page)]: {} } },
        readCached: async () => ({ content }), unresolvedScorers: { conflicts: [], unlinked: 0 },
      });
      const context = `${page}: ${team1} vs ${team2}`;
      equal(match.date, resolves ? '1992-09-13' : undefined, context);
      deepEqual(match.scorers, resolves ? {
        home: [{ player: 'Q10', display: 'Test Scorer', minute: '25' }], away: [],
      } : undefined, context);
    }
  });

  test('plain Inter requires Q631 in the table and never falls through to another club', () => {
    const [milan, city] = table;
    const otherInter = { ...city, sourceName: 'Inter' };
    const resolve = (value, rows, sourceClub, id = 'it-1992') => resolveBoxClub(value, {
      season: { id, table: rows }, metadata, resolveClub, sourceClub,
    });
    equal(resolve('Inter', [city], city.club), null);
    equal(resolve('Inter', [milan, otherInter], city.club), null);
    equal(resolve('Inter', [otherInter], milan.club), null);
    equal(resolve('Inter', [milan, otherInter], milan.club), milan.club);
    equal(resolve('Inter', [milan, otherInter], milan.club, 'it-1997'), null);
    equal(resolve("''Inter''", table, milan.club), null);
  });

  test('reviewed scorer correction with null source accepts repair and refuses a new list', () => {
    const scorers = { home: [{ display: 'Test Scorer', minute: '90+7', player: 'Q10', penalty: true }], away: [] };
    const correction = {
      season: 'fr-2020', match: 'fr-2020-Q1-Q2', scorers, sourceScorers: null,
      source: 'reviewed source', reviewedBy: 'reviewed decision',
    };
    const apply = (match) => applyMatchScorerCorrections([{ id: correction.season, matches: [match] }], [correction]);
    const missing = { key: correction.match };
    apply(missing);
    deepEqual(missing.scorers, scorers);
    const repaired = { key: correction.match, scorers: structuredClone(scorers) };
    const repairedScorers = repaired.scorers;
    apply(repaired);
    equal(repaired.scorers, repairedScorers);
    const newScorers = { home: [{ display: 'Test Scorer', minute: '90+7', player: 'Q10' }], away: [] };
    throws(() => apply({ key: correction.match, scorers: newScorers }), /source changed; review again/);
  });
}
