import { describe, expect, test } from "bun:test";
import { openLegendaryWizard } from "../src/game/quests/legendary-dialog";
import { openRingmaster } from "../src/game/quests/ringmaster-dialog";
import { creditLegendary, LEGENDARY_PATHS, loadLegendaryState, matchesQuestItemName, newLegendaryState } from "../src/game/quests/legendary";
import { creditRingmaster, createRingmasterState, loadRingmasterState, newRingmasterState } from "../src/game/quests/ringmaster";
import { QuestController } from "../src/game/quests/quest-state";
import { Player, PlayerInventory } from "../src/game/player";
import { isEventActive, SERVER_EVENTS, setEventActive } from "../src/game/events";
import { commands } from "../src/game/commands";

describe("legendary and Ringmaster quests", () => {
  test("contains the nine supplied legendary journeys and exact Growtoken delivery objective", () => {
    expect(LEGENDARY_PATHS.map((path) => path.reward)).toEqual([null, 1782, 1780, 1784, 2592, 6026, 7734, 11142, 11140]);
    expect(LEGENDARY_PATHS.map((path) => path.quests.length)).toEqual([17, 18, 18, 18, 18, 17, 18, 18, 18]);
    expect(LEGENDARY_PATHS[0]!.quests[0]!.description).toBe("Deliver 500 Sand");
    expect(LEGENDARY_PATHS[0]!.quests[4]).toMatchObject({ kind: "deliver", target: 10, itemName: "Growtokens", description: "Deliver 10 Growtokens" });
    expect(LEGENDARY_PATHS[0]!.quests[16]!.description).toBe("Deliver 1 Birth Certificate");
    expect(LEGENDARY_PATHS[0]!.quests.some((objective) => objective.itemName === "Fireworks")).toBe(false);
    expect(LEGENDARY_PATHS[5]!.quests.some((objective) => objective.itemName?.includes("Medal"))).toBe(false);
    expect(LEGENDARY_PATHS[8]!.quests[10]!.kind).toBe("star_voyages");
    expect(matchesQuestItemName(LEGENDARY_PATHS[0]!.quests[12]!, "Golden Heart Crystal")).toBe(true);
    expect(matchesQuestItemName(LEGENDARY_PATHS[1]!.quests[14]!, "Ultra Trophy 3000")).toBe(true);
    expect(matchesQuestItemName(LEGENDARY_PATHS[4]!.quests[0]!, "Iron Bars")).toBe(true);
  });

  test("advances each objective only when its type and item match", () => {
    const state = newLegendaryState();
    state.active = 0;
    expect(creditLegendary(state, "break_blocks", 500)).toBe(0);
    expect(creditLegendary(state, "deliver", 100, "Lava")).toBe(0);
    expect(creditLegendary(state, "deliver", 800, "Sand")).toBe(500);
    expect(state.paths[0]!.stage).toBe(1);
    expect(state.paths[0]!.value).toBe(0);
    expect(creditLegendary(state, "break_blocks", 5000)).toBe(5000);
    expect(state.paths[0]!.stage).toBe(2);
  });

  test("all supplied Legendary objective chains advance in order", () => {
    LEGENDARY_PATHS.forEach((path, pathIndex) => {
      const state = newLegendaryState();
      state.active = pathIndex;
      path.quests.forEach((objective, stage) => {
        expect(state.paths[pathIndex]!.stage).toBe(stage);
        expect(creditLegendary(state, objective.kind, objective.target, objective.itemName)).toBe(objective.target);
        expect(state.paths[pathIndex]!.stage).toBe(stage + 1);
      });
      expect(state.paths[pathIndex]!.claimed).toBe(false);
    });
  });

  test("migrates old six-path saves without applying incompatible counters", () => {
    const restored = loadLegendaryState({
      active: 5,
      paths: [
        { stage: 10, claimed: true },
        {},
        {},
        {},
        {},
        { stage: 4, gems: 99 },
      ],
    });
    expect(restored.active).toBe(0);
    expect(restored.paths[0]).toMatchObject({ stage: 0, value: 0, claimed: false });
    expect(restored.paths[2]!.claimed).toBe(true);
    expect(restored.paths[2]!.rewarded).toBe(true);
  });

  test("persists progress and title claim through the quest blob", () => {
    const player = { gems: 50000, setGems(value: number) { this.gems = value; }, scheduleInventorySave() {} } as unknown as Player;
    const quests = new QuestController(player);
    expect(quests.selectLegendary(0)).toBe("selected");
    quests.recordLegendary("deliver", 120, "Sand");
    const restored = new QuestController(player);
    restored.load(quests.serialize());
    expect(restored.legendary.active).toBe(0);
    expect(restored.legendary.paths[0]!.value).toBe(120);
    restored.legendary.paths[0]!.stage = LEGENDARY_PATHS[0]!.quests.length;
    restored.legendary.paths[0]!.claimed = true;
    restored.legendary.paths[0]!.rewarded = true;
    const reconnected = new QuestController(player);
    reconnected.load(restored.serialize());
    expect(reconnected.legendary.paths[0]!.claimed).toBe(true);
    const avatar = Object.create(Player.prototype) as Player;
    avatar.displayName = "Eray";
    avatar.quests = reconnected;
    expect(avatar.displayName).toBe("Eray of Legend");
  });

  test("keeps claimed rewards and charges only once when changing paths", () => {
    const player = { gems: 70000, setGems(value: number) { this.gems = value; }, scheduleInventorySave() {} } as unknown as Player;
    const quests = new QuestController(player);
    expect(quests.selectLegendary(0)).toBe("selected");
    expect(player.gems).toBe(20000);
    quests.recordLegendary("deliver", 100, "Sand");
    expect(quests.selectLegendary(0)).toBe("current");
    expect(quests.selectLegendary(1)).toBe("selected");
    expect(player.gems).toBe(10000);
    expect(quests.legendary.paths[0]).toEqual({ stage: 0, value: 0, claimed: false });
    expect(quests.selectLegendary(0)).toBe("selected");
    expect(player.gems).toBe(0);
  });

  test("Ringmaster offers ten persisted random tasks and tracks the active objective", () => {
    const ring = createRingmasterState(() => 0);
    expect(ring.active).toBe(true);
    expect(ring.tasks).toHaveLength(10);
    const first = ring.tasks[0]!;
    expect(creditRingmaster(ring, "earn_xp", 100)).toBe(0);
    expect(creditRingmaster(ring, first.kind, first.target * 2)).toBe(first.target);
    expect(ring.value).toBe(first.target);
    expect(loadRingmasterState(JSON.parse(JSON.stringify(ring)))).toMatchObject({ active: true, stage: 0, value: first.target });
    expect(loadRingmasterState({ active: true, tasks: [{ kind: "eval", target: 1 }] }).active).toBe(false);
    expect(newRingmasterState().tasks).toHaveLength(0);
  });

  test("Ringmaster starts only after consuming ten Golden Tickets", () => {
    const inventory = new PlayerInventory();
    inventory.addItem(1898, 10);
    const player = {
      gems: 0,
      level: 20,
      inventory,
      scheduleInventorySave() {},
      removeItemInven(id: number, amount: number) { return inventory.removeItem(id, amount); },
      addItemInven(id: number, amount: number) { return inventory.addItem(id, amount); },
    } as unknown as Player;
    const lowLevelQuests = new QuestController({ ...player, level: 19 } as unknown as Player);
    expect(lowLevelQuests.startRingmaster()).toBe("level_required");
    expect(inventory.getAmount(1898)).toBe(10);
    const quests = new QuestController(player);
    expect(quests.startRingmaster(() => 0)).toBe("started");
    expect(inventory.getAmount(1898)).toBe(0);
    expect(quests.ringmaster.tasks).toHaveLength(10);
    expect(quests.startRingmaster()).toBe("active");
  });

  test("Ringmaster NPC opens a valid quest start dialog", () => {
    setEventActive("carnival", true);
    let dialog = "";
    const tile = { x: 2, y: 3, fg: 1900 };
    const world = { getTileAt: (x: number, y: number) => x === 2 && y === 3 ? tile : undefined };
    const inventory = new PlayerInventory();
    const player = {
      world,
      inventory,
      level: 20,
      scheduleInventorySave() {},
      variants: { sendOnDialogRequest(value: string) { dialog = value; }, sendOnConsoleMessage() {} },
    } as unknown as Player;
    player.quests = new QuestController(player);
    openRingmaster(player, world as never, 2, 3);
    expect(dialog).toContain("The Ringmaster");
    expect(dialog).toContain("10 Golden Tickets");
    setEventActive("carnival", false);
  });

  test("Legendary Wizard opens the supplied journey list", () => {
    let dialog = "";
    const tile = { x: 3, y: 4, fg: 1790 };
    const world = { getTileAt: (x: number, y: number) => x === 3 && y === 4 ? tile : undefined };
    const player = {
      world,
      gems: 0,
      scheduleInventorySave() {},
      setGems(value: number) { this.gems = value; },
      variants: { sendOnDialogRequest(value: string) { dialog = value; } },
    } as unknown as Player;
    player.quests = new QuestController(player);
    openLegendaryWizard(player, world as never, 3, 4);
    expect(dialog).toContain("Quest For Honor");
    expect(dialog).toContain("Quest Of The Mech");
    expect(dialog).toContain("50,000 gems");
  });

  test("registers the Growganoth and Carnival shortcut commands", () => {
    expect(commands.get("sacrifice")?.usage).toBe("/sacrifice");
    expect(commands.get("tickets")?.usage).toBe("/tickets");
    expect(commands.get("carnival")).toBeDefined();
    expect(commands.get("halloween")).toBeDefined();
  });

  test("event controls are idempotent and rewards match their gameplay hooks", () => {
    expect(SERVER_EVENTS.summerfest.rewardNames).toContain("Embers");
    expect(SERVER_EVENTS.harvest.rewardNames).toContain("Balance Mooncake");
    expect(setEventActive("halloween", true)).toBe(true);
    expect(isEventActive("halloween")).toBe(true);
    expect(setEventActive("halloween", true)).toBe(false);
    expect(setEventActive("halloween", false)).toBe(true);
    expect(isEventActive("halloween")).toBe(false);
  });
});
