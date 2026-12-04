import { applyReviewedCorrection, seasonTopScorers } from '../tools/lib/core-data.mjs';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGoalSide } from '../tools/lib/scorers.mjs';
import { applyVillaEmptyScorers, attachScorers, villaTableDates } from '../tools/lib/build-scorers.mjs';
import { applyMatchDateCorrections } from '../tools/lib/match-date-corrections.mjs';
import { applyMatchScorerCorrections } from '../tools/lib/match-scorer-corrections.mjs';
import { correctedBirth, validateBirthDateCorrections } from '../tools/lib/players.mjs';
import { readFile } from 'node:fs/promises';

function correctionSeason(order = ['Q2', 'Q1'], points = [10, 10], adjacent = true) {
  return {
    id: 'fixture-2022', pointSystem: { win: 3, draw: 1, loss: 0 }, matches: [],
    table: [
      { club: order[0], position: 1, points: points[0], result: 'slot-one', w: 0, d: 0, l: 0, gf: 0, ga: 0, adjustment: 0 },
      ...(adjacent ? [] : [{ club: 'Q3', position: 2, points: 9, result: null, w: 0, d: 0, l: 0, gf: 0, ga: 0, adjustment: 0 }]),
      { club: order[1], position: adjacent ? 2 : 3, points: points[1], result: 'slot-two', w: 0, d: 0, l: 0, gf: 0, ga: 0, adjustment: 0 },
    ],
  };
}

const tiedAction = { type: 'keep-tied-order', order: ['Q1', 'Q2'], sourceOrder: ['Q2', 'Q1'], evidence: 'reviewed evidence' };
const reviewed = (action = tiedAction) => ({ status: 'reviewed', actions: [action] });

function villaFixture() {
  const villa = 'Q18711'; const table = [{ club: villa, sourceTitle: 'Aston Villa F.C.', sourceName: 'Aston Villa' }];
  const metadata = new Map([['Aston Villa F.C.', { title: 'Aston Villa F.C.', wikibaseItem: villa }]]);
  const matches = []; const rows = [];
  for (let index = 1; index <= 19; index += 1) {
    const club = `Q${1000 + index}`; const title = `Club ${index} F.C.`;
    table.push({ club, sourceTitle: title, sourceName: `Club ${index}` });
    metadata.set(title, { title, wikibaseItem: club });
    const home = { key: `en-2008-${villa}-${club}`, home: villa, away: club, homeGoals: 2, awayGoals: 1 };
    const away = { key: `en-2008-${club}-${villa}`, home: club, away: villa, homeGoals: 0, awayGoals: 3 };
    matches.push(home, away);
    rows.push(`| 1 August 2008\n| [[${title}]]\n| H\n| 2–1`);
    rows.push(`| 2 August 2008\n| [[${title}]]\n| A\n| 3–0`);
  }
  const article = `==Premier League==\n{| class="wikitable"\n! Date !! Opponent !! H/A !! Result\n${rows.map((row) => `|-\n${row}`).join('\n')}\n|}`;
  return { season: { id: 'en-2008', league: 'en', year: 2008, table, matches }, metadata, article, rows };
}

function villaEmptyFixture() {
  const fixture = villaFixture();
  const oldClub = 'Q1001'; const club = 'Q1130849';
  fixture.season.table.find((row) => row.club === oldClub).club = club;
  fixture.metadata.set('Club 1 F.C.', { title: 'Club 1 F.C.', wikibaseItem: club });
  for (const match of fixture.season.matches) {
    match.status = 'played';
    if (match.home === oldClub) match.home = club;
    if (match.away === oldClub) match.away = club;
    match.key = `${fixture.season.id}-${match.home}-${match.away}`;
  }
  const target = fixture.season.matches.find((match) => match.home === 'Q18711' && match.away === club);
  target.homeGoals = 0; target.awayGoals = 0;
  fixture.rows[0] = fixture.rows[0].replace('| 2–1', '| 0–0');
  fixture.article = fixture.article.replace('| 2–1', '| 0–0');
  return { ...fixture, target };
}

function scorerFixture(homeGoals = 1, awayGoals = 0) {
  const season = {
    id: 'en-2020', league: 'en', year: 2020,
    table: [
      { club: 'Q1', sourceTitle: 'Home F.C.', sourceName: 'Home' },
      { club: 'Q2', sourceTitle: 'Away F.C.', sourceName: 'Away' },
    ],
    matches: [{ key: 'en-2020-Q1-Q2', home: 'Q1', away: 'Q2', homeGoals, awayGoals, status: 'played' }],
  };
  const metadata = new Map([
    ['Home F.C.', { title: 'Home F.C.', wikibaseItem: 'Q1' }],
    ['Away F.C.', { title: 'Away F.C.', wikibaseItem: 'Q2' }],
    ['Valid Scorer', { title: 'Valid Scorer', wikibaseItem: 'Q10' }],
  ]);
  return { season, metadata, titles: { home: '2020–21 Home F.C. season', away: '2020–21 Away F.C. season' } };
}

function scorerArticle(goals1, goals2 = '', score = '1–0') {
  return `==Premier League==\n{{football box\n|team1=[[Home F.C.]]\n|team2=[[Away F.C.]]\n|score=${score}\n|goals1=${goals1}\n|goals2=${goals2}\n}}`;
}

async function attachFixture(fixture, articles) {
  const lock = { enwiki: Object.fromEntries(Object.keys(articles).map((title) => [title, {}])) };
  const unresolvedScorers = { conflicts: [], unlinked: 0 };
  return attachScorers({
    season: fixture.season, lock, metadata: fixture.metadata, cacheRoot: '', unresolvedScorers,
    readCached: async (_root, _wiki, title) => ({ content: articles[title] }),
  });
}

