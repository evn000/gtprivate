import { describe, expect, test } from "bun:test";
import { TextParser } from "../src/utils/text-parser";
import { handleDialogReturn } from "../src/game/network/dialog-handler";
import { openLegendaryWizard } from "../src/game/quests/legendary-dialog";
import { creditLegendary, LEGENDARY_PATHS, loadLegendaryState, newLegendaryState } from "../src/game/quests/legendary";
import { QuestController } from "../src/game/quests/quest-state";
import { Player } from "../src/game/player";
import { otherProfileDialog } from "../src/game/network/profile-dialogs";

describe("legendary quests", () => {
  test("all paths have ten quests and the correct rewards", () => {
    expect(LEGENDARY_PATHS.map((path) => path.reward)).toEqual([1780, 1782, 1784, 2592, 7734, null]);
    expect(LEGENDARY_PATHS.map((path) => path.quests.length)).toEqual([10, 10, 10, 10, 10, 10]);
  });

  test("all sixty stages advance only after their requirements are met", () => {
    for (const [index, path] of LEGENDARY_PATHS.entries()) {
      const state = newLegendaryState();
      state.active = index;
      path.quests.forEach((requirement, stage) => {
        expect(state.paths[index]!.stage).toBe(stage);
        for (const metric of ["blocks", "seeds", "gems"] as const) {
          if (requirement[metric]) creditLegendary(state, metric, requirement[metric]!);
        }
        expect(state.paths[index]!.stage).toBe(stage + 1);
      });
      expect(state.paths[index]!.claimed).toBe(false);
    }
  });

  test("requires every component and advances sequentially without carrying excess", () => {
    const state = newLegendaryState();
    state.active = 4;
    expect(creditLegendary(state, "blocks", 12000)).toBe(10000);
    expect(state.paths[4]!.stage).toBe(0);
    expect(creditLegendary(state, "seeds", 4999)).toBe(4999);
    expect(state.paths[4]!.stage).toBe(0);
    creditLegendary(state, "seeds", 1);
    expect(state.paths[4]).toEqual({ stage: 1, blocks: 0, seeds: 0, gems: 0, claimed: false });
    expect(creditLegendary(state, "blocks", 1)).toBe(0);
  });

  test("persists progress and claimed title through the real quest blob", () => {
    const player = { gems: 50000, setGems(value: number) { this.gems = value; }, scheduleInventorySave() {} } as unknown as Player;
    const quests = new QuestController(player);
    quests.selectLegendary(5);
    quests.recordLegendary("gems", 1200);
    const restored = new QuestController(player);
    restored.load(quests.serialize());
    expect(restored.legendary.active).toBe(5);
    expect(restored.legendary.paths[5]!.gems).toBe(1200);
    restored.legendary.paths[5]!.stage = 10;
    restored.legendary.paths[5]!.claimed = true;
    const reconnected = new QuestController(player);
    reconnected.load(restored.serialize());
    expect(reconnected.legendary.paths[5]!.claimed).toBe(true);
    const avatar = Object.create(Player.prototype) as Player;
    avatar.displayName = "Eray";
    avatar.quests = reconnected;
    expect(avatar.displayName).toBe("Eray of Legend");
    expect(avatar.tankIDName).toBeUndefined();
    avatar.displayName = "NewName";
    expect(avatar.displayName).toBe("NewName of Legend");
  });

  test("path selection charges once and resets abandoned and previously saved progress", () => {
    const player = { gems: 69999, setGems(value: number) { this.gems = value; }, scheduleInventorySave() {} } as unknown as Player;
    const quests = new QuestController(player);
    expect(quests.selectLegendary(-1)).toBe("invalid");
    expect(quests.selectLegendary(0)).toBe("selected");
    expect(player.gems).toBe(19999);
    expect(quests.selectLegendary(0)).toBe("current");
    expect(player.gems).toBe(19999);
    quests.recordLegendary("blocks", 123);
    quests.legendary.paths[1]!.stage = 3;
    quests.legendary.paths[1]!.seeds = 20;
    expect(quests.selectLegendary(1)).toBe("selected");
    expect(player.gems).toBe(9999);
    expect(quests.legendary.paths[0]).toEqual({ stage: 0, blocks: 0, seeds: 0, gems: 0, claimed: false });
    expect(quests.legendary.paths[1]).toEqual({ stage: 0, blocks: 0, seeds: 0, gems: 0, claimed: false });
    quests.recordLegendary("seeds", 5);
    expect(quests.selectLegendary(0)).toBe("insufficient");
    expect(quests.legendary.active).toBe(1);
    expect(quests.legendary.paths[1]!.seeds).toBe(5);
    expect(player.gems).toBe(9999);
    player.gems = 10000;
    expect(quests.selectLegendary(0)).toBe("selected");
    expect(quests.legendary.paths[1]!.seeds).toBe(0);
    expect(player.gems).toBe(0);
    const restored = new QuestController(player);
    restored.load(quests.serialize());
    expect(restored.legendary.active).toBe(0);
    expect(restored.legendary.paths[1]!.stage).toBe(0);
  });

  test("rejects malformed saved counters and an unearned claimed flag", () => {
    const saved = newLegendaryState();
    saved.paths[0]!.claimed = true;
    saved.paths[0]!.blocks = 999999;
    const restored = loadLegendaryState(saved);
    expect(restored.paths[0]!.claimed).toBe(false);
    expect(restored.paths[0]!.blocks).toBe(5000);
  });

  test("wizard validates session and charges only a valid gem contribution", async () => {
    let saves = 0;
    let dialog = "";
    const tile = { x: 3, y: 4, fg: 1790 };
    const world = { getTileAt: (x: number, y: number) => x === 3 && y === 4 ? tile : undefined };
    const player = {
      world, gems: 40000, scheduleInventorySave() {}, saveToDatabase: async () => { saves++; },
      setGems(value: number) { this.gems = value; }, sendTextBubble() {},
      variants: { sendOnDialogRequest: (value: string) => { dialog = value; } },
    } as unknown as Player;
    player.quests = new QuestController(player);
    const submit = (button: string, gems = "", x = 3) => handleDialogReturn(player, new TextParser(`dialog_name|legendary_wizard\ntilex|${x}\ntiley|4\nbuttonClicked|${button}\ngems|${gems}`));
    await submit("path_5");
    expect(player.quests.legendary.active).toBeNull();
    openLegendaryWizard(player, world as never, 3, 4);
    expect(dialog).toContain("Legendary Title");
    expect(dialog).toContain("add_button_with_icon|path_0|Legendbot-009|left|1780|");
    expect(dialog).toContain("50,000 gems");
    await submit("confirm_path");
    expect(player.quests.legendary.active).toBeNull();
    await submit("path_5");
    expect(dialog).toContain("Confirm and pay 50,000 gems");
    await submit("confirm_path");
    expect(player.gems).toBe(40000);
    expect(player.quests.legendary.active).toBeNull();
    player.gems = 90000;
    await submit("path_5");
    await submit("confirm_path");
    expect(player.gems).toBe(40000);
    expect(player.quests.legendary.active).toBe(5);
    expect(dialog).toContain("Pay gems to the wizard: 0 / 30,000");
    expect(dialog).toContain("These gems are spent");
    await submit("contribute", "30000", 2);
    await submit("contribute", "30001");
    await submit("contribute", "2abc");
    expect(player.gems).toBe(40000);
    await submit("contribute", "30000");
    expect(player.gems).toBe(10000);
    expect(player.quests.legendary.paths[5]!.stage).toBe(1);
    expect(dialog).toContain("Break blocks: 0 / 10,000");
    expect(saves).toBe(2);
  });

  test("claims rewards once and refuses early or full-backpack claims", async () => {
    const tile = { x: 3, y: 4, fg: 1790 };
    let room = false;
    let awarded = 0;
    let broadcasts = 0;
    const world = {
      getTileAt: () => tile,
      broadcastVariant: () => { broadcasts++; },
    };
    const player = {
      world, netID: 1, gems: 80000, setGems(value: number) { this.gems = value; }, scheduleInventorySave() {}, saveToDatabase: async () => {},
      inventory: { canAddItem: () => room },
      addItemInven: () => { awarded++; return 1; },
      sendTextBubble() {}, variants: { sendOnDialogRequest() {}, sendOnConsoleMessage() {} },
    } as unknown as Player;
    player.quests = new QuestController(player);
    const submit = (button: string) => handleDialogReturn(player, new TextParser(`dialog_name|legendary_wizard\ntilex|3\ntiley|4\nbuttonClicked|${button}`));
    openLegendaryWizard(player, world as never, 3, 4);
    await submit("path_0");
    await submit("confirm_path");
    await submit("claim");
    expect(awarded).toBe(0);
    player.quests.legendary.paths[0]!.stage = 10;
    await submit("claim");
    expect(player.quests.legendary.paths[0]!.claimed).toBe(false);
    room = true;
    await submit("claim");
    await submit("claim");
    expect(awarded).toBe(1);
    expect(player.quests.legendary.paths[0]!.claimed).toBe(true);
    await submit("path_5");
    await submit("confirm_path");
    player.quests.legendary.paths[5]!.stage = 10;
    await submit("claim");
    expect(player.quests.legendary.paths[5]!.claimed).toBe(true);
    expect(broadcasts).toBe(1);
    await submit("path_0");
    await submit("confirm_path");
    expect(player.quests.legendary.paths[5]).toMatchObject({ stage: 0, claimed: false, rewarded: true });
    expect(player.quests.legendary.paths[0]).toMatchObject({ stage: 0, claimed: false, rewarded: true });
    const restored = new QuestController(player);
    restored.load(player.quests.serialize());
    player.quests = restored;
    const avatar = Object.create(Player.prototype) as Player;
    avatar.displayName = "Eray";
    avatar.quests = restored;
    expect(avatar.displayName).toBe("Eray of Legend");
    restored.legendary.paths[0]!.stage = 10;
    await submit("claim");
    expect(awarded).toBe(1);
  });

  test("wrench moderation buttons precede social actions", () => {
    const world = { getOwnerPlayerId: () => 1, isWorldAdmin: () => false };
    const viewer = { playerId: 1, world, isModerator: false } as unknown as Player;
    const target = { netID: 2, level: 1, formattedName: "Name", world } as unknown as Player;
    const dialog = otherProfileDialog(target, viewer);
    expect(dialog.indexOf("world_pull")).toBeLessThan(dialog.indexOf("trade"));
    expect(dialog.indexOf("world_ban")).toBeLessThan(dialog.indexOf("trade"));
  });
});
