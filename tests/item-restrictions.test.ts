import { expect, test } from "bun:test";
import { hasUntradeableFlag, isRestrictedItem, isRestrictedItemForPlayer, isRestrictedItemWithFlags } from "../src/game/item/item-restrictions";
import { loadItemsWiki } from "../src/game/item/item-wiki";
import { getWearableModIds, computeStats } from "../src/game/player/play-mods";
import { BlockFlags } from "../src/game/world/constants";
import { dialogs } from "../src/game/network/dialog-handler";
import "../src/game/network/item-dialogs";
import type { Player } from "../src/game/player";
import { TextParser } from "../src/utils/text-parser";

const restrictedIds = [
  14440, 12334, 13034, 4958, 13808, 1138, 2488, 1398, 1468, 18,
  2142, 1228, 8016, 2140, 13788, 1024, 13358, 14728, 12142, 3308,
  1784, 3310, 13224, 5640, 13558, 4398, 3306, 11428, 13506, 1928,
  9698, 1926, 1922, 1924, 1930, 4396, 7626, 1466, 2138, 11408,
  32, 1932,
];

test("the Untradable item flag is recognized for any item id", () => {
  expect(hasUntradeableFlag(BlockFlags.UNTRADEABLE)).toBe(true);
  expect(hasUntradeableFlag(BlockFlags.UNTRADEABLE | BlockFlags.DROPLESS)).toBe(true);
  expect(hasUntradeableFlag(BlockFlags.DROPLESS)).toBe(false);
  expect(isRestrictedItemWithFlags(9999, BlockFlags.UNTRADEABLE)).toBe(true);
  expect(isRestrictedItemWithFlags(9999, BlockFlags.DROPLESS)).toBe(false);
});

test("only developers bypass restricted-item rules", () => {
  expect(isRestrictedItemForPlayer(14440, { isDeveloper: false })).toBe(true);
  expect(isRestrictedItemForPlayer(14440, { isDeveloper: true })).toBe(false);
  expect(isRestrictedItemForPlayer(242, { isDeveloper: false })).toBe(false);
});

test("recognized wiki effects are applied to worn items", async () => {
  await loadItemsWiki();
  const goldenPickaxeMods = getWearableModIds(1438);
  expect(goldenPickaxeMods).toContain("wiki_punch_damage");
  const stats = computeStats(goldenPickaxeMods.map((id) => ({ id, expiresAt: 0 })));
  expect(stats.punchDamage).toBe(8);

  const forceRingMods = getWearableModIds(1874);
  expect(forceRingMods).toContain("wiki_punch_damage");
  expect(forceRingMods).toContain("wiki_punch_power");
});

test("all listed items reject forged drop requests without losing inventory", async () => {
  const messages: string[] = [];
  let removed = 0;
  let dropped = 0;
  const player = {
    inventory: { getAmount: () => 1 },
    sendTextBubble: (message: string) => messages.push(message),
    removeItemInven: () => { removed++; },
    state: { x: 64, y: 64, rotatedLeft: false },
    world: { isSolid: () => false, drop: () => { dropped++; } },
    sendClothesToWorld: () => {},
  } as unknown as Player;
  for (const id of restrictedIds) {
    expect(isRestrictedItem(id)).toBe(true);
    await dialogs.get("drop_end")!(player, new TextParser(`itemID|${id}\ndrop_count|1`));
    expect(messages.at(-1)).toContain("cannot be dropped");
  }
  expect(removed).toBe(0);
  expect(dropped).toBe(0);
  expect(isRestrictedItem(242)).toBe(false);
});
