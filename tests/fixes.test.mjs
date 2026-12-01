import { applyReviewedCorrection } from '../tools/lib/core-data.mjs';
import { parseGoalSide } from '../tools/lib/scorers.mjs';
import { attachScorers, villaTableDates } from '../tools/lib/build-scorers.mjs';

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
    ]) equal(parseGoalSide(line).some((event) => event.unattributed), true, line);
    deepEqual(parseGoalSide("[[A]] 50', 60', [[B]] 70'").map((event) => [event.player, event.minute]), [['A', '50'], ['A', '60'], ['B', '70']]);
    deepEqual(parseGoalSide("[[A]] 10' br> [[B]] 20'").map((event) => event.player), ['A', 'B']);
    deepEqual(parseGoalSide('[[A]] {{goal|10}}<br/ >{{goal|45}} [[B]]').map((event) => event.player), ['A', 'B']);
    deepEqual(parseGoalSide('{{goal|53}} Eggen').map((event) => [event.display, event.minute]), [['Eggen', '53']]);
    deepEqual(parseGoalSide('{{yel|86}}, {{goal|90}} [[Sergio Ramos|Ramos]]').map((event) => [event.player, event.minute]), [['Sergio Ramos', '90']]);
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
}
