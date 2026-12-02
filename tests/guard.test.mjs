import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { compareDatasets, directoryDataset, parseSeasonBounds, renderReport } from '../tools/refresh-guard.mjs';

const FIXTURES = resolve(import.meta.dirname, 'fixtures/guard');

async function compare(rule, variant, accepted = []) {
  const root = join(FIXTURES, rule);
  return compareDatasets(await directoryDataset(join(root, 'base')), await directoryDataset(join(root, variant)), accepted, { baseLabel: 'fixture' });
}

function status(result, number) { return result.rules.find((rule) => rule.number === number)?.status; }

function dataset(season, open = null) {
  const output = new Map([[`s/${season.id}.json`, season]]);
  if (open) output.set(`o/${season.id}.json`, open);
  return output;
}

function guardSeason({ inProgress = false, date = '2020-08-01', scorers = { home: [{ player: 'Q10', minute: '10' }], away: [] } } = {}) {
  return {
    id: 'en-2020', league: 'en', year: 2020, inProgress,
    champion: null, table: [],
    matches: [{ key: 'en-2020-Q1-Q2', home: 'Q1', away: 'Q2', status: 'played', ...(date == null ? {} : { date }), ...(scorers == null ? {} : { scorers }) }],
  };
}

export function register(test, equal, deepEqual) {
  test('refresh guard rule 1 passes unchanged completed seasons and holds changed facts', async () => {
    equal(status(await compare('rule1', 'pass'), 1), 'PASS');
    equal(status(await compare('rule1', 'hold'), 1), 'HOLD');
  });

  test('refresh guard accepted changes suppress only the exact rule 1 change', async () => {
    const accepted = JSON.parse(await readFile(join(FIXTURES, 'rule1/accepted-changes.json'), 'utf8'));
    equal(status(await compare('rule1', 'hold', accepted), 1), 'PASS');
    const wrong = structuredClone(accepted); wrong[0].to = 'Q-wrong';
    equal(status(await compare('rule1', 'hold', wrong), 1), 'HOLD');
    equal(status(await compare('rule1', 'hold', accepted), 2), 'PASS');
  });

  for (const number of [2, 3, 4, 5, 6]) {
    test(`refresh guard rule ${number} fixture proves PASS and HOLD`, async () => {
      equal(status(await compare(`rule${number}`, 'pass'), number), 'PASS');
      equal(status(await compare(`rule${number}`, 'hold'), number), 'HOLD');
    });
  }

  test('refresh guard reports every rule, rises, and a synthetic HOLD', async () => {
    const base = await directoryDataset(join(FIXTURES, 'rule5/base'));
    const pass = await directoryDataset(join(FIXTURES, 'rule5/pass'));
    const result = compareDatasets(base, pass, [], { syntheticHold: true, baseLabel: 'fixture' });
    const report = renderReport(result, { base: 'fixture', generated: 'fixed' });
    for (const number of [1, 2, 3, 4, 5, 6, 7, 8]) equal(report.includes(`Rule ${number}:`), true, `rule ${number} printed`);
    equal(report.includes('[HOLD] Rule synthetic:'), true);
    equal(report.includes('played matches rose'), true);
    deepEqual(result.rises.length > 0, true);
  });

  test('refresh guard rule 7 holds exact completed-match losses and changes', () => {
    const base = guardSeason();
    const changed = guardSeason({ date: '2020-08-02', scorers: { home: [{ player: 'Q10', minute: '11' }], away: [] } });
    equal(status(compareDatasets(dataset(base), dataset(changed)), 7), 'HOLD');
    equal(status(compareDatasets(dataset(base), dataset(guardSeason({ date: null }))), 7), 'HOLD');
    equal(status(compareDatasets(dataset(base), dataset(guardSeason({ scorers: null }))), 7), 'HOLD');
    for (const scorers of [
      { home: [{ player: 'Q10', minute: '10', penalty: true }], away: [] },
      { home: [{ player: 'Q10', minute: '10', ownGoal: true }], away: [] },
      { home: [], away: [{ player: 'Q10', minute: '10' }] },
      { home: [{ player: 'Q10', minute: '10' }, { player: 'Q11', minute: '20' }], away: [] },
      { home: [], away: [] },
    ]) equal(status(compareDatasets(dataset(base), dataset(guardSeason({ scorers }))), 7), 'HOLD');
    const displayOnly = guardSeason({ scorers: { home: [{ player: 'Q10', display: 'Changed display', minute: '10' }], away: [] } });
    equal(status(compareDatasets(dataset(base), dataset(displayOnly)), 7), 'PASS');
    const gainedIdBase = guardSeason({ scorers: { home: [{ player: null, display: 'Player', minute: '10' }], away: [] } });
    const gainedId = guardSeason({ scorers: { home: [{ player: 'Q10', display: 'Player', minute: '10' }], away: [] } });
    equal(status(compareDatasets(dataset(gainedIdBase), dataset(gainedId)), 7), 'PASS');
    const wrongDisplay = guardSeason({ scorers: { home: [{ player: 'Q10', display: 'Different player', minute: '10' }], away: [] } });
    equal(status(compareDatasets(dataset(gainedIdBase), dataset(wrongDisplay)), 7), 'HOLD');
    equal(status(compareDatasets(dataset(base), dataset(gainedIdBase)), 7), 'HOLD');
  });

  test('refresh guard rule 7 holds a missing completed match even when match count is unchanged', () => {
    const base = guardSeason();
    base.matches.push({ key: 'en-2020-Q2-Q1', home: 'Q2', away: 'Q1', status: 'played' });
    const current = structuredClone(base);
    current.matches.shift();
    current.matches.push({ key: 'en-2020-Q3-Q4', home: 'Q3', away: 'Q4', status: 'played' });
    const result = compareDatasets(dataset(base), dataset(current));
    equal(status(result, 7), 'HOLD');
    equal(result.rules.find((rule) => rule.number === 7).evidence.some((line) => line.includes('base match missing')), true);
  });

  test('refresh guard rule 7 matches null identities by folded display one-to-one', () => {
    const nullScorer = (display) => ({ home: [{ player: null, display, minute: '10' }], away: [] });
    const base = guardSeason({ scorers: nullScorer('Ryan Giggs') });
    equal(status(compareDatasets(dataset(base), dataset(guardSeason({ scorers: nullScorer('Rýan-Giggs') }))), 7), 'PASS');
    equal(status(compareDatasets(dataset(base), dataset(guardSeason({ scorers: nullScorer('Paul Scholes') }))), 7), 'HOLD');
    const noScorers = guardSeason({ scorers: null });
    const oldOpen = { matches: { 'en-2020-Q1-Q2': { home: [{ name: 'Ryan Giggs', minute: '10' }], away: [] } } };
    const newOpen = { matches: { 'en-2020-Q1-Q2': { home: [{ name: 'Paul Scholes', minute: '10' }], away: [] } } };
    equal(status(compareDatasets(dataset(noScorers, oldOpen), dataset(noScorers, newOpen)), 7), 'HOLD');
    const resolved = guardSeason({ scorers: { home: [{ player: 'Q10', display: 'Ryan Giggs', minute: '10' }], away: [] } });
    equal(status(compareDatasets(dataset(base), dataset(resolved)), 7), 'PASS');
    const duplicateBase = guardSeason({ scorers: { home: [{ player: 'Q10', display: 'Ryan Giggs', minute: '10' }, { player: null, display: 'Ryan Giggs', minute: '10' }], away: [] } });
    const duplicateNew = guardSeason({ scorers: { home: [{ player: 'Q10', display: 'Ryan Giggs', minute: '10' }, { player: 'Q10', display: 'Ryan Giggs', minute: '10' }], away: [] } });
    equal(status(compareDatasets(dataset(duplicateBase), dataset(duplicateNew)), 7), 'HOLD');
  });

  test('refresh guard rule 7 accepts only exact match-date and match-scorers changes', () => {
    const base = guardSeason();
    const toScorers = { home: [{ player: 'Q10', minute: '11' }], away: [] };
    const changed = guardSeason({ date: '2020-08-02', scorers: toScorers });
    const accepted = [
      { kind: 'match-date', season: 'en-2020', match: 'en-2020-Q1-Q2', from: '2020-08-01', to: '2020-08-02', reason: 'reviewed', reviewedBy: 'reviewer' },
      { kind: 'match-scorers', season: 'en-2020', match: 'en-2020-Q1-Q2', from: base.matches[0].scorers, to: toScorers, reason: 'reviewed', reviewedBy: 'reviewer' },
    ];
    equal(status(compareDatasets(dataset(base), dataset(changed), accepted), 7), 'PASS');
    const nearMiss = structuredClone(accepted); nearMiss[1].to.home[0].minute = '12';
    equal(status(compareDatasets(dataset(base), dataset(changed), nearMiss), 7), 'HOLD');
  });

  test('refresh guard rule 7 treats in-progress changes as information, losses as HOLD, and reports s/o moves', () => {
    const base = guardSeason({ inProgress: true });
    const changed = guardSeason({ inProgress: true, date: '2020-08-02', scorers: { home: [{ player: 'Q20', minute: '20' }], away: [] } });
    equal(status(compareDatasets(dataset(base), dataset(changed)), 7), 'PASS');
    equal(status(compareDatasets(dataset(base), dataset(guardSeason({ inProgress: true, scorers: null }))), 7), 'HOLD');
    const moved = guardSeason({ inProgress: true, scorers: null });
    const open = { matches: { 'en-2020-Q1-Q2': base.matches[0].scorers }, dates: {} };
    const result = compareDatasets(dataset(base), dataset(moved, open));
    equal(status(result, 7), 'PASS');
    equal(result.rules.find((rule) => rule.number === 7).evidence.some((line) => line.includes('moved s/ -> o/')), true);
    const completedNow = guardSeason({ inProgress: false, date: '2020-08-02', scorers: { home: [{ player: 'Q20', minute: '20' }], away: [] } });
    equal(status(compareDatasets(dataset(base), dataset(completedNow)), 7), 'HOLD');
  });

  test('refresh guard rule 7 HOLD evidence prints exact raw accepted-change JSON', () => {
    const from = { home: [{ player: null, display: 'Old Name', minute: '10' }], away: [] };
    const to = { home: [{ player: null, display: 'New Name', minute: '10' }], away: [] };
    const changed = compareDatasets(dataset(guardSeason({ scorers: from })), dataset(guardSeason({ scorers: to })));
    equal(changed.rules.find((rule) => rule.number === 7).evidence.join('\n').includes(`from=${JSON.stringify(from)} to=${JSON.stringify(to)}`), true);
    const lost = compareDatasets(dataset(guardSeason({ scorers: from })), dataset(guardSeason({ scorers: null })));
    equal(lost.rules.find((rule) => rule.number === 7).evidence.join('\n').includes(`from=${JSON.stringify(from)} to=null`), true);
  });

  test('refresh guard rule 8 holds new or changed out-of-bounds dates but only reports unchanged ones', () => {
    const bounds = new Map([['en-2020', { start: '2020-08-15', end: '2021-05-23' }]]);
    const base = guardSeason({ date: null });
    equal(status(compareDatasets(dataset(base), dataset(guardSeason({ date: '2020-08-12' })), [], { seasonBounds: bounds }), 8), 'HOLD');
    const oldOutside = guardSeason({ date: '2020-08-12' });
    equal(status(compareDatasets(dataset(oldOutside), dataset(oldOutside), [], { seasonBounds: bounds }), 8), 'PASS');
    equal(status(compareDatasets(dataset(guardSeason()), dataset(guardSeason({ date: '2019-06-30' })), [], { seasonBounds: bounds }), 8), 'HOLD');
    equal(status(compareDatasets(dataset(base), dataset(base), [], { requireBounds: true }), 8), 'PASS');
  });

  test('refresh guard rule 8 requires readable bounds only for seasons with new or changed dates', () => {
    const unchanged = guardSeason();
    equal(status(compareDatasets(dataset(unchanged), dataset(unchanged), [], { requireBounds: true }), 8), 'PASS');
    const changed = compareDatasets(dataset(guardSeason({ date: null })), dataset(unchanged), [], { requireBounds: true });
    equal(status(changed, 8), 'HOLD');
    equal(changed.rules.find((rule) => rule.number === 8).evidence.some((line) => line.includes('en-2020')), true);
  });

  test('refresh guard rule 8 parses real bounds lines, wrappers, dashes, and multiple ranges', () => {
    deepEqual(parseSeasonBounds(' | dates              = 15 August 1992 – 11 May 1993'), { start: '1992-08-15', end: '1993-05-11' });
    deepEqual(parseSeasonBounds('| dates              = 2 August 1997 –<br />9 May 1998'), { start: '1997-08-02', end: '1998-05-09' });
    equal(parseSeasonBounds('|dates                      = {{nowrap|16 August 2019 – 27 June 2020}}'), null);
    equal(parseSeasonBounds('| dates = {{nowrap|13 \nAugust 2021 – 22 May 2022}}\n| competition = Premier League'), null);
    deepEqual(parseSeasonBounds('| dates = <ref>x</ref> 1 August 2020 &ndash; 2 May 2021; 15 July 2020−10 June 2021'), { start: '2020-07-15', end: '2021-06-10' });
    equal(parseSeasonBounds('| dates = 2 August – 9 May 1998'), null);
    deepEqual(parseSeasonBounds('{{Infobox football league season\n|dates = {{nowrap|16 August 2019 – 27 June 2020}}\n}}\nProse 1 July 1999 – 30 June 2000.'), { start: '2019-08-16', end: '2020-06-27' });
    deepEqual(parseSeasonBounds('{{Infobox football league season\n| dates = {{nowrap|13 \nAugust 2021 – 22 May 2022}}\n| competition = Premier League\n}}\nProse 1 July 1999 – 30 June 2000.'), { start: '2021-08-13', end: '2022-05-22' });
    deepEqual(parseSeasonBounds('{{Infobox football league season\n| name = Fixture\n| dates = 15 August 2025 – 24 May 2026\n}}\nProse 1 July 1999 – 30 June 2000.'), { start: '2025-08-15', end: '2026-05-24' });
  });

  test('parseSeasonBounds handles entity and template dashes and rejects partial date ranges', () => {
    for (const dash of ['&nbsp;– ', '&#160;– ', ' {{snd}} ', ' {{spnd}} ', ' {{ndash}} ']) {
      const article = `{{Infobox football league season\n| dates = 15 August 2025${dash}24 May 2026\n}}`;
      deepEqual(parseSeasonBounds(article), { start: '2025-08-15', end: '2026-05-24' }, dash);
    }
    equal(parseSeasonBounds('{{Infobox football league season\n| dates = 16 August 2019 – 13 March 2020<br />17 June – 26 July 2020\n}}'), null);
    equal(parseSeasonBounds('{{Infobox football league season\n| dates = 16 August 2019 – 13 March 2020; 17 June 2020\n}}'), null);
  });

  test('parseSeasonBounds reads only the infobox dates field and cleans refs safely', () => {
    const article = `{{Infobox football league season\n| name = Fixture\n| dates = 15 August 2020<ref name="x" /> – 23 May 2021<ref>source</ref>\n| champions = Club\n}}\nThe prose mentions 1 July 1999 – 30 June 2000.`;
    deepEqual(parseSeasonBounds(article), { start: '2020-08-15', end: '2021-05-23' });
    equal(parseSeasonBounds('{{Infobox football league season\n| name = Fixture\n}}\nPlayed 1 July 1999 – 30 June 2000.'), null);
    equal(parseSeasonBounds('| dates = 1 August 2020 – 2 May 2021\n}}\nProse 1 July 1999 – 30 June 2000'), null);
    deepEqual(parseSeasonBounds('{{Infobox football league season\n| dates = 15 August 2025 – 24 May 2026\n}}\n{{Infobox football tournament season\n| dates = 1 June 2026 – 30 June 2026\n}}'), { start: '2025-08-15', end: '2026-05-24' });
    equal(parseSeasonBounds('{{Infobox football league season\n| name = Fixture\n}}\n{{Infobox football tournament season\n| dates = 1 June 2026 – 30 June 2026\n}}'), null);
  });

  test('parseSeasonBounds checks untouched leftover text without changing regex indexes', () => {
    deepEqual(parseSeasonBounds('{{Infobox football league season\n| dates = 15 August 2025 – 24 May 2026 (1st division)\n}}'), { start: '2025-08-15', end: '2026-05-24' });
    equal(parseSeasonBounds('{{Infobox football league season\n| dates = 16 August 2019 – 13 March 2020<br />June 17 – July 26, 2020\n}}'), null);
    equal(parseSeasonBounds('{{Infobox football league season\n| dates = 16 August 2019 – 13 March 2020<br />2020-06-17 – 2020-07-26\n}}'), null);
  });

  test('parseSeasonBounds removes only outer footnotes and rejects article-like fallback text', () => {
    const article = `{{Infobox football league season\n| dates = 12 September 2020 – 23 May 2021{{efn|Originally scheduled for 8 August 2020 – 16 May 2021{{refn|nested}}}}\n}}`;
    deepEqual(parseSeasonBounds(article), { start: '2020-09-12', end: '2021-05-23' });
    const tagged = `{{Infobox football league season\n| dates = 12 September 2020 – 23 May 2021{{#tag:ref|Originally 8 August 2020 – 16 May 2021{{efn|nested}}}}\n}}`;
    deepEqual(parseSeasonBounds(tagged), { start: '2020-09-12', end: '2021-05-23' });
    equal(parseSeasonBounds('==Season==\n12 September 2020 – 23 May 2021'), null);
    equal(parseSeasonBounds('{{note|x}}\n12 September 2020 – 23 May 2021'), null);
    deepEqual(parseSeasonBounds('| dates = 12 September 2020 – 23 May 2021'), { start: '2020-09-12', end: '2021-05-23' });
  });
}
