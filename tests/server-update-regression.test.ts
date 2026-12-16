import { describe, expect, test } from "bun:test";
import { PLAYER_ROLE } from "../src/constants";
import { canUseCommand, findCommand } from "../src/game/commands/registry";
import "../src/game/commands/core-commands";
import { GROWGANOTH_GUARANTEED_PAIRS } from "../src/game/growganoth-guarantees";
import { Player } from "../src/game/player";
import type { Player as PlayerType } from "../src/game/player";
import { QuestController } from "../src/game/quests/quest-state";
import { ROLE_ORDER, roleXpRequirement } from "../src/game/quests/constants";
import { World } from "../src/game/world/world";
import type { TileData, WorldData } from "../src/game/world/types";

describe("server update regressions", () => {
  test("Role Up exposes six official roles and role-specific level thresholds", () => {
    expect(ROLE_ORDER).toEqual(["farmer", "builder", "surgeon", "fishing", "cook", "star_captain"]);
    expect(roleXpRequirement(0, "farmer")).toBe(1_300);
    expect(roleXpRequirement(0, "builder")).toBe(1_500);
  });

  test("Role Up quest progress, free start, and escalating gem cost persist coherently", () => {
    const player = {
      gems: 0,
      setGems(amount: number) { this.gems = amount; },
      scheduleInventorySave() {},
    } as unknown as Player;
    const quests = new QuestController(player);
    const objective = { kind: "plant_trees", target: 2, description: "Plant two trees" };

    expect(quests.startRoleQuest("farmer", objective)).toBe("started");
    expect(quests.roleQuestStartCost).toBe(3_000);
    quests.recordProgress("plant_trees", 2);
    expect(quests.roleQuestState.active?.progress).toBe(2);
    expect(quests.claimRoleQuest("farmer")?.featuredFirst).toBe(true);
    expect(quests.roleQuestState.active).toBeNull();

    player.gems = 2_999;
    expect(quests.startRoleQuest("farmer", objective)).toBe("insufficient");
    player.gems = 3_000;
    expect(quests.startRoleQuest("farmer", objective)).toBe("started");
    expect(player.gems).toBe(0);
    expect(quests.roleQuestStartCost).toBe(12_000);
    expect(JSON.parse(quests.serialize() ?? "{}").roleQuest.startedToday).toBe(2);
  });

  test("item-specific role quests only accept matching gameplay progress", () => {
    const player = { gems: 0, setGems() {}, scheduleInventorySave() {} } as unknown as Player;
    const quests = new QuestController(player);
    quests.startRoleQuest("farmer", { kind: "plant_specific", target: 100, description: "Plant the selected seed", itemId: 7001 });
    quests.recordProgress("plant_specific", 30, 7002);
    expect(quests.roleQuestState.active?.progress).toBe(0);
    quests.recordProgress("plant_specific", 30, 7001);
    expect(quests.roleQuestState.active?.progress).toBe(30);
  });

  test("/level is available to owners only", () => {
    const command = findCommand("level");
    expect(command?.role).toBe(PLAYER_ROLE.OWNER);
    expect(canUseCommand({ role: PLAYER_ROLE.OWNER } as Player, command!)).toBe(true);
    expect(canUseCommand({ role: PLAYER_ROLE.DEVELOPER } as Player, command!)).toBe(false);
  });

  test("worn punch effects update dynamically and custom punch IDs take priority", () => {
    const player = {
      customPunchId: null,
      inventory: { clothes: { hat: 138 } },
      characterStats: { punchType: 7 },
    } as unknown as PlayerType;
    const getPunchId = () => Object.getOwnPropertyDescriptor(Player.prototype, "punchId")!.get!.call(player);
    expect(getPunchId()).toBe(1);
    player.inventory.clothes.hat = 366;
    expect(getPunchId()).toBe(2);
    player.customPunchId = 44;
    expect(getPunchId()).toBe(44);
  });

  test("lockless worlds allow wrench configuration while locked worlds enforce ownership", () => {
    const openWorld = new World({ name: "OPEN", width: 1, height: 1, blocks: [], worldLockIndex: undefined } as unknown as WorldData);
    const player = { playerId: 7 } as Player;
    const unownedTile = { x: 0, y: 0, fg: 0, bg: 0, flags: 0 } as TileData;
    expect(openWorld.hasTileWrenchPermission(player, unownedTile)).toBe(true);

    const lock = { x: 0, y: 0, fg: 0, bg: 0, flags: 0, lock: { ownerPlayerId: 9, adminIds: [] } } as TileData;
    const lockedWorld = new World({ name: "LOCKED", width: 1, height: 1, blocks: [lock], worldLockIndex: 0 } as unknown as WorldData);
    expect(lockedWorld.hasTileWrenchPermission(player, unownedTile)).toBe(false);
    expect(lockedWorld.hasTileWrenchPermission({ playerId: 9 } as Player, unownedTile)).toBe(true);
  });

  test("the supplied Growganoth guaranteed-exchange table is complete", () => {
    expect(GROWGANOTH_GUARANTEED_PAIRS).toHaveLength(134);
    expect(GROWGANOTH_GUARANTEED_PAIRS).toContainEqual(["Devil Tail", "Dragon Tail"]);
    expect(GROWGANOTH_GUARANTEED_PAIRS).toContainEqual(["Sheet Music: Spooky", "Any sheet music (besides Sheet Music: Blank)"]);
    expect(GROWGANOTH_GUARANTEED_PAIRS).toContainEqual(["Chainsaw Hand", "Carrot Sword"]);
  });
});
