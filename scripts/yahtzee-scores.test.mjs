/**
 * Unit tests for Yahtzee score calculation (alle categorieën, bonus, straten, yahtzee-bonus).
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const S = require(join(__dirname, "../yahtzee/scores.js"));

function sheetWith(partial) {
  const sh = S.emptySheet();
  for (const [k, v] of Object.entries(partial.scores || {})) sh.scores[k] = v;
  sh.yahtzeeBonuses = partial.yahtzeeBonuses || 0;
  return sh;
}

function run() {
  assert.equal(S.scoreCategory([1, 1, 1, 2, 3], "ones"), 3);
  assert.equal(S.scoreCategory([2, 2, 2, 2, 5], "twos"), 8);
  assert.equal(S.scoreCategory([3, 3, 3, 3, 3], "threes"), 15);
  assert.equal(S.scoreCategory([4, 1, 4, 2, 4], "fours"), 12);
  assert.equal(S.scoreCategory([5, 5, 1, 2, 3], "fives"), 10);
  assert.equal(S.scoreCategory([6, 6, 6, 6, 1], "sixes"), 24);

  assert.equal(S.scoreCategory([2, 2, 2, 5, 6], "threeKind"), 17);
  assert.equal(S.scoreCategory([2, 2, 3, 5, 6], "threeKind"), 0);
  assert.equal(S.scoreCategory([4, 4, 4, 4, 1], "fourKind"), 17);
  assert.equal(S.scoreCategory([4, 4, 4, 2, 1], "fourKind"), 0);

  assert.equal(S.scoreCategory([2, 2, 3, 3, 3], "fullHouse"), 25);
  assert.equal(S.scoreCategory([5, 5, 5, 5, 5], "fullHouse"), 25);
  assert.equal(S.scoreCategory([2, 2, 2, 2, 3], "fullHouse"), 0);

  assert.equal(S.scoreCategory([1, 2, 3, 4, 6], "smallStraight"), 30);
  assert.equal(S.scoreCategory([1, 2, 3, 5, 6], "smallStraight"), 0);
  assert.equal(S.scoreCategory([2, 3, 4, 5, 6], "largeStraight"), 40);
  assert.equal(S.scoreCategory([1, 2, 3, 4, 5], "largeStraight"), 40);
  assert.equal(S.scoreCategory([1, 2, 3, 4, 6], "largeStraight"), 0);

  assert.equal(S.scoreCategory([6, 6, 6, 6, 6], "yahtzee"), 50);
  assert.equal(S.scoreCategory([6, 6, 6, 6, 5], "yahtzee"), 0);
  assert.equal(S.scoreCategory([1, 2, 3, 4, 6], "chance"), 16);

  const upperOk = sheetWith({
    scores: { ones: 3, twos: 6, threes: 9, fours: 12, fives: 15, sixes: 18 },
  });
  assert.equal(S.upperSubtotal(upperOk), 63);
  assert.equal(S.upperBonus(upperOk), 35);

  const upperLow = sheetWith({ scores: { ones: 3, twos: 6, threes: 9, fours: 12, fives: 15, sixes: 12 } });
  assert.equal(S.upperSubtotal(upperLow), 57);
  assert.equal(S.upperBonus(upperLow), 0);

  // Eerste yahtzee
  let sh = S.emptySheet();
  let r = S.fillCategory([4, 4, 4, 4, 4], sh, "yahtzee");
  assert.equal(r.scored, 50);
  assert.equal(r.bonusAdded, 0);
  sh = r.sheet;

  // Tweede yahtzee → bonus 100 + joker forceert vieren
  r = S.fillCategory([4, 4, 4, 4, 4], sh, "fours");
  assert.equal(r.scored, 20);
  assert.equal(r.bonusAdded, 100);
  sh = r.sheet;
  assert.equal(sh.yahtzeeBonuses, 1);
  assert.equal(S.yahtzeeBonusPoints(sh), 100);

  // Joker verplicht bovenste vak als open
  sh = sheetWith({ scores: { yahtzee: 50, fours: null } });
  const props = S.proposals([4, 4, 4, 4, 4], sh);
  assert.equal(props.fours, 20);
  assert.ok(!("chance" in props) || props.chance === 0 || props.fours === 20);
  // Alleen fours mag (forced)
  for (const [k, v] of Object.entries(props)) {
    if (k !== "fours") assert.equal(v, 0, `forced joker blocks ${k}`);
  }

  // Joker full house vaste 25 als bovenste gesloten
  sh = sheetWith({
    scores: {
      yahtzee: 50,
      ones: 0,
      twos: 0,
      threes: 0,
      fours: 0,
      fives: 0,
      sixes: 0,
      fullHouse: null,
    },
  });
  r = S.fillCategory([3, 3, 3, 3, 3], sh, "fullHouse");
  assert.equal(r.scored, 25);
  assert.equal(r.bonusAdded, 100);

  // Geschrapte yahtzee: geen bonus
  sh = sheetWith({ scores: { yahtzee: 0, sixes: null } });
  r = S.fillCategory([6, 6, 6, 6, 6], sh, "sixes");
  assert.equal(r.bonusAdded, 0);
  assert.equal(r.scored, 30);

  // Schrappen (0) toegestaan
  sh = S.emptySheet();
  r = S.fillCategory([1, 2, 3, 4, 5], sh, "yahtzee");
  assert.equal(r.scored, 0);

  // Grand total
  sh = sheetWith({
    scores: {
      ones: 3,
      twos: 6,
      threes: 9,
      fours: 12,
      fives: 15,
      sixes: 18,
      threeKind: 20,
      fourKind: 0,
      fullHouse: 25,
      smallStraight: 30,
      largeStraight: 40,
      yahtzee: 50,
      chance: 20,
    },
    yahtzeeBonuses: 1,
  });
  assert.equal(S.upperSubtotal(sh), 63);
  assert.equal(S.upperBonus(sh), 35);
  assert.equal(S.lowerSubtotal(sh), 185);
  assert.equal(S.yahtzeeBonusPoints(sh), 100);
  assert.equal(S.grandTotal(sh), 63 + 35 + 185 + 100);

  assert.equal(S.isComplete(sh), true);
  assert.equal(S.openCategories(S.emptySheet()).length, 13);

  console.log("yahtzee-scores.test.mjs: OK");
}

run();
