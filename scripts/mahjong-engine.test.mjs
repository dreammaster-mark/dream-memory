/**
 * Mahjong engine: oplosbaarheid, 10×10-grondvlak, max 5 lagen, paren, hint/undo/schudden.
 */
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const E = require("../mahjong/engine.js");

const MENU = ["schildpad", "piramide", "draak", "kruis"];

function cloneTiles(tiles) {
  return tiles.map((t) => ({ ...t }));
}

function assertPairMultiset(tiles) {
  const byGroup = new Map();
  for (const t of tiles) {
    if (!t || t.removed) continue;
    const type = E.CATALOG_BY_ID[t.typeId];
    assert.ok(type, `onbekend type ${t.typeId}`);
    if (!byGroup.has(type.matchGroup)) byGroup.set(type.matchGroup, 0);
    byGroup.set(type.matchGroup, byGroup.get(type.matchGroup) + 1);
  }
  for (const [g, n] of byGroup) {
    assert.equal(n % 2, 0, `matchGroup ${g} oneven (${n})`);
  }
}

function testLayoutsAndBag() {
  assert.equal(E.fullTileBag().length, 144);
  assert.equal(E.MAX_FOOTPRINT, 10);
  assert.equal(E.MAX_LAYER_Z, 4);

  const expectedCounts = {
    schildpad: 144,
    piramide: 144,
    draak: 144,
    kruis: 144,
    oefening: 16,
  };

  for (const id of [...MENU, "oefening"]) {
    const layout = E.getLayout(id);
    assert.equal(layout.slots.length, expectedCounts[id], `${id} count`);
    assert.equal(layout.slots.length % 2, 0, `${id} even`);
    assert.ok(E.layoutFitsConstraints(layout.slots), `${id} footprint/lagen`);
    const b = E.layoutBounds(layout.slots);
    const w = b.maxX - b.minX + 1;
    const h = b.maxY - b.minY + 1;
    assert.ok(w <= 10, `${id} breedte ${w}`);
    assert.ok(h <= 10, `${id} hoogte ${h}`);
    assert.ok(b.maxZ <= 4, `${id} maxZ ${b.maxZ}`);
    console.log(
      `  layout ${id}: ${layout.slots.length} tegels, grond ${w}×${h}, lagen 0..${b.maxZ}`
    );
  }

  // Oude ids mogen niet meer de standaardmenu-layouts zijn
  for (const old of ["turtle", "pyramid", "dragon", "cross"]) {
    assert.equal(E.LAYOUT_IDS.includes(old), false, `oud id ${old} weg`);
  }
}

function testFreeLogic() {
  const layout = E.getLayout("oefening");
  const slots = layout.slots;
  const tiles = slots.map((_, i) => ({
    slotIndex: i,
    typeId: "bamboo-1",
    removed: false,
  }));
  const free = E.listFreeIndices(slots, tiles);
  assert.ok(free.length >= 2, "minstens 2 vrije tegels op vol bord");
  for (let i = 0; i < slots.length; i++) {
    if (slots[i].z === 1) tiles[i].removed = true;
  }
  const free2 = E.listFreeIndices(slots, tiles);
  assert.ok(free2.every((i) => slots[i].z === 0));
  const topIdx = slots.findIndex((s) => s.z === 1);
  if (topIdx >= 0) {
    tiles[topIdx].removed = false;
    const below = slots.findIndex(
      (s, i) => s.z === 0 && E.covers(slots[topIdx], s) && !tiles[i].removed
    );
    if (below >= 0) {
      assert.equal(E.isFree(slots, tiles, below), false);
    }
  }
}

function testMatching() {
  assert.equal(E.tilesMatch("bamboo-3", "bamboo-3"), true);
  assert.equal(E.tilesMatch("bamboo-3", "bamboo-4"), false);
  assert.equal(E.tilesMatch("flower-plum", "flower-orchid"), true);
  assert.equal(E.tilesMatch("season-spring", "season-winter"), true);
  assert.equal(E.tilesMatch("flower-plum", "season-spring"), false);
  assert.equal(E.tilesMatch("dragon-red", "dragon-red"), true);
  assert.equal(E.tilesMatch("dragon-red", "dragon-green"), false);
}

function testSolvableDeals() {
  const layouts = ["oefening", ...MENU];
  for (const id of layouts) {
    let ok = 0;
    for (let s = 0; s < 40; s++) {
      const deal = E.generateDeal(id, 1000 + s * 97, 50);
      assert.ok(deal, `deal ${id} seed-base ${s}`);
      const slots = E.getLayout(id).slots;
      assert.equal(deal.tiles.length, slots.length);
      assertPairMultiset(deal.tiles);
      assert.ok(
        E.replaySolution(slots, deal.tiles, deal.solutionPath),
        `replay ${id} seed ${deal.seed}`
      );
      ok++;
    }
    console.log(`  deals ${id}: ${ok}/40 oplosbaar`);
  }
}

function testHintUndoShuffle() {
  const deal = E.generateDeal("oefening", 42);
  assert.ok(deal);
  const slots = E.getLayout("oefening").slots;
  let tiles = cloneTiles(deal.tiles);

  const hint = E.findHint(slots, tiles);
  assert.ok(hint, "hint beschikbaar aan start");
  assert.equal(E.isFree(slots, tiles, hint[0]), true);
  assert.equal(E.isFree(slots, tiles, hint[1]), true);
  assert.equal(E.tilesMatch(tiles[hint[0]].typeId, tiles[hint[1]].typeId), true);

  const before = E.remainingTiles(tiles);
  const snapshot = cloneTiles(tiles);
  assert.equal(E.removePair(tiles, hint[0], hint[1]), true);
  assert.equal(E.remainingTiles(tiles), before - 2);

  tiles = snapshot;
  assert.equal(E.remainingTiles(tiles), before);

  tiles = cloneTiles(deal.tiles);
  const path = deal.solutionPath;
  for (let i = 0; i < Math.min(4, path.length - 1); i++) {
    const [a, b] = path[i];
    assert.equal(E.removePair(tiles, a, b), true);
  }
  const left = E.remainingTiles(tiles);
  assert.ok(left > 0);
  const shuffled = E.shuffleRemaining(slots, tiles, 99);
  assert.equal(shuffled.ok, true, "schudden ok");
  assert.equal(E.remainingTiles(shuffled.tiles), left);
  assertPairMultiset(shuffled.tiles.filter((t) => !t.removed));
}

function main() {
  console.log("mahjong-engine tests…");
  testLayoutsAndBag();
  testMatching();
  testFreeLogic();
  testHintUndoShuffle();
  testSolvableDeals();
  console.log("OK");
}

main();
