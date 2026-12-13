import { describe, expect, spyOn, test } from "bun:test";
import type { ItemDefinition } from "grow-items";
import * as itemUtils from "../src/game/item/item-utils";
import { MAX_LEVEL, Player } from "../src/game/player";
import { Tile } from "../src/game/world/tile";
import { SeedTile } from "../src/game/world/tiles/seed-tile";
import { ActionTypes } from "../src/game/world/constants";
import type { TileData } from "../src/game/world/types";
import type { World } from "../src/game/world/world";

const block = { id: 2, type: ActionTypes.FOREGROUND, rarity: 20, breakHits: 2, flags: 0 } as ItemDefinition;
const seed = { id: 3, type: ActionTypes.SEED, rarity: 20, breakHits: 1, flags: 0, growTime: 60 } as ItemDefinition;

function fixture(allowed = true) {
  const awards: number[] = [];
  const world = {
    name: "TEST", data: { width: 100 }, players: [],
    hasTilePermission: async () => allowed,
    getTileOwnerName: async () => undefined,
    playPositioned: () => {}, broadcast: () => {}, drop: () => {},
  } as unknown as World;
  const player = {
    netID: 1, currentWorld: "TEST", isDeveloper: false,
    state: { rotatedLeft: false },
    inventory: { hasItem: () => true, canAddItem: () => true },
    playMods: { has: () => false }, quests: { addRoleXp: () => {} },
    removeItemInven: () => 1, sendTextBubble: () => {}, sendPlayPositioned: () => {},
    addXp: (amount: number) => awards.push(amount),
  } as unknown as Player;
  return { world, player, awards };
}

function tileData(fg: number, bg = 0): TileData {
  return { x: 1, y: 1, fg, bg, flags: 0 } as TileData;
}

describe("player XP from blocks and seeds", () => {
  test("uses rarity with a minimum of one XP", () => {
    expect(itemUtils.itemXp(block)).toBe(5);
    expect(itemUtils.itemXp({ rarity: 0 })).toBe(1);
    expect(itemUtils.itemXp({ rarity: -1 })).toBe(1);
  });

  test("awards XP once on a successful block break, not on each punch", async () => {
    const lookup = spyOn(itemUtils, "getItem").mockImplementation((id) => id === 2 ? block : undefined);
    try {
      const { player, world, awards } = fixture();
      const tile = new Tile(world, tileData(2));
      await tile.onPunch(player);
      expect(awards).toEqual([]);
      await tile.onPunch(player);
      expect(awards).toEqual([5]);
      await tile.onPunch(player);
      expect(awards).toEqual([5]);
    } finally { lookup.mockRestore(); }
  });

  test("awards XP for a background block", async () => {
    const lookup = spyOn(itemUtils, "getItem").mockImplementation((id) => id === 2 ? { ...block, breakHits: 1 } : undefined);
    try {
      const { player, world, awards } = fixture();
      const tile = new Tile(world, tileData(0, 2));
      await tile.onPunch(player);
      expect(awards).toEqual([5]);
      expect(tile.data.bg).toBe(0);
    } finally { lookup.mockRestore(); }
  });

  test("awards XP for planting and breaking an immature seed", async () => {
    const lookup = spyOn(itemUtils, "getItem").mockImplementation((id) => id === 3 ? seed : undefined);
    try {
      const { player, world, awards } = fixture();
      const tile = new SeedTile(world, tileData(0));
      expect(await tile.onPlaceForeground(player, seed)).toBe(true);
      expect(awards).toEqual([5]);
      await tile.onPunch(player);
      expect(awards).toEqual([5, 5]);
    } finally { lookup.mockRestore(); }
  });

  test("awards XP once on mature tree harvest", async () => {
    const lookup = spyOn(itemUtils, "getItem").mockImplementation((id) => id === 3 ? seed : undefined);
    try {
      const { player, world, awards } = fixture();
      const data = tileData(3);
      data.tree = { fruit: 2, fruitCount: 1, plantedAt: 0, fullyGrownAt: 0, isSpliced: false };
      await new SeedTile(world, data).onPunch(player);
      expect(awards).toEqual([5]);
      expect(data.fg).toBe(0);
    } finally { lookup.mockRestore(); }
  });

  test("does not award XP when placement or breaking is denied", async () => {
    const lookup = spyOn(itemUtils, "getItem").mockImplementation((id) => id === 3 ? seed : undefined);
    try {
      const { player, world, awards } = fixture(false);
      expect(await new SeedTile(world, tileData(0)).onPlaceForeground(player, seed)).toBe(false);
      expect(await new SeedTile(world, tileData(3)).onPunch(player)).toBe(false);
      expect(awards).toEqual([]);
    } finally { lookup.mockRestore(); }
  });
});

describe("player level progression", () => {
  function fakePlayer(level = 1, xp = 0) {
    return { level, xp, displayName: "Player", world: null, playMods: { has: () => false },
      scheduleInventorySave: () => {}, sendCountryState: () => {} } as unknown as Player;
  }

  test("carries XP across multiple levels", () => {
    const player = fakePlayer(1, 149);
    Player.prototype.addXp.call(player, 305);
    expect(player.level).toBe(3);
    expect(player.xp).toBe(4);
  });

  test("caps at max level and ignores invalid XP", () => {
    const player = fakePlayer(MAX_LEVEL - 1, Player.requiredXpForLevel(MAX_LEVEL - 1) - 1);
    Player.prototype.addXp.call(player, -100);
    Player.prototype.addXp.call(player, Number.NaN);
    expect(player.level).toBe(MAX_LEVEL - 1);
    Player.prototype.addXp.call(player, 10);
    expect(player.level).toBe(MAX_LEVEL);
    expect(player.xp).toBe(0);
  });
});
