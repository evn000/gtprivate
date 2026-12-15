import { describe, expect, test } from "bun:test";
import "../src/game/commands/core-commands";
import { commands } from "../src/game/commands/registry";
import { setEventActive } from "../src/game/events";
import { QuestController } from "../src/game/quests/quest-state";
import { JammerTile } from "../src/game/world/tiles/switcheroo-tile";
import { LockBotTile } from "../src/game/world/tiles/lock-bot-tile";
import { TelephoneTile } from "../src/game/world/tiles/telephone-tile";
import { Stuff4ToysTile } from "../src/game/world/tiles/stuff4toys-tile";
import { ActionTypes, TileFlags } from "../src/game/world/constants";
import { tileFrom } from "../src/game/world/tiles";
import type { Player } from "../src/game/player";
import { World } from "../src/game/world/world";
import type { TileData } from "../src/game/world/types";

describe("wiki gameplay mechanics", () => {
  test("Angel of Mercy and Dr. title milestones persist and exclude Train-E", () => {
    const ownedItems = new Set<number>();
    const player = {
      scheduleInventorySave() {},
      inventory: { hasItem: (id: number) => ownedItems.has(id) },
      addItemInven(id: number, amount: number) { ownedItems.add(id); return amount; },
      world: null,
    } as unknown as Player;
    const quests = new QuestController(player);

    quests.recordSurgeryMilestones({ viciousMalady: true, doctorSet: true, angelWings: true, excludedRobot: true });
    expect(quests.postUpdateSurgeryDone).toBe(0);
    expect(quests.angelicHealings).toBe(1);
    for (let i = 0; i < 2_000; i++) {
      quests.recordSurgeryMilestones({ viciousMalady: false, doctorSet: false, angelWings: false, excludedRobot: false });
    }
    expect(quests.recordSurgeryMilestones({ viciousMalady: true, doctorSet: true, angelWings: false, excludedRobot: false }).angelWingsAwarded).toBe(true);
    expect(ownedItems.has(8552)).toBe(true);

    for (let i = 0; i < 2_999; i++) {
      quests.recordSurgeryMilestones({ viciousMalady: false, doctorSet: false, angelWings: true, excludedRobot: false });
    }
    expect(quests.angelicHealings).toBe(3_000);
    expect(quests.isTitleUnlocked("doctor")).toBe(true);
    expect(quests.isTitleEnabled("doctor")).toBe(true);
    expect(quests.toggleTitle("doctor")).toBe(true);
    expect(quests.isTitleEnabled("doctor")).toBe(false);

    const restored = new QuestController(player);
    restored.load(quests.serialize());
    expect(restored.angelicHealings).toBe(3_000);
    expect(restored.isTitleEnabled("doctor")).toBe(false);
  });

  test("wrench access ignores public lock flags", () => {
    const worldLock = {
      x: 0, y: 0, fg: 242, bg: 0, flags: TileFlags.PUBLIC,
      lock: { ownerPlayerId: 1, adminIds: [2] },
    } as unknown as TileData;
    const world = new World({
      name: "TEST", width: 1, height: 1, blocks: [worldLock], worldLockIndex: 0,
      dropped: { uid: 0, items: [] }, weather: { id: 0 },
    } as never);
    expect(world.hasTileWrenchPermission({ playerId: 1 } as Player, worldLock)).toBe(true);
    expect(world.hasTileWrenchPermission({ playerId: 2 } as Player, worldLock)).toBe(true);
    expect(world.hasTileWrenchPermission({ playerId: 3 } as Player, worldLock)).toBe(false);
  });

  test("game-wide bans are registered as a moderation command", () => {
    expect(commands.get("gameban")).toBeDefined();
  });

  test("Growtoken deliveries advance as item deliveries, not earned-token counters", () => {
    const player = { scheduleInventorySave() {} } as unknown as Player;
    const quests = new QuestController(player);
    expect(quests.selectLegendary(0)).toBe("insufficient");
    const fundedPlayer = { gems: 50_000, setGems(value: number) { this.gems = value; }, scheduleInventorySave() {} } as unknown as Player;
    const fundedQuests = new QuestController(fundedPlayer);
    expect(fundedQuests.selectLegendary(0)).toBe("selected");
    fundedQuests.legendary.paths[0]!.stage = 4;
    expect(fundedQuests.recordLegendary("growtokens", 10)).toBe(0);
    expect(fundedQuests.recordLegendary("deliver", 9, "Growtoken")).toBe(9);
    expect(fundedQuests.recordLegendary("deliver", 1, "Growtoken")).toBe(1);
    expect(fundedQuests.legendary.paths[0]!.stage).toBe(5);
  });

  test("Stuff-4-Toys contribution milestones are persistent and only awarded once", () => {
    const player = { scheduleInventorySave() {} } as unknown as Player;
    const quests = new QuestController(player);
    expect(quests.recordStuff4ToysDonation(99_999)).toEqual([]);
    expect(quests.recordStuff4ToysDonation(1)).toEqual([4292]);
    expect(quests.recordStuff4ToysDonation(150_000)).toEqual([4286]);
    expect(quests.recordStuff4ToysDonation(750_000)).toEqual([4288, 10500]);
    const restored = new QuestController(player);
    restored.load(quests.serialize());
    expect(restored.stuff4toysProgress).toEqual({ donatedRarity: 1_000_000, claimedMilestones: [100_000, 250_000, 500_000, 1_000_000] });
    expect(restored.recordStuff4ToysDonation(1)).toEqual([]);
  });

  test("wires Lock-Bot, Telephone, and Stuff-4-Toys block handlers", () => {
    const world = { name: "GROWCH", data: { name: "GROWCH", width: 1, height: 1, blocks: [], dropped: { uid: 0, items: [] }, weather: { id: 0 } } } as unknown as World;
    const lockBot = { x: 0, y: 0, fg: 3682, bg: 0, flags: 0 } as TileData;
    const telephone = { x: 0, y: 0, fg: 3898, bg: 0, flags: 0 } as TileData;
    const donationBox = { x: 0, y: 0, fg: 4264, bg: 0, flags: 0 } as TileData;
    expect(tileFrom(world, lockBot, ActionTypes.LOCKBOT)).toBeInstanceOf(LockBotTile);
    expect(tileFrom(world, telephone, ActionTypes.FOREGROUND, 3898)).toBeInstanceOf(TelephoneTile);
    expect(tileFrom(world, donationBox, ActionTypes.FOREGROUND, 4264)).toBeInstanceOf(Stuff4ToysTile);
    expect(commands.get("goblin")).toBeDefined();
  });

  test("jammer punching toggles the machine without damaging it", async () => {
    const block = { x: 0, y: 0, fg: 226, bg: 0, flags: 0, damage: 0 } as TileData;
    const world = {
      name: "TEST",
      hasTilePermission: async () => true,
      markDirty() {},
      invalidateMusic() {},
      syncMusic() {},
    } as unknown as World;
    const tile = new JammerTile(world, block);
    tile.applyDamage = () => {};
    tile.tileUpdate = () => {};
    const player = { currentWorld: "TEST", netID: 1, tankIDName: "tester" } as unknown as Player;
    expect(await tile.onPunch(player)).toBe(true);
    expect(block.flags & TileFlags.OPEN).toBe(TileFlags.OPEN);
    expect(block.damage).toBe(0);
  });

  test("WinterFest can be enabled through the event system", () => {
    setEventActive("winterfest", false);
    expect(setEventActive("winterfest", true)).toBe(true);
    expect(setEventActive("winterfest", false)).toBe(true);
  });
});
