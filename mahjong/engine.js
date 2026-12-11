/**
 * Mahjong Solitaire — kernlogica (tegels, layouts, vrije tegels, oplosbare deal).
 * Browser: window.MahjongEngine — Node: module.exports.
 */
(() => {
  "use strict";

  /** @typedef {{ id: string, suit: string, value: number|string, matchGroup: string, label: string, symbol: string, color: string }} TileType */
  /** @typedef {{ x: number, y: number, z: number }} Slot */
  /** @typedef {{ slotIndex: number, typeId: string, removed: boolean }} BoardTile */

  /** Nieuwe ids (2026.0003): oude turtle/pyramid/dragon/cross blijven in top10-bins maar niet in menu. */
  const LAYOUT_IDS = ["schildpad", "piramide", "draak", "kruis", "oefening"];

  const LAYOUT_LABELS_NL = {
    schildpad: "Schildpad",
    piramide: "Piramide",
    draak: "Draak",
    kruis: "Kruis",
    oefening: "Oefening",
  };

  /** Standaard speelbare indelingen (oefening is voor tests / ?layout=oefening). */
  const MENU_LAYOUTS = ["schildpad", "piramide", "draak", "kruis"];

  /** Max grondvlak (x×y) en max laag-index (z=0..4 → 5 lagen). */
  const MAX_FOOTPRINT = 10;
  const MAX_LAYER_Z = 4;

  const SUIT_COLORS = {
    bamboo: "#1b7a3d",
    dots: "#1a5f9e",
    chars: "#b71c1c",
    wind: "#0d47a1",
    dragon: "#6a1b9a",
    flower: "#c2185b",
    season: "#ef6c00",
  };

  /**
   * Volledige set van 144 tegels (types met multipliciteit).
   * Bloemen delen matchGroup "flower"; seizoenen "season".
   * @returns {TileType[]}
   */
  function buildTileCatalog() {
    /** @type {TileType[]} */
    const out = [];
    const push = (id, suit, value, matchGroup, label, symbol, color) => {
      out.push({ id, suit, value, matchGroup, label, symbol, color });
    };

    // Mahjong-unicode: tekens 🀇–🀏, bamboe 🀐–🀘, kringen 🀙–🀡
    for (let n = 1; n <= 9; n++) {
      push(
        `chars-${n}`,
        "chars",
        n,
        `chars-${n}`,
        `Tekens ${n}`,
        String.fromCodePoint(0x1f007 + n - 1),
        SUIT_COLORS.chars
      );
      push(
        `bamboo-${n}`,
        "bamboo",
        n,
        `bamboo-${n}`,
        `Bamboe ${n}`,
        String.fromCodePoint(0x1f010 + n - 1),
        SUIT_COLORS.bamboo
      );
      push(
        `dots-${n}`,
        "dots",
        n,
        `dots-${n}`,
        `Kringen ${n}`,
        String.fromCodePoint(0x1f019 + n - 1),
        SUIT_COLORS.dots
      );
    }

    const winds = [
      ["east", "Oost", 0x1f000],
      ["south", "Zuid", 0x1f001],
      ["west", "West", 0x1f002],
      ["north", "Noord", 0x1f003],
    ];
    for (const [id, label, cp] of winds) {
      push(`wind-${id}`, "wind", id, `wind-${id}`, label, String.fromCodePoint(cp), SUIT_COLORS.wind);
    }

    const dragons = [
      ["red", "Rode draak", 0x1f004],
      ["green", "Groene draak", 0x1f005],
      ["white", "Witte draak", 0x1f006],
    ];
    for (const [id, label, cp] of dragons) {
      push(`dragon-${id}`, "dragon", id, `dragon-${id}`, label, String.fromCodePoint(cp), SUIT_COLORS.dragon);
    }

    const flowers = [
      ["plum", "Pruim", 0x1f022],
      ["orchid", "Orchidee", 0x1f023],
      ["chrys", "Chrysant", 0x1f024],
      ["bamboo", "Bamboeblad", 0x1f025],
    ];
    for (const [id, label, cp] of flowers) {
      push(`flower-${id}`, "flower", id, "flower", label, String.fromCodePoint(cp), SUIT_COLORS.flower);
    }

    const seasons = [
      ["spring", "Lente", 0x1f026],
      ["summer", "Zomer", 0x1f027],
      ["autumn", "Herfst", 0x1f028],
      ["winter", "Winter", 0x1f029],
    ];
    for (const [id, label, cp] of seasons) {
      push(`season-${id}`, "season", id, "season", label, String.fromCodePoint(cp), SUIT_COLORS.season);
    }

    return out;
  }

  const CATALOG = buildTileCatalog();
  const CATALOG_BY_ID = Object.fromEntries(CATALOG.map((t) => [t.id, t]));

  /** Multiset: suits 1–9 ×4, winden ×4, draken ×4, bloemen ×1, seizoenen ×1. */
  function fullTileBag() {
    /** @type {string[]} */
    const bag = [];
    for (const t of CATALOG) {
      const copies =
        t.suit === "flower" || t.suit === "season"
          ? 1
          : 4;
      for (let i = 0; i < copies; i++) bag.push(t.id);
    }
    return bag;
  }

  function tilesMatch(typeA, typeB) {
    const a = CATALOG_BY_ID[typeA];
    const b = CATALOG_BY_ID[typeB];
    if (!a || !b) return false;
    return a.matchGroup === b.matchGroup;
  }

  function matchingPairsFromBag(bag) {
    /** @type {string[][]} */
    const pairs = [];
    const byGroup = new Map();
    for (const id of bag) {
      const t = CATALOG_BY_ID[id];
      if (!t) continue;
      if (!byGroup.has(t.matchGroup)) byGroup.set(t.matchGroup, []);
      byGroup.get(t.matchGroup).push(id);
    }
    for (const list of byGroup.values()) {
      while (list.length >= 2) {
        pairs.push([list.pop(), list.pop()]);
      }
    }
    return pairs;
  }

  /* ——— layouts (x,y integer grid; z = laag; grondvlak ≤10×10; z≤4) ——— */

  function rangeSlots(x0, x1, y0, y1, z) {
    /** @type {Slot[]} */
    const s = [];
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) s.push({ x, y, z });
    }
    return s;
  }

  /**
   * Schildpad binnen 10×10: 88 + 36 + 16 + 4 = 144, 4 lagen (z0–z3).
   */
  function layoutSchildpad() {
    /** @type {Slot[]} */
    const slots = [];
    const row = (y, x0, x1) => {
      for (let x = x0; x <= x1; x++) slots.push({ x, y, z: 0 });
    };
    row(0, 2, 7); // 6
    row(1, 1, 8); // 8
    for (let y = 2; y <= 7; y++) row(y, 0, 9); // 60
    row(8, 1, 8); // 8
    row(9, 2, 7); // 6 → 88
    slots.push(...rangeSlots(2, 7, 2, 7, 1)); // 36 → 124
    slots.push(...rangeSlots(3, 6, 3, 6, 2)); // 16 → 140
    slots.push(...rangeSlots(4, 5, 4, 5, 3)); // 4 → 144
    return slots;
  }

  /**
   * Piramide: 5 lagen (z0–z4), 80+36+16+8+4 = 144, grond 10×8.
   */
  function layoutPiramide() {
    /** @type {Slot[]} */
    const slots = [];
    slots.push(...rangeSlots(0, 9, 1, 8, 0)); // 80
    slots.push(...rangeSlots(2, 7, 2, 7, 1)); // 36 → 116
    slots.push(...rangeSlots(3, 6, 3, 6, 2)); // 16 → 132
    slots.push(...rangeSlots(3, 6, 4, 5, 3)); // 8 → 140
    slots.push(...rangeSlots(4, 5, 4, 5, 4)); // 4 → 144
    return slots;
  }

  /**
   * Draak: slangvorm + kam, 86+36+16+4+2 = 144, 5 lagen.
   */
  function layoutDraak() {
    /** @type {Slot[]} */
    const slots = [];
    const row = (y, x0, x1) => {
      for (let x = x0; x <= x1; x++) slots.push({ x, y, z: 0 });
    };
    row(0, 4, 9); // 6
    row(1, 3, 9); // 7
    for (let y = 2; y <= 7; y++) row(y, 0, 9); // 60
    row(8, 0, 6); // 7
    row(9, 0, 5); // 6 → 86
    slots.push(...rangeSlots(2, 7, 2, 7, 1)); // 36 → 122
    slots.push(...rangeSlots(3, 6, 3, 6, 2)); // 16 → 138
    slots.push(...rangeSlots(4, 5, 4, 5, 3)); // 4 → 142
    slots.push(...rangeSlots(4, 5, 4, 4, 4)); // 2 → 144
    return slots;
  }

  /**
   * Kruis / plus: brede balk + armen + stapels = 144, 4 lagen.
   */
  function layoutKruis() {
    /** @type {Slot[]} */
    const slots = [];
    slots.push(...rangeSlots(0, 9, 2, 7, 0)); // 60
    slots.push(...rangeSlots(3, 6, 0, 1, 0)); // 8
    slots.push(...rangeSlots(3, 6, 8, 9, 0)); // 8 → 76
    slots.push(...rangeSlots(1, 8, 3, 6, 1)); // 32
    slots.push(...rangeSlots(4, 5, 1, 2, 1)); // 4
    slots.push(...rangeSlots(4, 5, 7, 8, 1)); // 4 → 40; z0+z1 = 116
    slots.push(...rangeSlots(2, 7, 3, 6, 2)); // 24 → 140
    slots.push(...rangeSlots(4, 5, 4, 5, 3)); // 4 → 144
    return slots;
  }

  /** Kleine oefening: 16 tegels, 2 lagen — voor Playwright. */
  function layoutOefening() {
    /** @type {Slot[]} */
    const slots = [];
    slots.push(...rangeSlots(0, 3, 0, 2, 0)); // 12
    slots.push(...rangeSlots(1, 2, 0, 1, 1)); // 4
    return slots; // 16
  }

  const LAYOUT_BUILDERS = {
    schildpad: layoutSchildpad,
    piramide: layoutPiramide,
    draak: layoutDraak,
    kruis: layoutKruis,
    oefening: layoutOefening,
  };

  function getLayout(id) {
    const key = LAYOUT_IDS.includes(id) ? id : "schildpad";
    const slots = LAYOUT_BUILDERS[key]().map((s) => ({ ...s }));
    return { id: key, label: LAYOUT_LABELS_NL[key], slots };
  }

  function layoutBounds(slots) {
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity,
      maxZ = 0;
    for (const s of slots) {
      if (s.x < minX) minX = s.x;
      if (s.x > maxX) maxX = s.x;
      if (s.y < minY) minY = s.y;
      if (s.y > maxY) maxY = s.y;
      if (s.z > maxZ) maxZ = s.z;
    }
    return { minX, maxX, minY, maxY, maxZ };
  }

  /** Grondvlak-breedte/hoogte en max z binnen limieten? */
  function layoutFitsConstraints(slots) {
    if (!slots || !slots.length || slots.length % 2 !== 0) return false;
    const b = layoutBounds(slots);
    const w = b.maxX - b.minX + 1;
    const h = b.maxY - b.minY + 1;
    return w <= MAX_FOOTPRINT && h <= MAX_FOOTPRINT && b.maxZ <= MAX_LAYER_Z;
  }

  /* ——— free / cover logic ——— */

  /**
   * Twee slots overlappen in XY (tegel A ligt (deels) op B) als |dx|<1 en |dy|<1
   * met integer grid: zelfde of aangrenzend? Standaard: A covers B als zelfde x,y en zA = zB+1,
   * of meer algemeen: A.z > B.z en |A.x-B.x| < 1 && |A.y-B.y| < 1 voor unit tiles.
   * Wij gebruiken: A ligt op B als A.z === B.z + 1 && A.x === B.x && A.y === B.y
   * (assen-uitgelijnde stapeling). Voor half-offsets gebruiken we strikte overlap:
   * |A.x-B.x| < 1 && |A.y-B.y| < 1 && A.z > B.z — bij integer coords: alleen exact x,y match met hogere z.
   */
  function covers(upper, lower) {
    return (
      upper.z > lower.z &&
      Math.abs(upper.x - lower.x) < 1 &&
      Math.abs(upper.y - lower.y) < 1
    );
  }

  function sameLevelAdjacent(a, b, dir) {
    if (a.z !== b.z) return false;
    if (a.y !== b.y) return false;
    if (dir === "left") return b.x === a.x - 1;
    if (dir === "right") return b.x === a.x + 1;
    return false;
  }

  /**
   * @param {Slot[]} slots
   * @param {BoardTile[]} tiles  index = slotIndex
   * @param {number} index
   */
  function isFree(slots, tiles, index) {
    const tile = tiles[index];
    if (!tile || tile.removed) return false;
    const slot = slots[index];
    for (let i = 0; i < slots.length; i++) {
      if (i === index) continue;
      const other = tiles[i];
      if (!other || other.removed) continue;
      if (covers(slots[i], slot)) return false;
    }
    let leftBlocked = false;
    let rightBlocked = false;
    for (let i = 0; i < slots.length; i++) {
      if (i === index) continue;
      const other = tiles[i];
      if (!other || other.removed) continue;
      if (sameLevelAdjacent(slot, slots[i], "left")) leftBlocked = true;
      if (sameLevelAdjacent(slot, slots[i], "right")) rightBlocked = true;
    }
    return !leftBlocked || !rightBlocked;
  }

  function listFreeIndices(slots, tiles) {
    const free = [];
    for (let i = 0; i < slots.length; i++) {
      if (isFree(slots, tiles, i)) free.push(i);
    }
    return free;
  }

  /** Positie mag een tegel ontvangen bij reverse-deal. */
  function isPlaceable(slots, tiles, index) {
    const tile = tiles[index];
    if (tile && !tile.removed && tile.typeId) return false; // al gevuld
    const slot = slots[index];
    // Alles eronder op lagere z met overlap moet gevuld zijn
    for (let i = 0; i < slots.length; i++) {
      if (i === index) continue;
      const below = slots[i];
      if (covers(slot, below)) {
        const t = tiles[i];
        if (!t || t.removed || !t.typeId) return false;
      }
    }
    // Niets mag er al op liggen
    for (let i = 0; i < slots.length; i++) {
      if (i === index) continue;
      const t = tiles[i];
      if (!t || t.removed || !t.typeId) continue;
      if (covers(slots[i], slot)) return false;
    }
    // Links of rechts vrij t.o.v. geplaatste tegels
    let leftBlocked = false;
    let rightBlocked = false;
    for (let i = 0; i < slots.length; i++) {
      if (i === index) continue;
      const t = tiles[i];
      if (!t || t.removed || !t.typeId) continue;
      if (sameLevelAdjacent(slot, slots[i], "left")) leftBlocked = true;
      if (sameLevelAdjacent(slot, slots[i], "right")) rightBlocked = true;
    }
    return !leftBlocked || !rightBlocked;
  }

  function listPlaceable(slots, tiles) {
    const out = [];
    for (let i = 0; i < slots.length; i++) {
      if (isPlaceable(slots, tiles, i)) out.push(i);
    }
    return out;
  }

  /* ——— RNG ——— */

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function next() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function shuffleInPlace(arr, rnd) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function hashSeed(str) {
    let h = 2166136261;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  /* ——— solvable deal ——— */

  /**
   * Zoek een volledige opruimvolgorde op alleen bezetting (anonieme tegels).
   * Geeft lijst van [i,j]-paren (eerst verwijderd = eerst speelbaar).
   * @returns {Array<[number, number]> | null}
   */
  function findClearPath(slots, rnd, maxRetries = 80) {
    const n = slots.length;
    for (let tryN = 0; tryN < maxRetries; tryN++) {
      const occ = new Array(n).fill(true);
      /** @type {Array<[number, number]>} */
      const path = [];
      let stuck = false;
      while (occ.some(Boolean)) {
        const free = [];
        for (let i = 0; i < n; i++) {
          if (!occ[i]) continue;
          // inline free-check op occupancy
          const slot = slots[i];
          let covered = false;
          for (let j = 0; j < n; j++) {
            if (!occ[j] || j === i) continue;
            if (covers(slots[j], slot)) {
              covered = true;
              break;
            }
          }
          if (covered) continue;
          let leftBlocked = false;
          let rightBlocked = false;
          for (let j = 0; j < n; j++) {
            if (!occ[j] || j === i) continue;
            if (sameLevelAdjacent(slot, slots[j], "left")) leftBlocked = true;
            if (sameLevelAdjacent(slot, slots[j], "right")) rightBlocked = true;
          }
          if (!leftBlocked || !rightBlocked) free.push(i);
        }
        if (free.length < 2) {
          stuck = true;
          break;
        }
        shuffleInPlace(free, rnd);
        const a = free[0];
        const b = free[1];
        occ[a] = false;
        occ[b] = false;
        path.push([a, b]);
      }
      if (!stuck && path.length === n / 2) return path;
    }
    return null;
  }

  /**
   * Speel een bekend oplossingpad na; true als het bord leeg wordt.
   * @param {Slot[]} slots
   * @param {BoardTile[]} tiles
   * @param {Array<[number, number]>} path
   */
  function replaySolution(slots, tiles, path) {
    const work = tiles.map((t) => ({ ...t }));
    for (const [a, b] of path) {
      if (!isFree(slots, work, a) || !isFree(slots, work, b)) return false;
      if (!tilesMatch(work[a].typeId, work[b].typeId)) return false;
      work[a].removed = true;
      work[b].removed = true;
    }
    return remainingTiles(work) === 0;
  }

  /**
   * Genereer oplosbare plaatsing: speel anonieme layout leeg, ken daarna matchende paren toe.
   * @returns {{ tiles: BoardTile[], seed: number, layoutId: string, solutionPath: Array<[number,number]> } | null}
   */
  function generateDeal(layoutId, seed, maxAttempts = 60) {
    const layout = getLayout(layoutId);
    const slots = layout.slots;
    const n = slots.length;
    if (n % 2 !== 0) return null;
    const baseSeed =
      typeof seed === "number" && Number.isFinite(seed)
        ? seed >>> 0
        : hashSeed(String(seed || Date.now()));

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const attemptSeed = (baseSeed + attempt * 9973) >>> 0;
      const rnd = mulberry32(attemptSeed);
      const path = findClearPath(slots, rnd, 40);
      if (!path) continue;

      /** @type {string[][]} */
      let typePairs;
      if (n === 144) {
        typePairs = matchingPairsFromBag(fullTileBag());
      } else {
        const all = matchingPairsFromBag(fullTileBag());
        shuffleInPlace(all, rnd);
        typePairs = all.slice(0, n / 2);
      }
      if (typePairs.length !== path.length) continue;
      shuffleInPlace(typePairs, rnd);

      /** @type {BoardTile[]} */
      const tiles = slots.map((_, i) => ({ slotIndex: i, typeId: "", removed: false }));
      for (let p = 0; p < path.length; p++) {
        const [i1, i2] = path[p];
        const [ta, tb] = typePairs[p];
        tiles[i1] = { slotIndex: i1, typeId: ta, removed: false };
        tiles[i2] = { slotIndex: i2, typeId: tb, removed: false };
      }
      if (tiles.some((t) => !t.typeId)) continue;
      if (!replaySolution(slots, tiles, path)) continue;

      return {
        tiles,
        seed: attemptSeed,
        layoutId: layout.id,
        solutionPath: path.map((p) => /** @type {[number, number]} */ ([p[0], p[1]])),
      };
    }
    return null;
  }

  /**
   * Bestaat er een oplossing? Met optioneel bekend pad (snel), anders DFS.
   */
  function isSolvable(slots, tiles, opts = {}) {
    if (opts.path && Array.isArray(opts.path)) {
      return replaySolution(slots, tiles, opts.path);
    }
    const maxNodes = opts.maxNodes || 80000;
    let nodes = 0;
    const work = tiles.map((t) => ({ ...t }));

    function remainingCount() {
      let c = 0;
      for (const t of work) if (t && !t.removed) c++;
      return c;
    }

    function findMoves() {
      const free = listFreeIndices(slots, work);
      /** @type {Array<[number, number]>} */
      const moves = [];
      for (let i = 0; i < free.length; i++) {
        for (let j = i + 1; j < free.length; j++) {
          const a = free[i];
          const b = free[j];
          if (tilesMatch(work[a].typeId, work[b].typeId)) moves.push([a, b]);
        }
      }
      return moves;
    }

    function dfs() {
      nodes++;
      if (nodes > maxNodes) return false;
      if (remainingCount() === 0) return true;
      const moves = findMoves();
      if (moves.length === 0) return false;
      const order = moves.slice(0, Math.min(moves.length, 16));
      for (const [a, b] of order) {
        work[a].removed = true;
        work[b].removed = true;
        if (dfs()) return true;
        work[a].removed = false;
        work[b].removed = false;
      }
      return false;
    }

    return dfs();
  }

  function findHint(slots, tiles) {
    const free = listFreeIndices(slots, tiles);
    for (let i = 0; i < free.length; i++) {
      for (let j = i + 1; j < free.length; j++) {
        const a = free[i];
        const b = free[j];
        if (tilesMatch(tiles[a].typeId, tiles[b].typeId)) return [a, b];
      }
    }
    return null;
  }

  function countMoves(slots, tiles) {
    const free = listFreeIndices(slots, tiles);
    let n = 0;
    for (let i = 0; i < free.length; i++) {
      for (let j = i + 1; j < free.length; j++) {
        if (tilesMatch(tiles[free[i]].typeId, tiles[free[j]].typeId)) n++;
      }
    }
    return n;
  }

  function removePair(tiles, a, b) {
    if (a === b) return false;
    if (!tiles[a] || !tiles[b] || tiles[a].removed || tiles[b].removed) return false;
    if (!tilesMatch(tiles[a].typeId, tiles[b].typeId)) return false;
    tiles[a].removed = true;
    tiles[b].removed = true;
    return true;
  }

  function remainingTiles(tiles) {
    return tiles.filter((t) => t && !t.removed).length;
  }

  /**
   * Herschik resterende tegels oplosbaar op dezelfde slots (clear-path).
   */
  function shuffleRemaining(slots, tiles, seed) {
    const remainingIdx = [];
    const types = [];
    for (let i = 0; i < tiles.length; i++) {
      if (tiles[i] && !tiles[i].removed) {
        remainingIdx.push(i);
        types.push(tiles[i].typeId);
      }
    }
    if (remainingIdx.length < 2 || remainingIdx.length % 2 !== 0) {
      return { ok: false, tiles };
    }

    const subSlots = remainingIdx.map((i) => slots[i]);
    const n = subSlots.length;
    const baseSeed = (typeof seed === "number" ? seed : hashSeed(String(seed))) >>> 0;

    for (let attempt = 0; attempt < 40; attempt++) {
      const rnd = mulberry32((baseSeed + attempt * 7919) >>> 0);
      const path = findClearPath(subSlots, rnd, 50);
      if (!path || path.length !== n / 2) continue;

      const pairs = matchingPairsFromBag(types.slice());
      if (pairs.length !== path.length) continue;
      shuffleInPlace(pairs, rnd);

      /** @type {string[]} */
      const assigned = new Array(n);
      for (let p = 0; p < path.length; p++) {
        const [i1, i2] = path[p];
        assigned[i1] = pairs[p][0];
        assigned[i2] = pairs[p][1];
      }
      if (assigned.some((t) => !t)) continue;

      const next = tiles.map((t) => ({ ...t }));
      for (let i = 0; i < remainingIdx.length; i++) {
        next[remainingIdx[i]] = {
          slotIndex: remainingIdx[i],
          typeId: assigned[i],
          removed: false,
        };
      }
      return { ok: true, tiles: next };
    }
    return { ok: false, tiles };
  }

  const api = {
    LAYOUT_IDS,
    LAYOUT_LABELS_NL,
    MENU_LAYOUTS,
    MAX_FOOTPRINT,
    MAX_LAYER_Z,
    CATALOG,
    CATALOG_BY_ID,
    SUIT_COLORS,
    fullTileBag,
    tilesMatch,
    getLayout,
    layoutBounds,
    layoutFitsConstraints,
    covers,
    isFree,
    listFreeIndices,
    isPlaceable,
    listPlaceable,
    mulberry32,
    shuffleInPlace,
    hashSeed,
    findClearPath,
    replaySolution,
    generateDeal,
    isSolvable,
    findHint,
    countMoves,
    removePair,
    remainingTiles,
    shuffleRemaining,
    matchingPairsFromBag,
  };

  if (typeof window !== "undefined") {
    window.MahjongEngine = api;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
})();