export function register(test, equal, deepEqual) {
  test('reviewed match scorers validate, apply once, and refuse changed or OpenLigaDB data', () => {
    const scorers = { home: [{ display: 'Correct', minute: '90+4', player: 'Q10', penalty: true }], away: [] };
    const sourceScorers = { home: [{ display: 'Source', minute: '90', player: 'Q11' }], away: [] };
    const correction = { season: 'en-2020', match: 'en-2020-Q1-Q2', scorers, sourceScorers, source: 'reviewed source', reviewedBy: 'reviewed decision' };
    const fixture = (value = sourceScorers, extra = {}) => [{ id: 'en-2020', matches: [{ key: correction.match, scorers: value, ...extra }] }];
    const changed = fixture(); applyMatchScorerCorrections(changed, [correction]);
    deepEqual(changed[0].matches[0].scorers, scorers);
    applyMatchScorerCorrections(fixture(scorers), [correction]);
    const cases = [
      [[{ ...correction, extra: true }], fixture(), 'shape'],
      [[{ ...correction, scorers: { home: [{ display: 'Bad', minute: '1', penalty: false }], away: [] } }], fixture(), 'shape'],
      [[correction, correction], fixture(), 'Duplicate'],
      [[{ ...correction, season: 'en-2099' }], fixture(), 'season'],
      [[{ ...correction, match: 'en-2020-Q2-Q1' }], fixture(), 'match'],
      [[correction], fixture({ home: [], away: [] }), 'source changed; review again'],
      [[correction], fixture(sourceScorers, { openLigaScorers: sourceScorers }), 'OpenLigaDB'],
    ];
    for (const [items, seasons, text] of cases) {
      let message = ''; try { applyMatchScorerCorrections(seasons, items); } catch (error) { message = error.message; }
      equal(message.includes(text), true, `${text}: ${message}`);
    }
  });

  test('reviewed real match-scorer corrections reach all three built season files', async () => {
    const expected = {
      'de-1997': { key: 'de-1997-Q105844-Q15789', scorers: { home: [{ display: 'Maas', minute: '2', player: 'Q329635' }, { display: 'Sternkopf', minute: '40', player: 'Q877106' }, { display: 'Stratos', minute: '74', player: null }, { display: 'Kuffour', minute: '82', player: 'Q951342', ownGoal: true }], away: [{ display: 'Tarnat', minute: '27', player: 'Q142283' }, { display: 'Babbel', minute: '34', player: 'Q61225' }, { display: 'Nerlinger', minute: '34', player: 'Q650214' }, { display: 'Matthäus', minute: '89', player: 'Q36386' }] } },
      'de-2008': { key: 'de-2008-Q4512-Q104770', scorers: { home: [{ display: 'Hilbert', minute: '69', player: 'Q60191' }], away: [{ display: 'Milivoje Novaković', minute: '3', player: 'Q213085' }, { display: 'Milivoje Novaković', minute: '61', player: 'Q213085' }, { display: 'Petit', minute: '90+4', player: 'Q294881' }] } },
      'es-1997': { key: 'es-1997-Q8835-Q8749', scorers: { home: [{ display: 'Ezquerro', minute: '20', player: 'Q311972' }, { display: 'Mena', minute: '44', player: 'Q4887316', penalty: true }, { display: 'Amato', minute: '75', player: 'Q3289181' }, { display: 'Stanković', minute: '85', player: 'Q2719608' }], away: [{ display: 'Eggen', minute: '53', player: 'Q369069' }, { display: 'Sánchez', minute: '56', player: 'Q2447155' }] } },
    };
    for (const [id, item] of Object.entries(expected)) {
      const season = JSON.parse(await readFile(join(import.meta.dirname, '..', 'public/data/s', `${id}.json`), 'utf8'));
      deepEqual(season.matches.find((match) => match.key === item.key)?.scorers, item.scorers, id);
    }
  });

  test('v1.2.1 reviewed scorer corrections change only the four nameless cached goals', async () => {
    const expected = {
      'de-2006': { key: 'de-2006-Q4512-Q51976', side: 'home', minute: '33', display: 'Magnin', player: 'Q122350' },
      'de-2009': { key: 'de-2009-Q38245-Q104761', side: 'home', minute: '62', display: 'Caio', player: 'Q719780' },
      'es-2014': { key: 'es-2014-Q10300-Q10315', side: 'away', minute: '73', display: 'Agirretxe', player: 'Q941863' },
      'en-2018': { key: 'en-2018-Q19458-Q18716', side: 'home', minute: '40', display: 'Vokes', player: 'Q930371' },
    };
    for (const [id, item] of Object.entries(expected)) {
      const season = JSON.parse(await readFile(join(import.meta.dirname, '..', 'public/data/s', `${id}.json`), 'utf8'));
      const match = season.matches.find((candidate) => candidate.key === item.key);
      const event = match?.scorers?.[item.side]?.find((candidate) => candidate.minute === item.minute);
      deepEqual(event, { display: item.display, minute: item.minute, player: item.player }, id);
      equal(match.scorers.home.length, match.homeGoals, `${id} home scorer count`);
      equal(match.scorers.away.length, match.awayGoals, `${id} away scorer count`);
    }
  });

  test('reviewed match dates validate every gate and change only the CC BY-SA date', () => {
    const correction = { season: 'en-2025', match: 'en-2025-Q1-Q2', date: '2025-08-16', sourceDate: '2025-08-12', source: 'reviewed source', reviewedBy: 'reviewed decision' };
    const fixture = (date = '2025-08-12', extra = {}) => [{ id: 'en-2025', year: 2025, matches: [{ key: correction.match, date, marker: true, ...extra }] }];
    const changed = fixture(); applyMatchDateCorrections(changed, [correction]);
    deepEqual(changed[0].matches[0], { key: correction.match, date: correction.date, marker: true });
    applyMatchDateCorrections(fixture(correction.date), [correction]);
    const cases = [
      [[{ ...correction, extra: true }], fixture(), 'shape'],
      [[{ ...correction, date: '2025-02-30' }], fixture(), 'date'],
      [[correction, correction], fixture(), 'Duplicate'],
      [[{ ...correction, season: 'en-2099' }], fixture(), 'season'],
      [[{ ...correction, match: 'en-2025-Q2-Q1' }], fixture(), 'match'],
      [[{ ...correction, date: '2024-06-30' }], fixture(), 'outside'],
      [[correction], fixture(null), 'source changed; review again'],
      [[correction], fixture(null, { openLigaDate: correction.sourceDate }), 'OpenLigaDB'],
    ];
    for (const [items, seasons, text] of cases) {
      let message = ''; try { applyMatchDateCorrections(seasons, items); } catch (error) { message = error.message; }
      equal(message.includes(text), true, `${text}: ${message}`);
    }
  });

  test('v1.2.1 reviewed match dates apply to both cached de-2014 matches', async () => {
    const season = JSON.parse(await readFile(join(import.meta.dirname, '..', 'public/data/s/de-2014.json'), 'utf8'));
    const expected = new Map([
      ['de-2014-Q33748-Q51974', '2014-09-14'],
      ['de-2014-Q4512-Q22707', '2014-09-20'],
    ]);
    for (const [key, date] of expected) equal(season.matches.find((match) => match.key === key)?.date, date, key);
  });

  test('reviewed birth dates detect changed or lower-precision Wikidata values', () => {
    const entity = (value, precision = 11) => ({ claims: { P569: [{ mainsnak: { datavalue: { value: { time: `+${value}T00:00:00Z`, precision } } } }] } });
    const correction = { player: 'Q1', birthDate: '1983-01-01', sourceBirthDate: '2001-09-11', source: 'reviewed source' };
    equal(correctedBirth('Q1', entity('2001-09-11'), [correction]).value, '1983-01-01');
    equal(correctedBirth('Q1', entity('1983-01-01'), [correction]).value, '1983-01-01');
    for (const candidate of [entity('2000-01-01'), entity('2001-09-00', 10), null]) {
      let message = ''; try { correctedBirth('Q1', candidate, [correction]); } catch (error) { message = error.message; }
      equal(message.includes('source changed; review again'), true, message);
    }
    const legacy = { player: 'Q2', birthDate: '1983-09-26', source: 'reviewed source' };
    equal(correctedBirth('Q2', null, [legacy]).value, '1983-09-26');
    for (const birthDate of ['1983', '1983-09']) {
      equal(correctedBirth('Q2', null, [{ ...legacy, birthDate }]).value, birthDate);
      equal(correctedBirth('Q1', entity('2001-09-11'), [{ ...correction, birthDate }]).value, birthDate);
    }
    for (const birthDate of ['1983-00', '1983-13', '1983-02-29']) {
      let message = ''; try { correctedBirth('Q2', null, [{ ...legacy, birthDate }]); } catch (error) { message = error.message; }
      equal(message.includes('Invalid curated birth date'), true, `${birthDate}: ${message}`);
    }
  });

  test('reviewed birth dates require every current P569 claim to agree at day precision', () => {
    const claim = (value, precision = 11, rank = 'normal') => ({ rank, mainsnak: { datavalue: { value: { time: `+${value}T00:00:00Z`, precision } } } });
    const entity = (...claims) => ({ claims: { P569: claims } });
    const correction = { player: 'Q1', birthDate: '1983-01-01', sourceBirthDate: '2001-09-11', source: 'reviewed source' };
    equal(correctedBirth('Q1', entity(claim('2001-09-11'), claim('2001-09-11'), claim('1999-01-01', 11, 'deprecated')), [correction]).value, '1983-01-01');
    for (const candidate of [
      entity(claim('2001-09-11'), claim('2000-01-01')),
      entity(claim('2001-09-11'), claim('2001-09-11', 10)),
      entity(claim('2001-09-11', 11, 'deprecated')),
    ]) {
      let message = ''; try { correctedBirth('Q1', candidate, [correction]); } catch (error) { message = error.message; }
      equal(message.includes('source changed; review again'), true, message);
    }
    let duplicate = ''; try { correctedBirth('Q1', entity(claim('2001-09-11')), [correction, { ...correction }]); } catch (error) { duplicate = error.message; }
    equal(duplicate.includes('Duplicate birth-date correction'), true, duplicate);
  });

  test('birth-date correction validation reads every reviewed Wikidata entity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'clubpedia-birth-'));
    const folder = join(root, 'wikidata');
    const entity = (value) => ({ claims: { P569: [{ mainsnak: { datavalue: { value: { time: `+${value}T00:00:00Z`, precision: 11 } } } }] } });
    const correction = (player) => ({ player, birthDate: '1983-01-01', sourceBirthDate: '2001-09-11', source: 'reviewed source' });
    const messageFrom = async (run) => { try { await run(); return ''; } catch (error) { return error.message; } };
    try {
      await mkdir(folder);
      await writeFile(join(folder, 'Qchanged.json'), JSON.stringify(entity('2000-01-01')));
      await writeFile(join(folder, 'Qunchanged.json'), JSON.stringify(entity('2001-09-11')));
      equal((await messageFrom(() => validateBirthDateCorrections(root, [correction('Qchanged')]))).includes('source changed; review again'), true);
      await validateBirthDateCorrections(root, [correction('Qunchanged')]);
      equal((await messageFrom(() => validateBirthDateCorrections(root, [correction('Qmissing')]))).includes('source changed; review again'), true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('split-club top-scorer goals use the checked total', () => {
    const season = { id: 'en-1994', table: [{ club: 'Q1', sourceTitle: 'Club F.C.', sourceName: 'Club' }] };
    const metadata = new Map([
      ['Club F.C.', { title: 'Club F.C.', wikibaseItem: 'Q1' }],
      ['Andy Cole', { title: 'Andy Cole', wikibaseItem: 'Q2' }],
    ]);
    const article = (goals) => `==Top scorers==\n{| class="wikitable"\n!Rank!!Player!!Club!!Goals\n|-\n|1\n|[[Andy Cole]]\n|[[Club F.C.|Club]]\n|${goals}\n|}`;
    deepEqual(seasonTopScorers(article('21 (9/12)'), metadata, season), [{ rank: 1, player: 'Andy Cole', club: 'Q1', goals: 21 }]);
    let message = ''; try { seasonTopScorers(article('21 (9/11)'), metadata, season); } catch (error) { message = error.message; }
    equal(message.includes('do not add up'), true, message);
  });

  test('a split total is a number when the scorer club is inherited by rowspan', () => {
    const season = { id: 'en-1994', table: [{ club: 'Q1', sourceTitle: 'Club F.C.', sourceName: 'Club' }] };
    const metadata = new Map([['Club F.C.', { title: 'Club F.C.', wikibaseItem: 'Q1' }]]);
    const article = (goals) => `==Top scorers==\n{| class="wikitable"\n!Rank!!Player!!Club!!Goals\n|-\n|1||[[Leader]]||rowspan=2|[[Club F.C.|Club]]||22\n|-\n|2||[[Andy Cole]]||${goals}\n|}`;
    deepEqual(seasonTopScorers(article('21 (9/12)'), metadata, season).at(-1), { rank: 2, player: 'Andy Cole', club: 'Q1', goals: 21 });
    let message = ''; try { seasonTopScorers(article('21 (9/11)'), metadata, season); } catch (error) { message = error.message; }
    equal(message.includes('do not add up'), true, message);
  });

  test('a two-table top-scorer section reads only its first table', () => {
    const season = { id: 'fixture-2020', table: [{ club: 'Q1', sourceTitle: 'Club F.C.', sourceName: 'Club' }] };
    const metadata = new Map([['Club F.C.', { title: 'Club F.C.', wikibaseItem: 'Q1' }]]);
    const table = (player, goals, extra = '') => `{| class="wikitable"\n!Rank!!Player!!Club!!Goals${extra}\n|-\n|1\n|[[${player}]]\n|[[Club F.C.|Club]]\n|${goals}${extra ? '\n|9' : ''}\n|}`;
    const article = `==Top scorers==\n${table('Official scorer', 20)}\n===Pichichi Trophy===\n${table('Other scorer', 21, '!!Penalties')}`;
    deepEqual(seasonTopScorers(article, metadata, season), [{ rank: 1, player: 'Official scorer', club: 'Q1', goals: 20 }]);
  });

  test('es-2010 real data publishes exactly the official ten-row table', async () => {
    const season = JSON.parse(await readFile(join(import.meta.dirname, '..', 'public/data/s/es-2010.json'), 'utf8'));
    deepEqual(season.topScorers.map(({ player, goals }) => [player, goals]), [
      ['Cristiano Ronaldo', 40], ['Lionel Messi', 31], ['Sergio Agüero', 20], ['Álvaro Negredo', 20],
      ['Fernando Llorente', 18], ['Giuseppe Rossi', 18], ['Roberto Soldado', 18], ['David Villa', 18],
      ['Karim Benzema', 15], ['Salomón Rondón', 14],
    ]);
  });

  test('keep-tied-order swaps only club-owned fields and covers every validation path', () => {
    const season = correctionSeason();
    applyReviewedCorrection(season, reviewed());
    deepEqual(season.table.map((row) => [row.club, row.position, row.result]), [['Q1', 1, 'slot-one'], ['Q2', 2, 'slot-two']]);
    const noOp = correctionSeason(['Q1', 'Q2']);
    applyReviewedCorrection(noOp, reviewed());
    deepEqual(noOp.table.map((row) => row.club), ['Q1', 'Q2']);
    for (const [candidate, action, text] of [
      [correctionSeason(['Q2', 'Q1']), { ...tiedAction, sourceOrder: ['Q1', 'Q2'] }, 'source order changed'],
      [correctionSeason(['Q2', 'Q1'], [10, 9]), tiedAction, 'not level'],
      [correctionSeason(['Q2', 'Q1'], [10, 10], false), tiedAction, 'not adjacent'],
    ]) {
      let message = ''; try { applyReviewedCorrection(candidate, reviewed(action)); } catch (error) { message = error.message; }
      equal(message.includes(text), true, message);
    }
    let invalid = ''; try { applyReviewedCorrection(correctionSeason(), reviewed({ ...tiedAction, evidence: '' })); } catch (error) { invalid = error.message; }
    equal(invalid.includes('invalid keep-tied-order'), true);
  });

  test('parseGoalSide attributes every real multi-player form to its nearest player', () => {
    const cases = [
      ["[[Stewart Downing|Downing]] 14', [[Stiliyan Petrov|Petrov]] 40', [[James Milner|Milner]] 66'", ['Stewart Downing', 'Stiliyan Petrov', 'James Milner']],
      ["[[Darius Vassell|Vassell]] 50', 60', [[Peter Crouch|Crouch]] 57', 68', [[Dion Dublin|Dublin]] 64'", ['Darius Vassell', 'Darius Vassell', 'Peter Crouch', 'Peter Crouch', 'Dion Dublin']],
      ["[[David Burrows (footballer)|Burrows]] {{yel|26}} [[Ian Rush|Rush]] {{goal|30||59}}", ['Ian Rush', 'Ian Rush']],
      ['[[Jeffrey Bruma|Bruma]] {{goal|51}} [[Robert Tesche|Tesche]] {{goal|67}}', ['Jeffrey Bruma', 'Robert Tesche']],
      ['[[Éric Bauthéac|Bauthéac]] {{yel|45}}, {{goal|55}}', ['Éric Bauthéac']],
      ['[[Michael Olise|Olise]] {{goal|23|[[Harry Kane|Kane]]}} {{goal|60}}', ['Michael Olise', 'Michael Olise']],
      ['[[One|Scorer]] {{goal|45|assist=[[Two|Assistant]]}} {{goal|70|[[Three|Other assistant]]}}', ['One', 'One']],
    ];
    for (const [line, expected] of cases) deepEqual(parseGoalSide(line).map((event) => event.player), expected, line);
    const own = parseGoalSide("[[Ben Thatcher|Thatcher]] 8' (og), [[Juan Pablo Ángel|Ángel]] 10', 16'");
    deepEqual(own.map((event) => event.ownGoal), [true, false, false]);
    const penalty = parseGoalSide("[[Darius Vassell|Vassell]] 39' (pen), [[Thomas Hitzlsperger|Hitzlsperger]] 49', [[Lee Hendrie|Hendrie]] 52'");
    deepEqual(penalty.map((event) => event.isPenalty), [true, false, false]);
    for (const line of ['{{goal|24}} [[Antar Yahia]] (OG)', '[[Dietmar Hamann|Hamann]] ([[Own goal|o.g.]]) {{goal|44}}']) equal(parseGoalSide(line)[0].ownGoal, true, line);
    equal(parseGoalSide("{{goal|10}} [[One]] [[Two]] {{goal|20}}").some((event) => event.unattributed), true);
    equal(parseGoalSide("[[One]] {{goal|10}} {{goal|20}} (OG)").some((event) => event.unattributed), true);
  });

  test('parseGoalSide rejects mixed names and links before or inside templates conservatively', () => {
    equal(parseGoalSide('{{goal|10}} [[A B|B]], {{goal|20}} Smith').some((event) => event.unattributed), true);
    deepEqual(parseGoalSide('Schick {{goal|5|[[Nathan Tella|Tella]]}}').map((event) => [event.player, event.display]), [[null, 'Schick']]);
    deepEqual(parseGoalSide('{{goal|5|[[Nathan Tella|Tella]]}}').map((event) => [event.player, event.display]), [['Nathan Tella', 'Tella']]);
    for (const wrapper of ['{{nowrap|John Smith}}', '{{sortname|John|Smith}}', '{{ill|Juan Pérez|es}}']) {
      equal(parseGoalSide(`${wrapper} {{goal|10}}, [[Jane Doe]] {{goal|20}}`).some((event) => event.unattributed), true, wrapper);
      equal(parseGoalSide(`${wrapper} {{goal|10}}`).some((event) => event.unattributed), false, wrapper);
    }
  });

  test('parseGoalSide accepts one plain wrapped name but rejects two plain names without links', () => {
    deepEqual(parseGoalSide('{{sortname|John|Smith}} {{goal|10}}, {{goal|20}}').map((event) => [event.display, event.minute]), [['John Smith', '10'], ['John Smith', '20']]);
    equal(parseGoalSide('{{goal|10}}, {{goal|20}} {{sortname|John|Smith}}, {{sortname|Jane|Doe}}').some((event) => event.unattributed), true);
  });

  test('parseGoalSide ignores marker-only name wrappers with v1.1.1 parity', () => {
    for (const [line, expected] of [
      ['John Smith {{goal|10}} {{small|(pen.)}}', [[null, 'John Smith (pen.)', '10', false, false]]],
      ["John Smith {{nowrap|10' (pen.)}}", [[null, 'John Smith  (pen.)', '10', true, false]]],
      ["John Smith 10' {{small|(o.g.)}}", [[null, 'John Smith  (o.g.)', '10', false, true]]],
    ]) {
      deepEqual(parseGoalSide(line).map((event) => [event.player, event.display, event.minute, event.isPenalty, event.ownGoal]), expected, line);
    }
    for (const wrapper of ['small', 'nowrap', 'nobr', 'nobreak']) {
      equal(parseGoalSide(`John Smith {{goal|10}} {{${wrapper}|Jane Doe}}`).some((event) => event.unattributed), true, `${wrapper} FAIL`);
      equal(parseGoalSide(`{{${wrapper}|Jane Doe}} {{goal|10}}`).some((event) => event.unattributed), false, `${wrapper} PASS`);
    }
  });

  test('parseGoalSide uses live small and nowrap names with v1.1.1 display and flags', () => {
    // Expected values are the v1.1.1 parser's output for each line.
    const parityCases = [
      ["John Smith {{goal|10}} {{small|(pen.)}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John Smith (pen.)"}]],
      ["John Smith {{nowrap|10' (pen.)}}", [{"minute":"10","isPenalty":true,"ownGoal":false,"player":null,"display":"John Smith  (pen.)"}]],
      ["John Smith 10' {{small|(o.g.)}}", [{"minute":"10","isPenalty":false,"ownGoal":true,"player":null,"display":"John Smith  (o.g.)"}]],
      ["John Smith {{goal|10|pen}}", [{"minute":"10","isPenalty":true,"ownGoal":false,"player":null,"display":"John Smith"}]],
      ["[[John Smith]] {{goal|10}} {{small|(pen.)}}<br />[[Jane Doe]] {{goal|20}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":"John Smith","display":"John Smith"},{"minute":"20","isPenalty":false,"ownGoal":false,"player":"Jane Doe","display":"Jane Doe"}]],
      ["John Smith {{nowrap|10' pen.}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John Smith  pen."}]],
      ["[[John Smith]] {{goal|10}} {{small|pen.}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":"John Smith","display":"John Smith"}]],
      ["[[John Smith]] {{goal|10}} {{small|(penalty)}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":"John Smith","display":"John Smith"}]],
      ["{{nowrap|Kim Mi-og}} {{goal|10}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"Kim Mi-og"}]],
      ["{{small|Kim Mi-og}} {{goal|10}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"Kim Mi-og"}]],
      ["{{nowrap|O.G. Smith}} {{goal|10}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"O.G. Smith"}]],
      ["{{nowrap|John Smith 10'}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John Smith"}]],
      ["{{small|John Smith 10'}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John Smith"}]],
      ["{{nowrap|John Smith 10' o.g.}}", [{"minute":"10","isPenalty":false,"ownGoal":true,"player":null,"display":"John Smith  o.g."}]],
      ["{{nowrap|John Smith}} 10'", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John Smith"}]],
      ["{{nowrap|Ulrich Le Pen}} {{goal|10}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"Ulrich Le Pen"}]],
      ["{{nowrap|Le Pen 10'}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"Le Pen"}]],
      ["{{nowrap|Kim Mi Og}} {{goal|10}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"Kim Mi Og"}]],
      ["{{nowrap|John O.G. Smith}} {{goal|10}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John O.G. Smith"}]],
      ["{{nowrap|John Smith (c)}} {{goal|10}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John Smith (c)"}]],
      ["{{nowrap|John Smith (Jr.)}} {{goal|10}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John Smith (Jr.)"}]],
      ["{{nowrap|John Smith 10' own goal}}", [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":"John Smith  own goal"}]],
      ["{{nowrap|John Smith o.g. 10'}}", [{"minute":"10","isPenalty":false,"ownGoal":true,"player":null,"display":"John Smith o.g."}]],
    ];
    for (const [line, expected] of parityCases) deepEqual(parseGoalSide(line), expected, line);

    for (const wrapper of ['small', 'nowrap', 'nobr', 'nobreak']) {
      const mixed = `John Smith {{goal|10}} {{${wrapper}|Jane Doe}}`;
      const wrapped = `{{${wrapper}|John Smith}} {{goal|10}}, {{${wrapper}|Jane Doe}} {{goal|20}}`;
      equal(parseGoalSide(mixed).some((event) => event.unattributed), true, mixed);
      equal(parseGoalSide(wrapped).some((event) => event.unattributed), true, wrapped);
    }
  });

  test('parseGoalSide treats bare penalty text in name wrappers as markers', () => {
    deepEqual(parseGoalSide("John Smith {{nowrap|10' pen.}}").map((event) => [event.minute, event.display]), [['10', 'John Smith  pen.']]);
    for (const marker of ['pen', 'pen.', 'penalty', '(penalty)']) {
      deepEqual(parseGoalSide(`[[John Smith]] {{goal|10}} {{small|${marker}}}`).map((event) => [event.player, event.minute]), [['John Smith', '10']], marker);
    }
    equal(parseGoalSide('John Smith {{goal|10}} {{small|Jane Doe}}').some((event) => event.unattributed), true);
  });

  test('parseGoalSide removes every stand-alone marker before judging live name wrappers', () => {
    deepEqual(parseGoalSide("[[John Smith]] {{nowrap|10' pen., 20' pen.}}"), [{"minute":"10","isPenalty":false,"ownGoal":false,"player":"John Smith","display":"John Smith"},{"minute":"20","isPenalty":false,"ownGoal":false,"player":"John Smith","display":"John Smith"}]);
    deepEqual(parseGoalSide("[[John Smith]] {{nowrap|10' o.g., 20' o.g.}}"), [{"minute":"10","isPenalty":false,"ownGoal":true,"player":"John Smith","display":"John Smith"},{"minute":"20","isPenalty":false,"ownGoal":true,"player":"John Smith","display":"John Smith"}]);
    deepEqual(parseGoalSide('[[John Smith]] {{goal|10|20}} {{small|pen., pen.}}'), [{"minute":"10","isPenalty":false,"ownGoal":false,"player":"John Smith","display":"John Smith"},{"minute":"20","isPenalty":false,"ownGoal":false,"player":"John Smith","display":"John Smith"}]);
  });

  test('parseGoalSide ignores links in every goal/card/auxiliary template', () => {
    deepEqual(parseGoalSide('[[Player A]] {{goal|15}} {{penmiss|20|saved by [[Keeper]]}} {{goal|50}}').map((event) => [event.player, event.minute]), [['Player A', '15'], ['Player A', '50']]);
    for (const template of ['yel', 'red', 'sent off', 'sentoff', 'booked', 'subst', 'substituted', 'inj', 'penmiss']) {
      const events = parseGoalSide(`[[Player A]] {{goal|15}} {{${template}|20|[[Not a player]]}}`);
      deepEqual(events.map((event) => event.player), ['Player A'], template);
    }
  });

  test('parseGoalSide strips nested footnote templates without stale offsets', () => {
    for (const footnote of ['{{refn|note{{refn|x}}}}', '{{efn|note{{efn|x}}}}', '{{#tag:ref|note{{refn|x}}}}']) {
      deepEqual(parseGoalSide(`[[Player A]] {{goal|10}}${footnote}, [[Abc]] {{goal|20}}`).map((event) => [event.player, event.minute]), [['Player A', '10'], ['Abc', '20']], footnote);
    }
  });

  test('parseGoalSide strips footnote variants, ignores non-name templates, and keeps known wrappers', () => {
    for (const footnote of ['efn-ua', 'efn-la', 'efn-lr', 'notetag']) {
      deepEqual(parseGoalSide(`[[Player A]] {{goal|10}}{{${footnote}|Assisted by [[Player B]]}}, {{goal|50}}`).map((event) => [event.player, event.minute]), [['Player A', '10'], ['Player A', '50']], footnote);
      deepEqual(parseGoalSide(`[[Player A]] {{goal|10}}{{${footnote}|Disallowed {{goal|99}}}}, {{goal|50}}`).map((event) => event.minute), ['10', '50'], `${footnote} nested goal`);
    }
    deepEqual(parseGoalSide('[[Player A]] {{goal|10}}{{cite web|author=[[Player B]]}}, {{goal|50}}').map((event) => [event.player, event.minute]), [['Player A', '10'], ['Player A', '50']]);
    for (const wrapper of ['{{nobr|Juan Pérez}}', '{{small|Juan Pérez}}', '{{Interlanguage link|Juan Pérez|es}}', '{{illm|Juan Pérez|es}}', '{{sort|Perez|Juan Pérez}}', '{{lang|es|Juan Pérez}}']) {
      const event = parseGoalSide(`${wrapper} {{goal|10}}`)[0];
      equal(event?.unattributed, undefined, wrapper);
      equal(event?.display, 'Juan Pérez', wrapper);
    }
    deepEqual(parseGoalSide('{{nobreak|Juan Pérez}} {{goal|10}}'), [{"minute":"10","isPenalty":false,"ownGoal":false,"player":null,"display":null}]);
  });

  test('parseGoalSide rejects goals straddling one linked name and treats HTML entities as text', () => {
    for (const line of [
      '{{Interlanguage link|Juan Pérez|es}} {{goal|10}}, [[Jane Doe]] {{goal|20}}',
      '{{goal|10|[[Player A]]}}, [[Jane Doe]] {{goal|20}}',
    ]) equal(parseGoalSide(line).some((event) => event.unattributed), true, line);
    for (const entity of ['&nbsp;', '&#160;', '&amp;']) {
      deepEqual(parseGoalSide(`[[Player A]]${entity}{{goal|10}}, [[Player B]]${entity}{{goal|20}}`).map((event) => [event.player, event.minute]), [['Player A', '10'], ['Player B', '20']], entity);
    }
  });

  test('parseGoalSide keeps one-player penalty parity and strips references and comments first', () => {
    const penalties = parseGoalSide("Player 10', 20', 30' (pen)");
    deepEqual(penalties.map((event) => [event.minute, event.isPenalty]), [['10', true], ['20', true], ['30', true]]);
    equal(parseGoalSide("[[A]] 10', 20' (pen), [[B]] 30'")[0].unattributed, true);
    const cited = parseGoalSide('{{goal|45+2}} [[Álvaro Negredo|Negredo]]<ref>awarded to [[Diego Perotti]]</ref><!-- [[Another Player]] {{goal|50}} -->');
    deepEqual(cited.map((event) => [event.player, event.minute]), [['Álvaro Negredo', '45+2']]);
    const selfClosing = parseGoalSide("[[A|Scorer]] 12'<ref name=x />");
    deepEqual(selfClosing.map((event) => event.player), ['A']);
  });

  test('parseGoalSide strips self-closing refs before paired refs without swallowing the next scorer', () => {
    const line = `[[Player A]] 10'<ref name="bbc" /> [[Player B]]<ref>Match report</ref> 55'`;
    deepEqual(parseGoalSide(line).map((event) => [event.player, event.minute]), [['Player A', '10'], ['Player B', '55']]);
  });

  test('parseGoalSide keeps repeated links by position but preserves all-same-target one-player entries', () => {
    deepEqual(parseGoalSide("[[Wayne Rooney]] 10', [[Cristiano Ronaldo]] 20', [[Wayne Rooney]] 30'").map((event) => [event.player, event.minute]), [
      ['Wayne Rooney', '10'], ['Cristiano Ronaldo', '20'], ['Wayne Rooney', '30'],
    ]);
    deepEqual(parseGoalSide("[[Wayne Rooney]] 10', [[Wayne Rooney|Rooney]] 30'").map((event) => [event.player, event.minute]), [
      ['Wayne Rooney', '10'], ['Wayne Rooney', '30'],
    ]);
  });

  test('parseGoalSide applies standalone own-goal markers minute-by-minute only to plain text', () => {
    equal(parseGoalSide("[[John Smith]] 45' o.g.")[0].ownGoal, true);
    deepEqual(parseGoalSide("[[John Smith]] 38' o.g., 45' o.g.").map((event) => event.ownGoal), [true, true]);
    deepEqual(parseGoalSide("[[John Smith]] 45' o.g., [[Jane Doe]] 60'").map((event) => [event.player, event.ownGoal]), [['John Smith', true], ['Jane Doe', false]]);
    deepEqual(parseGoalSide("John Smith 45' o.g.").map((event) => [event.player, event.display, event.ownGoal]), [[null, 'John Smith', true]]);
    deepEqual(parseGoalSide("[[John Smith]] 38' (o.g.), 45' (o.g.)").map((event) => event.ownGoal), [true, true]);
    for (const name of ['Ehiogu', 'Hogg']) equal(parseGoalSide(`${name} 10'`)[0].ownGoal, false, name);
    equal(parseGoalSide('[[Alessandro Pierini|Pierini]]{{goal|49}}og')[0].ownGoal, false);
  });

  test('parseGoalSide exposes wrapper links outside goal templates but excludes nested goal-template links', () => {
    equal(parseGoalSide("{{nowrap|[[John Smith]]}} 10' (assist: [[Jane Doe]])").some((event) => event.player === 'Jane Doe'), false);
    deepEqual(parseGoalSide("{{nowrap|[[John Smith]]}} 10', [[Jane Doe]] 20'").map((event) => event.player), ['John Smith', 'Jane Doe']);
    deepEqual(parseGoalSide('{{goal|5|{{small|[[Nathan Tella|Tella]]}}}} [[Patrik Schick|Schick]]').map((event) => event.player), ['Patrik Schick']);
  });

  test('parseGoalSide never treats booked minutes as goals', () => {
    const events = parseGoalSide("[[Player A]] {{booked}} 35', [[Player B]] {{goal|20}}");
    equal(events.some((event) => event.player === 'Player A' && event.minute === '35'), false);
    equal(events.some((event) => event.unattributed), true);
  });

  test('parseGoalSide distinguishes marker pages and namespace prefixes exactly', () => {
    deepEqual(parseGoalSide("[[Filemon Dabo|Dabo]] 10', [[A B|B]] 20'").map((event) => event.player), ['Filemon Dabo', 'A B']);
    for (const line of [
      '[[Dietmar Hamann|Hamann]] ([[Own goal#Association football|o.g.]]) {{goal|44}}',
      '[[Dietmar Hamann|Hamann]] [[Own goal#Association football|(o.g.)]] {{goal|44}}',
      '[[Dietmar Hamann|Hamann]] ([[Own goal (association football)#History|OG]]) {{goal|44}}',
    ]) equal(parseGoalSide(line)[0].ownGoal, true, line);
    for (const page of ['Penalty kick', 'Penalty kick (association football)#Procedure', 'Own goal#Association football']) {
      const event = parseGoalSide(`[[${page}|marker]] {{goal|12}}`)[0];
      equal(event?.player ?? null, null, page);
    }
  });

  test('parseGoalSide rejects every mixed linked/plain multi-name line', () => {
    for (const line of [
      'Gary Sundgren {{goal|59|o.g.}}, Claudio Lopez {{goal|70}}',
      'Jacek Krzynowek {{goal|53}} Andriy Voronin {{goal|90}}',
      "Smith 10', [[A B|B]] 20'",
      "[[A B|B]] 10', Smith 20'",
      '[[A]] {{goal|12}}, [[B]] {{goal|34}}, A {{goal|80}}',
    ]) equal(parseGoalSide(line).some((event) => event.unattributed), true, line);
  });

  test('parseGoalSide enforces the strict multi-player shape without breaking parity lines', () => {
    for (const line of [
      "[[A]] 10', (o.g.) [[B]] 45'",
      '[[A]] {{goal|10}}; {{goal|45}} [[B]]',
      '[[A]], [[B]] {{goal|10||45}}',
      '([[A]]) {{goal|10}}, [[B]] {{goal|20}}',
      '[[A]] {{goal|10}} extra text, [[B]] {{goal|20}}',
      '[[Player A]] {{yel|10}}, {{goal|45}} [[Player B]] {{yel|80}}',
    ]) equal(parseGoalSide(line).some((event) => event.unattributed), true, line);
    deepEqual(parseGoalSide("[[A]] 50', 60', [[B]] 70'").map((event) => [event.player, event.minute]), [['A', '50'], ['A', '60'], ['B', '70']]);
    deepEqual(parseGoalSide("[[A]] 10' br> [[B]] 20'").map((event) => event.player), ['A', 'B']);
    deepEqual(parseGoalSide('[[A]] {{goal|10}}<br/ >{{goal|45}} [[B]]').map((event) => event.player), ['A', 'B']);
    deepEqual(parseGoalSide('{{goal|53}} Eggen').map((event) => [event.display, event.minute]), [['Eggen', '53']]);
    deepEqual(parseGoalSide('{{yel|86}}, {{goal|90}} [[Sergio Ramos|Ramos]]').map((event) => [event.player, event.minute]), [['Sergio Ramos', '90']]);
    deepEqual(parseGoalSide('[[A]] {{yel|45}}, {{goal|55}}').map((event) => [event.player, event.minute]), [['A', '55']]);
    deepEqual(parseGoalSide("[[A]] 50', 60', [[B]] 57'").map((event) => [event.player, event.minute]), [['A', '50'], ['A', '60'], ['B', '57']]);
    deepEqual(parseGoalSide('[[A]] {{goal|14}}, [[B]] {{goal|24|o.g.}}').map((event) => [event.player, event.minute, event.ownGoal]), [['A', '14', false], ['B', '24', true]]);
  });

  test('parseGoalSide judges break-separated entries independently with v1.1.1 parity', () => {
    deepEqual(parseGoalSide("[[Abel Balbo|Balbo]] {{penmiss}} <small>25'</small>"), []);
    deepEqual(parseGoalSide('[[Mauro Bertarelli|Bertarelli]] {{goal|3}}<br>[[Pietro Vierchowod|Vierchowod]] {{sent off|0|70}}<br>[[Roberto Mancini|R. Mancini]] {{penmiss}} <small>76\'</small>').map((event) => [event.player, event.minute]), [['Mauro Bertarelli', '3']]);
    deepEqual(parseGoalSide('Vieri {{goal|21|pen}}<br>(B)').map((event) => [event.display, event.minute, event.isPenalty]), [['Vieri', '21', true]]);
    deepEqual(parseGoalSide('Beto {{yel|17}}<br>Suarez {{sentoff|0|87}} Suarez'), []);
    deepEqual(parseGoalSide('{{goal|10}} [[Ronaldo (Brazilian footballer)|Ronaldo]]  <br>{{goal|33}} [[Luis Enrique]] <br> [[Luis Enrique]]').map((event) => [event.player, event.minute]), [['Ronaldo (Brazilian footballer)', '10'], ['Luis Enrique', '33']]);
    deepEqual(parseGoalSide('[[Francesco Tavano|Tavano]] {{goal|23||49|pen.}} <br /> [[Daniele De Vezze|De Vezze]] {{sent off|0|90}}<sup>[[#notes gs1|1]]</sup>').map((event) => [event.player, event.minute, event.isPenalty]), [['Francesco Tavano', '23', false], ['Francesco Tavano', '49', true]]);
    for (const name of ['Ehiogu', 'Hogg']) equal(parseGoalSide(`${name} 10'`)[0].ownGoal, false, name);
  });

  test('parseGoalSide preserves v1.1.1 single-player names and round 4 exceptions', () => {
    for (const [line, expected] of [
      ['[[Kjetil Rekdal]] (P) {{goal|65}}', ['Kjetil Rekdal', 'Kjetil Rekdal', '65', false, false]],
      ['{{goal|84}} [[Theofanis Gekas]] (P)', ['Theofanis Gekas', 'Theofanis Gekas', '84', false, false]],
      ['[[Alessandro Pierini|Pierini]]{{goal|49}}og', ['Alessandro Pierini', 'Pierini', '49', false, false]],
      ['[[Salvatore Matrecano|Matrecano]]{{goal|40}}og', ['Salvatore Matrecano', 'Matrecano', '40', false, false]],
      ['Guerrero ,, {{goal|8}}', [null, 'Guerrero ,,', '8', false, false]],
      ['P. Ferreira (og) {{goal|45|o.g.}}', [null, 'P. Ferreira (og)', '45', false, true]],
      ['[[\nIan Marshall (English footballer)|Marshall]] {{goal|9}}', [null, 'Ian Marshall (English footballer)|Marshall]]', '9', false, false]],
      ['[[Alessio [[AS Roma|Roma]]gnoli|[[AS Roma|Roma]]gnoli]] {{goal|58}}', ['Alessio [[AS Roma', 'Roma', '58', false, false]],
    ]) {
      const event = parseGoalSide(line)[0];
      deepEqual([event?.player ?? null, event?.display ?? null, event?.minute, event?.isPenalty, event?.ownGoal], expected, line);
    }
    deepEqual(parseGoalSide('{{goal|5|{{small|[[Nathan Tella|Tella]]}}}} [[Patrik Schick|Schick]]').map((event) => [event.player, event.minute]), [['Patrik Schick', '5']]);
  });

  test('parseGoalSide keeps exactly the required cached-page rejects', () => {
    for (const line of [
      "[[Ian Taylor (footballer, born 1968)|Taylor]] 1', [[Savo Milošević|Milošević]] (pen) 14', 35'",
      "[[Julian Joachim|Joachim]] 12', [[Gary Charles|Charles]] 62', [[Dwight Yorke|Yorke]] (pen) 72', 81'",
      'Gary Sundgren {{goal|59|o.g.}}, Claudio Lopez {{goal|70}}',
      'Jacek Krzynowek {{goal|53}} Andriy Voronin {{goal|90}}',
      "{{inj}} 53' [[Ferrara]] [[Alessandro Del Piero|Del Piero]] {{goal|81}}",
      '{{yel|66}} Figo {{goal|68}}[[Guillermo Amor|Amor]]',
    ]) equal(parseGoalSide(line).some((event) => event.unattributed), true, line);
  });

  test('Villa wikitable fallback is all-or-nothing for wrong, duplicate, and missing fixtures', () => {
    const fixture = villaFixture();
    const pass = villaTableDates(fixture.article, fixture);
    equal(pass.ok, true); equal(pass.dates.size, 38);
    const wrong = villaTableDates(fixture.article.replace('| 2–1', '| 9–1'), fixture);
    equal(wrong.ok, false); equal(wrong.dates.size, 0);
    const duplicateRows = [...fixture.rows]; duplicateRows[37] = duplicateRows[0];
    const duplicateArticle = `==Premier League==\n{| class="wikitable"\n! Date !! Opponent !! H/A !! Result\n${duplicateRows.map((row) => `|-\n${row}`).join('\n')}\n|}`;
    const duplicate = villaTableDates(duplicateArticle, fixture);
    equal(duplicate.ok, false); equal(duplicate.dates.size, 0);
    const missingArticle = `==Premier League==\n{| class="wikitable"\n! Date !! Opponent !! H/A !! Result\n${fixture.rows.slice(0, -1).map((row) => `|-\n${row}`).join('\n')}\n|}`;
    const missing = villaTableDates(missingArticle, fixture);
    equal(missing.ok, false); equal(missing.dates.size, 0);
    const noVenue = villaTableDates(fixture.article.replace('!! H/A ', ''), fixture);
    equal(noVenue.ok, false); equal(noVenue.dates.size, 0);
    for (const dash of ['–', '—', '−', '-']) {
      const postponed = fixture.article.replace('| 1 August 2008\n| [[Club 1 F.C.]]', `| 31 July 2008\n| [[Club 1 F.C.]]\n| H\n| P${dash}P\n|-\n| 1 August 2008\n| [[Club 1 F.C.]]`);
      equal(villaTableDates(postponed, fixture).ok, true, dash);
    }
  });

  test('attachScorers rejects an unattributed side even when its event count equals a 1-0 score', async () => {
    const fixture = scorerFixture();
    await attachFixture(fixture, { [fixture.titles.home]: scorerArticle('[[One]] {{goal|10}} {{goal|20}} (OG)') });
    equal(fixture.season.matches[0].scorers, undefined);
  });

  test('attachScorers does not reconcile an unattributed zero-score side as an empty list', async () => {
    const fixture = scorerFixture();
    await attachFixture(fixture, { [fixture.titles.home]: scorerArticle('[[Valid Scorer]] {{goal|10}}', '[[One]] {{goal|10}} {{goal|20}} (OG)') });
    equal(fixture.season.matches[0].scorers, undefined);
  });

  test('attachScorers rejects an unattributed away side from the away article when its event count equals a 0-1 score', async () => {
    const fixture = scorerFixture(0, 1);
    await attachFixture(fixture, { [fixture.titles.away]: scorerArticle('', '{{goal|10}} [[One]] [[Two]]', '0–1') });
    equal(fixture.season.matches[0].scorers, undefined);
  });

  test('attachScorers does not reconcile an unattributed away side from the away article as an empty list', async () => {
    const fixture = scorerFixture();
    await attachFixture(fixture, { [fixture.titles.away]: scorerArticle('[[Valid Scorer]] {{goal|10}}', '[[One]] {{goal|10}} {{goal|20}} (OG)') });
    equal(fixture.season.matches[0].scorers, undefined);
  });

  test("attachScorers uses the other club's valid reading when one page is unattributed", async () => {
    const fixture = scorerFixture();
    await attachFixture(fixture, {
      [fixture.titles.home]: scorerArticle('[[One]] {{goal|10}} {{goal|20}} (OG)'),
      [fixture.titles.away]: scorerArticle('[[Valid Scorer]] {{goal|10}}'),
    });
    deepEqual(fixture.season.matches[0].scorers, { home: [{ player: 'Q10', display: 'Valid Scorer', minute: '10' }], away: [] });
  });

  test('attachScorers Villa fallback fills only missing dates and never creates scorers', async () => {
    const fixture = villaFixture();
    const first = fixture.season.matches[0]; const second = fixture.season.matches[1];
    const article = fixture.article.replace('==Premier League==', `==Premier League==\n{{football box\n|team1=[[Aston Villa F.C.]]\n|team2=[[Club 1 F.C.]]\n|score=2–1\n|date=3 August 2008\n}}`);
    await attachFixture(fixture, { '2008–09 Aston Villa F.C. season': article });
    equal(first.date, '2008-08-03');
    equal(second.date, '2008-08-02');
    equal(fixture.season.matches.some((match) => match.scorers != null), false);
  });

  test('attachScorers permits a clean 0-0 reading before the Villa empty-list finalizer', async () => {
    const fixture = villaEmptyFixture();
    const otherTitle = '2008–09 Club 1 F.C. season';
    const article = scorerArticle('', '', '0–0').replaceAll('Home F.C.', 'Aston Villa F.C.').replaceAll('Away F.C.', 'Club 1 F.C.');
    const coverage = await attachFixture(fixture, { '2008–09 Aston Villa F.C. season': fixture.article, [otherTitle]: article });
    applyVillaEmptyScorers({ season: fixture.season, villaTable: coverage.villaTable, blockedFootballBoxes: coverage.blockedFootballBoxes });
    deepEqual(fixture.target.scorers, { home: [], away: [] });
  });

  test('attachScorers blocks Villa empty lists for attributed and unattributed football-box readings', async () => {
    for (const goals of ['[[Wayne Rooney]] {{goal|89}}', '{{goal|10}} [[One]] [[Two]]']) {
      const fixture = villaEmptyFixture();
      const otherTitle = '2008–09 Club 1 F.C. season';
      const article = scorerArticle(goals, '', '0–0').replaceAll('Home F.C.', 'Aston Villa F.C.').replaceAll('Away F.C.', 'Club 1 F.C.');
      const coverage = await attachFixture(fixture, { '2008–09 Aston Villa F.C. season': fixture.article, [otherTitle]: article });
      equal(coverage.blockedFootballBoxes.has(fixture.target.key), true, goals);
      applyVillaEmptyScorers({ season: fixture.season, villaTable: coverage.villaTable, blockedFootballBoxes: coverage.blockedFootballBoxes });
      equal(fixture.target.scorers, undefined, goals);
    }
  });

  test('Villa empty scorer finalizer adds only the five approved numeric played 0-0 home fixtures', () => {
    const fixture = villaEmptyFixture();
    const table = villaTableDates(fixture.article, fixture);
    const unlisted = fixture.season.matches.find((match) => match.home === 'Q18711' && match !== fixture.target);
    unlisted.homeGoals = 0; unlisted.awayGoals = 0;
    table.zeroDraws.add(unlisted.key);
    const result = applyVillaEmptyScorers({ season: fixture.season, villaTable: table });
    deepEqual(result.added, [fixture.target.key]);
    deepEqual(fixture.target.scorers, { home: [], away: [] });
    equal(unlisted.scorers, undefined);
  });

  test('Villa empty scorer finalizer enforces every match and source gate', () => {
    const run = (mutateMatch = () => {}, mutateContext = () => {}) => {
      const fixture = villaEmptyFixture();
      let table = villaTableDates(fixture.article, fixture);
      const context = { season: fixture.season, villaTable: table, blockedFootballBoxes: new Set(), openLigaMatchKeys: new Set() };
      mutateMatch(fixture.target, fixture);
      mutateContext(context, fixture);
      const before = fixture.target.scorers;
      const result = applyVillaEmptyScorers(context);
      equal(fixture.target.scorers, before, result.skipped.map((item) => item.reason).join('; '));
    };
    for (const value of [null, undefined]) run((match) => { match.homeGoals = value; });
    for (const [home, away] of [[1, 0], [0, 1]]) run((match) => { match.homeGoals = home; match.awayGoals = away; });
    for (const status of ['awarded', 'double-defeat', 'abandoned', undefined]) run((match) => { match.status = status; });
    for (const field of ['winner', 'pitchScore', 'decidedBy', 'unreconciled', 'correctedFrom']) run((match) => { match[field] = field === 'unreconciled' ? true : 'reviewed'; });
    for (const scorers of [{ home: [], away: [] }, { home: [{ minute: '1' }], away: [] }]) {
      const fixture = villaEmptyFixture(); const original = scorers; fixture.target.scorers = original;
      applyVillaEmptyScorers({ season: fixture.season, villaTable: villaTableDates(fixture.article, fixture) });
      equal(fixture.target.scorers, original, 'existing scorer object changed');
    }
    run(() => {}, (context, fixture) => context.blockedFootballBoxes.add(fixture.target.key));
    run(() => {}, (context, fixture) => context.blockedFootballBoxes.add(fixture.target.key)); // conflicting reading uses the same refusal set
    run(() => {}, (context, fixture) => context.openLigaMatchKeys.add(fixture.target.key));
    run((match) => { [match.home, match.away] = [match.away, match.home]; });
    run(() => {}, (context) => { context.season.id = 'en-2009'; context.villaTable = { ...context.villaTable, seasonId: 'en-2009' }; });
    run(() => {}, (context) => { context.villaTable = { ...context.villaTable, seasonId: 'en-2010' }; });
    run(() => {}, (context) => { context.villaTable = { ...context.villaTable, ok: false, reason: '38-match check failed' }; });
    run(() => {}, (context) => { context.villaTable = { ...context.villaTable, zeroDraws: new Set() }; });
  });

  test('Villa empty scorer finalizer requires the exact complete 38-match Villa table', () => {
    const check = (article, fixture) => {
      const table = villaTableDates(article, fixture);
      applyVillaEmptyScorers({ season: fixture.season, villaTable: table });
      equal(fixture.target.scorers, undefined, table.reason ?? 'unexpected addition');
    };
    {
      const fixture = villaEmptyFixture(); check(fixture.article.replace('| 0–0', '| 1–0'), fixture);
    }
    {
      const fixture = villaEmptyFixture(); check(fixture.article.replace(/\|-\n\| 1 August 2008[\s\S]*?(?=\n\|-)/, ''), fixture);
    }
    {
      const fixture = villaEmptyFixture(); const rows = [...fixture.rows]; rows[1] = rows[0];
      check(`==Premier League==\n{| class="wikitable"\n! Date !! Opponent !! H/A !! Result\n${rows.map((row) => `|-\n${row}`).join('\n')}\n|}`, fixture);
    }
    {
      const fixture = villaEmptyFixture(); check(fixture.article.replace('| 0–0', '| P–P'), fixture);
    }
    {
      const fixture = villaEmptyFixture(); check(fixture.article.replace('| 0–0', '| 0–1'), fixture);
    }
  });

  test('Villa goalscorer cells are ignored and never copied into the approved empty list', () => {
    const fixture = villaEmptyFixture();
    const article = fixture.article.replace('!! Result', '!! Result !! Goalscorer').replace('| 0–0', '| 0–0\n| [[Player A]] {{goal|10}}');
    applyVillaEmptyScorers({ season: fixture.season, villaTable: villaTableDates(article, fixture) });
    deepEqual(fixture.target.scorers, { home: [], away: [] });
  });
}
