import { throws } from 'node:assert/strict';
import { applyReviewedCorrection, IN_PROGRESS_START_YEAR, parseSeason } from '../tools/lib/core-data.mjs';
import { parseRenderedStandings } from '../tools/lib/rendered-standings.mjs';

const context = `de-${IN_PROGRESS_START_YEAR}`;
const headers = ['Pos', 'Team', 'Pld', 'W', 'D', 'L', 'GF', 'GA', 'GD', 'Pts'];
const clubTitle = (index) => `Fixture Club ${index + 1}`;

function standings(positions, stats = []) {
  const rows = positions.map((position, index) => {
    const title = clubTitle(index);
    const { w = 1, d = 0, l = 2, gf = 4, ga = 3 } = stats[index] ?? {};
    const cells = [position, `<a title="${title}" href="/wiki/Fixture_${index + 1}">${title}</a>`,
      w + d + l, w, d, l, gf, ga, gf - ga, 3 * w + d];
    return `<tr>${cells.map((cell) => `<td>${cell}</td>`).join('')}</tr>`;
  });
  return `<table class="wikitable"><tr>${headers.map((header) => `<th>${header}</th>`).join('')}</tr>${rows.join('')}</table>`;
}

function seasonFixture(year = IN_PROGRESS_START_YEAR) {
  const positions = [1, 2, 2, 4];
  const metadata = new Map(positions.map((_, index) => {
    const title = clubTitle(index);
    return [title, { title, wikibaseItem: `Q${index + 1}` }];
  }));
  const sources = [{ content: `{{#invoke:Sports table|main|team_order=A,B,C,D
|name_A=[[Fixture Club 1]]|name_B=[[Fixture Club 2]]|name_C=[[Fixture Club 3]]|name_D=[[Fixture Club 4]]
|result2=SlotB|result3=SlotC|result4=SlotD|text_SlotC=Third row label|match_A_B=
}}` }];
  return parseSeason({
    league: 'de', year, sources, metadata,
    renderedStandings: standings(positions, [{ w: 3, l: 0 }, {}, {}, { w: 0, l: 3 }]),
  });
}

function correctRows(season, ...actions) {
  applyReviewedCorrection(season, { status: 'reviewed', actions }, { strictExact: false });
}

export function register(test, equal, deepEqual) {
  for (const [name, positions, stats] of [
    ['two-way tie', [1, 2, 2, 4], [{}, {}, { w: 0, d: 3, l: 0 }]],
    ['three-way tie', [1, 2, 2, 2, 5]],
    ['tie at the top', [1, 1, 3]],
    ['tie at the bottom', [1, 2, 2]],
  ]) {
    test(`rendered standings preserve source order for a ${name}`, () => {
      const rows = parseRenderedStandings(standings(positions, stats), { context, allowTies: true });
      deepEqual(rows.map((row) => [row.position, row.teamTitle]), positions.map((position, index) => [position, clubTitle(index)]));
    });
  }

  for (const [name, positions, index, message, stats] of [
    ['a gap', [1, 3], 1, 'expected position 2'],
    ['wrong order', [2, 1], 0, 'expected position 1'],
    ['a non-adjacent repeat', [1, 2, 1], 2, 'non-adjacent'],
    ['a missing skip after a tie', [1, 2, 2, 3], 3, 'expected position 4'],
    ['different points', [1, 1], 1, 'different points', [{}, { w: 2, l: 1 }]],
    ['different goal difference', [1, 1], 1, 'different points, goal difference', [{}, { ga: 4 }]],
    ['different goals scored', [1, 1], 1, 'different points, goal difference, or goals scored', [{}, { gf: 5, ga: 4 }]],
  ]) {
    test(`rendered standings reject ${name}`, () => {
      throws(() => parseRenderedStandings(standings(positions, stats), { context, allowTies: true }), {
        message: new RegExp(`${context} ${clubTitle(index)}: position ${positions[index]} .*${message}`),
      });
    });
  }

  test('shared places require parser opt-in and are rejected in a finished season', () => {
    throws(() => parseRenderedStandings(standings([1, 1]), { context }), {
      message: `${context} Fixture Club 2: position 1 is repeated; shared positions are disabled`,
    });
    const year = IN_PROGRESS_START_YEAR - 1;
    throws(() => seasonFixture(year), {
      message: `de-${year} Fixture Club 3: position 2 is repeated; shared positions are disabled`,
    });
  });

  test('numbered result labels follow row order through a shared position', () => {
    deepEqual(seasonFixture().table.map(({ club, position, result }) => [club, position, result]), [
      ['Q1', 1, null], ['Q2', 2, 'SlotB'], ['Q3', 2, 'Third row label'], ['Q4', 4, 'SlotD'],
    ]);
  });

  test('corrected rows must still match their shared-position neighbors', () => {
    const correct = (club, to) => ({ type: 'correct-table-row', club, to });
    const stats = { w: 1, d: 0, l: 2, gf: 5, ga: 4 };
    const season = seasonFixture();
    correctRows(season, correct('Q2', stats), correct('Q3', stats));
    equal(season.table[2].gf, 5);
    for (const to of [stats, { ...stats, w: 2, l: 1, gf: 4, ga: 3 }]) {
      throws(() => correctRows(seasonFixture(), correct('Q3', to)), {
        message: `${context} Q3: corrected statistics contradict shared position 2`,
      });
    }
    throws(() => correctRows(seasonFixture(), correct('Q4', { ...stats, w: 2, l: 1 })), {
      message: `${context} Q4: corrected points 6 contradict position 4`,
    });
  });

  test('keep-tied-order preserves rendered order within a shared place', () => {
    const season = seasonFixture();
    correctRows(season, { type: 'keep-tied-order', order: ['Q3', 'Q2'], sourceOrder: ['Q2', 'Q3'], evidence: 'Fixture review' });
    deepEqual(season.table.map(({ club, position, result }) => [club, position, result]), [
      ['Q1', 1, null], ['Q3', 2, 'SlotB'], ['Q2', 2, 'Third row label'], ['Q4', 4, 'SlotD'],
    ]);
    Object.assign(season.table[3], { points: 3, w: 1, l: 2, gf: 2 });
    throws(() => correctRows(season, {
      type: 'keep-tied-order', order: ['Q4', 'Q2'], sourceOrder: ['Q2', 'Q4'], evidence: 'Fixture review',
    }), { message: `${context}: keep-tied-order would split a shared position` });
  });
}
