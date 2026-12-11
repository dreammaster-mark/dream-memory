/**
 * Yahtzee score-berekening (standaard Hasbro-regels).
 * Exporteert naar window.YahtzeeScores (browser) en module.exports (Node-tests).
 */
(() => {
  "use strict";

  const UPPER_KEYS = ["ones", "twos", "threes", "fours", "fives", "sixes"];
  const LOWER_KEYS = [
    "threeKind",
    "fourKind",
    "fullHouse",
    "smallStraight",
    "largeStraight",
    "yahtzee",
    "chance",
  ];
  const ALL_KEYS = [...UPPER_KEYS, ...LOWER_KEYS];
  const UPPER_BONUS = 35;
  const UPPER_BONUS_THRESHOLD = 63;
  const YAHTZEE_SCORE = 50;
  const YAHTZEE_BONUS = 100;
  const FULL_HOUSE = 25;
  const SMALL_STRAIGHT = 30;
  const LARGE_STRAIGHT = 40;

  const CATEGORY_LABELS_NL = {
    ones: "Enen",
    twos: "Tweeën",
    threes: "Drieën",
    fours: "Vieren",
    fives: "Vijven",
    sixes: "Zessen",
    threeKind: "3 gelijke",
    fourKind: "4 gelijke",
    fullHouse: "Full house",
    smallStraight: "Kleine straat",
    largeStraight: "Grote straat",
    yahtzee: "Yahtzee",
    chance: "Chance",
  };

  function countsOf(dice) {
    const c = [0, 0, 0, 0, 0, 0, 0];
    for (const d of dice) {
      const n = Number(d);
      if (n >= 1 && n <= 6) c[n] += 1;
    }
    return c;
  }

  function sumDice(dice) {
    return dice.reduce((a, b) => a + Number(b), 0);
  }

  function hasNOfAKind(counts, n) {
    return counts.some((c, i) => i > 0 && c >= n);
  }

  function isFullHouse(counts) {
    const vals = counts.slice(1).filter((c) => c > 0).sort((a, b) => a - b);
    return (
      (vals.length === 2 && vals[0] === 2 && vals[1] === 3) ||
      vals.some((c) => c === 5)
    );
  }

  function longestStraight(counts) {
    let best = 0;
    let run = 0;
    for (let face = 1; face <= 6; face++) {
      if (counts[face] > 0) {
        run += 1;
        if (run > best) best = run;
      } else {
        run = 0;
      }
    }
    return best;
  }

  function isYahtzee(dice) {
    const c = countsOf(dice);
    return hasNOfAKind(c, 5);
  }

  /**
   * Score voor één categorie zonder joker-regels.
   * @param {number[]} dice
   * @param {string} key
   * @returns {number}
   */
  function scoreCategory(dice, key) {
    const c = countsOf(dice);
    const sum = sumDice(dice);
    switch (key) {
      case "ones":
        return c[1] * 1;
      case "twos":
        return c[2] * 2;
      case "threes":
        return c[3] * 3;
      case "fours":
        return c[4] * 4;
      case "fives":
        return c[5] * 5;
      case "sixes":
        return c[6] * 6;
      case "threeKind":
        return hasNOfAKind(c, 3) ? sum : 0;
      case "fourKind":
        return hasNOfAKind(c, 4) ? sum : 0;
      case "fullHouse":
        return isFullHouse(c) ? FULL_HOUSE : 0;
      case "smallStraight":
        return longestStraight(c) >= 4 ? SMALL_STRAIGHT : 0;
      case "largeStraight":
        return longestStraight(c) >= 5 ? LARGE_STRAIGHT : 0;
      case "yahtzee":
        return hasNOfAKind(c, 5) ? YAHTZEE_SCORE : 0;
      case "chance":
        return sum;
      default:
        return 0;
    }
  }

  /**
   * Leeg scoreblad voor één speler.
   * scores[key] = number | null (null = nog niet ingevuld)
   */
  function emptySheet() {
    /** @type {Record<string, number|null>} */
    const scores = {};
    for (const k of ALL_KEYS) scores[k] = null;
    return {
      scores,
      yahtzeeBonuses: 0,
    };
  }

  function upperSubtotal(sheet) {
    let t = 0;
    for (const k of UPPER_KEYS) {
      const v = sheet.scores[k];
      if (typeof v === "number") t += v;
    }
    return t;
  }

  function upperBonus(sheet) {
    return upperSubtotal(sheet) >= UPPER_BONUS_THRESHOLD ? UPPER_BONUS : 0;
  }

  function lowerSubtotal(sheet) {
    let t = 0;
    for (const k of LOWER_KEYS) {
      const v = sheet.scores[k];
      if (typeof v === "number") t += v;
    }
    return t;
  }

  function yahtzeeBonusPoints(sheet) {
    return (sheet.yahtzeeBonuses || 0) * YAHTZEE_BONUS;
  }

  function grandTotal(sheet) {
    return upperSubtotal(sheet) + upperBonus(sheet) + lowerSubtotal(sheet) + yahtzeeBonusPoints(sheet);
  }

  function openCategories(sheet) {
    return ALL_KEYS.filter((k) => sheet.scores[k] === null);
  }

  function isComplete(sheet) {
    return openCategories(sheet).length === 0;
  }

  /**
   * Joker / yahtzee-bonus volgens veelgebruikte standaardregels:
   * - Extra yahtzee terwijl Yahtzee-vak = 50 → +100 bonus.
   * - Extra yahtzee terwijl Yahtzee-vak = 0 (geschrapt) → geen bonus.
   * - Joker: als het bijbehorende bovenste vak open is, moet je dat vullen
   *   (som van die ogen). Anders mag je een onderste vak vullen; full house /
   *   straten scoren hun vaste waarde als joker.
   * - Als Yahtzee-vak nog open is bij een yahtzee-worp: vul Yahtzee (50).
   *
   * @returns {{ value: number, forced?: string|null, joker: boolean, bonusEligible: boolean }}
   */
  function proposedScore(dice, sheet, key) {
    const open = sheet.scores[key] === null;
    if (!open) {
      return { value: 0, forced: null, joker: false, bonusEligible: false };
    }

    const yahtzeeRoll = isYahtzee(dice);
    const yahtzeeBox = sheet.scores.yahtzee;
    const bonusEligible = yahtzeeRoll && yahtzeeBox === YAHTZEE_SCORE;
    const jokerActive = yahtzeeRoll && yahtzeeBox !== null;

    if (!jokerActive) {
      return {
        value: scoreCategory(dice, key),
        forced: null,
        joker: false,
        bonusEligible,
      };
    }

    // Joker-pad: forceer bovenste vak van de yahtzee-ogen indien open
    const face = Number(dice[0]);
    const faceKey = UPPER_KEYS[face - 1];
    const faceOpen = sheet.scores[faceKey] === null;

    if (faceOpen) {
      const forcedOnly = key === faceKey;
      return {
        value: forcedOnly ? face * 5 : 0,
        forced: faceKey,
        joker: true,
        bonusEligible,
      };
    }

    // Onderste sectie als joker: vaste scores voor FH/straten/yahtzee-vak al gevuld
    if (UPPER_KEYS.includes(key)) {
      return {
        value: scoreCategory(dice, key),
        forced: null,
        joker: true,
        bonusEligible,
      };
    }

    if (key === "fullHouse") return { value: FULL_HOUSE, forced: null, joker: true, bonusEligible };
    if (key === "smallStraight") return { value: SMALL_STRAIGHT, forced: null, joker: true, bonusEligible };
    if (key === "largeStraight") return { value: LARGE_STRAIGHT, forced: null, joker: true, bonusEligible };
    if (key === "threeKind" || key === "fourKind" || key === "chance") {
      return { value: sumDice(dice), forced: null, joker: true, bonusEligible };
    }
    if (key === "yahtzee") {
      // Vak al gevuld in joker-pad
      return { value: 0, forced: null, joker: true, bonusEligible };
    }
    return { value: scoreCategory(dice, key), forced: null, joker: true, bonusEligible };
  }

  /**
   * Alle voorstellen voor open vakjes (0 = schrappen toegestaan).
   * @returns {Record<string, number>}
   */
  function proposals(dice, sheet) {
    /** @type {Record<string, number>} */
    const out = {};
    const open = openCategories(sheet);
    let forced = null;
    if (isYahtzee(dice) && sheet.scores.yahtzee !== null) {
      const face = Number(dice[0]);
      const faceKey = UPPER_KEYS[face - 1];
      if (sheet.scores[faceKey] === null) forced = faceKey;
    }
    for (const key of open) {
      if (forced && key !== forced) {
        out[key] = 0;
        continue;
      }
      out[key] = proposedScore(dice, sheet, key).value;
    }
    return out;
  }

  /**
   * Vul een vak in. Geeft bijgewerkt sheet terug (kopie).
   * @returns {{ sheet: object, scored: number, bonusAdded: number, error?: string }}
   */
  function fillCategory(dice, sheet, key) {
    if (!ALL_KEYS.includes(key)) {
      return { sheet, scored: 0, bonusAdded: 0, error: "Onbekende categorie" };
    }
    if (sheet.scores[key] !== null) {
      return { sheet, scored: 0, bonusAdded: 0, error: "Vak al ingevuld" };
    }
    const prop = proposedScore(dice, sheet, key);
    if (prop.forced && key !== prop.forced) {
      return {
        sheet,
        scored: 0,
        bonusAdded: 0,
        error: `Joker: vul eerst ${CATEGORY_LABELS_NL[prop.forced]} in`,
      };
    }
    const next = {
      scores: { ...sheet.scores, [key]: prop.value },
      yahtzeeBonuses: sheet.yahtzeeBonuses || 0,
    };
    let bonusAdded = 0;
    if (prop.bonusEligible) {
      next.yahtzeeBonuses += 1;
      bonusAdded = YAHTZEE_BONUS;
    }
    return { sheet: next, scored: prop.value, bonusAdded };
  }

  const api = {
    UPPER_KEYS,
    LOWER_KEYS,
    ALL_KEYS,
    UPPER_BONUS,
    UPPER_BONUS_THRESHOLD,
    YAHTZEE_SCORE,
    YAHTZEE_BONUS,
    CATEGORY_LABELS_NL,
    countsOf,
    sumDice,
    isYahtzee,
    scoreCategory,
    emptySheet,
    upperSubtotal,
    upperBonus,
    lowerSubtotal,
    yahtzeeBonusPoints,
    grandTotal,
    openCategories,
    isComplete,
    proposedScore,
    proposals,
    fillCategory,
  };

  if (typeof window !== "undefined") {
    window.YahtzeeScores = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
