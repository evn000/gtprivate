import { beforeAll, afterEach, expect, mock, test } from "bun:test";
import { sql } from "kysely";
import { db } from "../src/database/db";
import { PlayerInventory } from "../src/game/player/inventory";
import { serverManager } from "../src/game/server/server-manager";
import { worldManager } from "../src/game/world/world-manager";
import { World } from "../src/game/world/world";
import { dialogs } from "../src/game/network/dialog-handler";
import { TextParser } from "../src/utils/text-parser";
import type { Player } from "../src/game/player";

mock.module("../src/game/item/item-utils", () => ({ getItem: (id: number) => id === 1424 ? { id, name: "World Key", maxAmount: 200 } : ((id >= 242 && id <= 280 && id % 2 === 0) || id === 14440) ? { id, name: `Item ${id}`, maxAmount: 200, ...(id === 242 ? { type: 3 } : {}) } : undefined }));
const { requestTrade, cancelTrade } = await import("../src/game/network/trade");
const { grantWorldKey, getWorldKeyName } = await import("../src/game/world/world-key");

beforeAll(async () => {
  await sql`CREATE TABLE IF NOT EXISTS players (id INTEGER PRIMARY KEY, inventory BLOB, updated_at TEXT, deleted_at TEXT)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS social_ignores (player_id INTEGER, ignored_id INTEGER)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS world_keys (world_name TEXT PRIMARY KEY NOT NULL, holder_player_id INTEGER NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`.execute(db);
});
afterEach(async () => {
  serverManager.players.clear();
  await sql`DELETE FROM players WHERE id IN (990001, 990002)`.execute(db);
  await sql`DELETE FROM world_keys WHERE world_name = 'KEYWORLD' OR holder_player_id IN (990001, 990002)`.execute(db);
  worldManager.worlds.delete("KEYWORLD");
});

function fixture(id: number, world: object) {
  const messages: string[] = [];
  const overlays: string[] = [];
  const events: string[] = [];
  const inventory = new PlayerInventory();
  const player = { id: `trade-${id}`, playerId: id, tankIDName: `Player${id}`, world, inventory, canCommitInventoryExchange: true,
    variants: {
      sendOnDialogRequest: (s: string, delay?: number) => { messages.push(s); events.push(`dialog:${delay}`); },
      sendOnConsoleMessage: (s: string) => { messages.push(s); events.push(`console:${s}`); },
      sendOnTextOverlay: (s: string) => { overlays.push(s); events.push(`overlay:${s}`); },
    }, sendInventory: () => {} } as unknown as Player;
  serverManager.players.set(player.id, player);
  return { player, messages, overlays, events };
}
function field(message: string, name: string): string {
  return new RegExp(`embed_data\\|${name}\\|([^\\n]+)`).exec(message)?.[1] ?? "";
}
function reply(name: string, player: Player, dialog: string, button: string, extra = "") {
  const id = field(dialog, name === "trade_request" ? "request_id" : "trade_id");
  const key = name === "trade_request" ? "request_id" : "trade_id";
  return dialogs.get(name)!(player, new TextParser(`${key}|${id}\nrevision|${field(dialog, "revision")}\nbuttonClicked|${button}\n${extra}`));
}
async function setup() {
  const world = {};
  const a = fixture(990001, world), b = fixture(990002, world);
  a.player.inventory.items.set(242, 10); b.player.inventory.items.set(244, 7);
  await sql`INSERT INTO players (id, inventory) VALUES (${a.player.playerId}, ${a.player.inventory.toBuffer()}), (${b.player.playerId}, ${b.player.inventory.toBuffer()})`.execute(db);
  await requestTrade(a.player, b.player);
  await reply("trade_request", b.player, b.messages.at(-1)!, "accept");
  return { a, b };
}
async function setOffer(player: Player, messages: string[], id: number, amount: number) {
  await reply("player_trade", player, messages.at(-1)!, `pick_${id}`);
  await reply("player_trade", player, messages.at(-1)!, "set_offer", `amount|${amount}`);
}

test("restricted items are hidden and forged offers are rejected", async () => {
  const { a, b } = await setup();
  a.player.inventory.items.set(14440, 2);
  await reply("player_trade", a.player, a.messages.at(-1)!, "open_inventory");
  expect(a.messages.at(-1)).not.toContain("pick_14440");
  expect(a.messages.at(-1)).toContain("pick_242");
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_14440");
  expect(a.messages.at(-2)).toContain("cannot offer");
  await reply("player_trade", a.player, a.messages.at(-1)!, "set_offer", "amount|1");
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(14440)).toBe(2);
  expect(b.player.inventory.getAmount(14440)).toBe(0);
});

test("both players explicitly accept the same offers before an atomic exchange", async () => {
  const { a, b } = await setup();
  await setOffer(a.player, a.messages, 242, 3);
  const stale = b.messages.at(-1)!;
  await setOffer(b.player, b.messages, 244, 2);
  await reply("player_trade", b.player, stale, "accept");
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(7);
  expect(a.player.inventory.getAmount(244)).toBe(2);
  expect(b.player.inventory.getAmount(242)).toBe(3);
  expect(b.player.inventory.getAmount(244)).toBe(5);
  const rows = await sql<{ id: number; inventory: Uint8Array }>`SELECT id, inventory FROM players WHERE id IN (990001, 990002) ORDER BY id`.execute(db);
  for (const [i, p] of [a.player, b.player].entries()) expect(JSON.parse(new TextDecoder().decode(rows.rows[i]!.inventory))).toEqual(p.inventory.serialize());
});

test("stale offers and confirmations refresh without changing the trade", async () => {
  const { a, b } = await setup();
  const stale = b.messages.at(-1)!;
  await setOffer(a.player, a.messages, 242, 3);
  const aMessageCount = a.messages.length;
  await reply("player_trade", b.player, stale, "pick_244");
  expect(b.messages.at(-2)).toContain("changed");
  expect(b.messages.at(-1)).toContain("3 x Item 242");
  expect(b.messages.at(-1)).toContain("Your offer (0/4)");
  expect(a.messages).toHaveLength(aMessageCount);
  await reply("player_trade", b.player, stale, "accept");
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(7);
});

test("invalid offers reopen the trade so the player can try again", async () => {
  const { a } = await setup();
  await setOffer(a.player, a.messages, 242, 99);
  expect(a.messages.at(-2)).toContain("cannot offer");
  expect(a.messages.at(-1)).toContain("end_dialog|player_trade|");
  await setOffer(a.player, a.messages, 242, 3);
  expect(a.messages.at(-1)).toContain("3 x Item 242");
});

test("forged offers and trade confirmation after a player leaves do not transfer items", async () => {
  const { a, b } = await setup();
  await setOffer(a.player, a.messages, 242, 99);
  expect(a.messages.at(-2)).toContain("cannot offer");
  const dialog = b.messages.at(-1)!;
  b.player.world = null;
  await reply("player_trade", b.player, dialog, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  expect(b.player.inventory.getAmount(244)).toBe(7);
});

test("a failed second database update rolls back the first", async () => {
  const { a, b } = await setup();
  await setOffer(a.player, a.messages, 242, 3);
  await setOffer(b.player, b.messages, 244, 2);
  await sql`DELETE FROM players WHERE id = ${b.player.playerId}`.execute(db);
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  const result = await sql<{ inventory: Uint8Array }>`SELECT inventory FROM players WHERE id = ${a.player.playerId}`.execute(db);
  expect(JSON.parse(new TextDecoder().decode(result.rows[0]!.inventory)).items).toEqual([[242, 10]]);
});

test("pending saves block exchange and both players must accept again", async () => {
  const { a, b } = await setup();
  await setOffer(a.player, a.messages, 242, 3);
  (a.player as unknown as { canCommitInventoryExchange: boolean }).canCommitInventoryExchange = false;
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  expect(a.overlays.at(-1)).toContain("Both players must accept again");
  expect(b.overlays.at(-1)).toContain("Both players must accept again");
  (a.player as unknown as { canCommitInventoryExchange: boolean }).canCommitInventoryExchange = true;
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(7);
});

test("leaving invalidates an existing trade even after returning", async () => {
  const { a, b } = await setup();
  await setOffer(a.player, a.messages, 242, 3);
  const oldDialog = b.messages.at(-1)!;
  cancelTrade(a.player);
  await reply("player_trade", b.player, oldDialog, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  expect(b.player.inventory.getAmount(242)).toBe(0);
});

test("offer additions, amount changes, and removals push immediate alerts to the waiting partner", async () => {
  const { a, b } = await setup();
  await setOffer(a.player, a.messages, 242, 3);
  expect(b.overlays.at(-1)).toContain("Player990001 added 3 x Item 242");
  expect(b.messages.at(-2)).toContain("added 3 x Item 242");
  expect(b.messages.at(-1)).toContain("3 x Item 242");
  expect(b.events.slice(-3)[0]).toContain("console:");
  expect(b.events.slice(-3)[1]).toBe("dialog:0");
  expect(b.events.slice(-3)[2]).toContain("overlay:");
  await setOffer(a.player, a.messages, 242, 5);
  expect(b.overlays.at(-1)).toContain("changed Item 242 to 5");
  expect(b.messages.at(-1)).toContain("5 x Item 242");
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_242");
  await reply("player_trade", a.player, a.messages.at(-1)!, "remove_offer");
  expect(b.overlays.at(-1)).toContain("removed Item 242");
  expect(b.messages.at(-1)).toContain("Their offer (0/4)");
});

test("acceptance alerts are immediate, truthful, and withdrawn when a player starts editing", async () => {
  const { a, b } = await setup();
  await setOffer(a.player, a.messages, 242, 3);
  const stale = a.messages.at(-1)!;
  await reply("player_trade", a.player, stale, "accept");
  expect(b.overlays.at(-1)).toContain("Player990001 accepted the trade");
  expect(b.messages.at(-1)).toContain("The other player accepted the trade");
  const alertCount = b.overlays.length;
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  expect(b.overlays).toHaveLength(alertCount);
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_242");
  expect(b.overlays.at(-1)).toContain("withdrew their acceptance");
  expect(b.messages.at(-1)).not.toContain("The other player accepted the trade");
  await reply("player_trade", a.player, stale, "accept");
  expect(b.overlays).toHaveLength(alertCount + 1);
  expect(a.player.inventory.getAmount(242)).toBe(10);
});

test("both players can exchange four different items and see each update immediately", async () => {
  const { a, b } = await setup();
  const aItems = [242, 246, 248, 250], bItems = [244, 252, 254, 256];
  for (const id of aItems) a.player.inventory.items.set(id, 10);
  for (const id of bItems) b.player.inventory.items.set(id, 10);
  for (const [index, id] of aItems.entries()) {
    await setOffer(a.player, a.messages, id, index + 1);
    expect(b.messages.at(-1)).toContain(`${index + 1} x Item ${id}`);
    expect(a.messages.at(-1)).toContain(`add_button_with_icon|pick_${id}|`);
  }
  for (const [index, id] of bItems.entries()) {
    await setOffer(b.player, b.messages, id, index + 1);
    expect(a.messages.at(-1)).toContain(`${index + 1} x Item ${id}`);
  }
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  for (const [index, id] of aItems.entries()) {
    expect(a.player.inventory.getAmount(id)).toBe(10 - index - 1);
    expect(b.player.inventory.getAmount(id)).toBe(index + 1);
  }
  for (const [index, id] of bItems.entries()) {
    expect(b.player.inventory.getAmount(id)).toBe(10 - index - 1);
    expect(a.player.inventory.getAmount(id)).toBe(index + 1);
  }
});

test("the four-item limit, editing, removal, and renewed acceptance are enforced", async () => {
  const { a, b } = await setup();
  for (const id of [242, 246, 248, 250, 252]) a.player.inventory.items.set(id, 10);
  for (const id of [242, 246, 248, 250]) await setOffer(a.player, a.messages, id, 2);
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_252");
  expect(a.messages.at(-2)).toContain("at most four");
  expect(b.messages.at(-1)).toContain("Their offer (4/4)");
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  await setOffer(a.player, a.messages, 242, 3);
  expect(b.messages.at(-1)).toContain("3 x Item 242");
  expect(b.messages.at(-1)).toContain("You: not accepted; Them: not accepted");
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_246");
  await reply("player_trade", a.player, a.messages.at(-1)!, "remove_offer");
  expect(b.messages.at(-1)).toContain("Their offer (3/4)");
  expect(b.messages.at(-1)).not.toContain("2 x Item 246");
  await setOffer(a.player, a.messages, 252, 4);
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(7);
  expect(b.player.inventory.getAmount(252)).toBe(4);
  expect(b.player.inventory.getAmount(246)).toBe(0);
});

test("forged selections, changed inventory, and full backpacks cannot complete a trade", async () => {
  const { a, b } = await setup();
  await reply("player_trade", a.player, a.messages.at(-1)!, "set_offer", "item_id|242\namount|10");
  expect(a.messages.at(-1)).toContain("Your offer (0/4)");
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_246");
  expect(a.messages.at(-2)).toContain("cannot offer");
  await setOffer(a.player, a.messages, 242, 3);
  b.player.inventory.max = 1;
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
  expect(b.player.inventory.getAmount(242)).toBe(0);
  expect(b.messages.at(-1)).toContain("do not fit");
});

test("an offered item can still be removed if it is no longer owned", async () => {
  const { a, b } = await setup();
  await setOffer(a.player, a.messages, 242, 3);
  a.player.inventory.items.delete(242);
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_242");
  await reply("player_trade", a.player, a.messages.at(-1)!, "remove_offer");
  expect(b.messages.at(-1)).toContain("Their offer (0/4)");
});

test("the item picker paginates eligible inventory and keeps selection during partner updates", async () => {
  const { a, b } = await setup();
  for (let id = 242; id <= 270; id += 2) a.player.inventory.items.set(id, 3);
  await reply("player_trade", a.player, a.messages.at(-1)!, "open_inventory");
  await reply("player_trade", a.player, a.messages.at(-1)!, "next_page");
  expect(a.messages.at(-1)).toContain("select an item (2/2)");
  expect(a.messages.at(-1)).toContain("add_button_with_icon|pick_270|");
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_270");
  const editingDialog = a.messages.at(-1)!;
  await setOffer(b.player, b.messages, 244, 2);
  expect(a.messages).toContain(editingDialog);
  expect(a.overlays.at(-1)).toContain("added 2 x Item 244");
  await reply("player_trade", a.player, editingDialog, "set_offer", "amount|2");
  expect(a.messages.at(-1)).toContain("Set amount: Item 270");
  expect(a.messages.at(-1)).toContain("2 x Item 244");
  expect(a.messages.at(-1)).toContain("|amount|Amount:|2|3|");
  await reply("player_trade", a.player, a.messages.at(-1)!, "set_offer", "amount|2");
  expect(b.messages.at(-1)).toContain("2 x Item 270");
});

test("the picker, amount shortcuts, and acceptance withdrawal work together", async () => {
  const { a, b } = await setup();
  await reply("player_trade", a.player, a.messages.at(-1)!, "open_inventory");
  expect(a.messages.at(-1)).toContain("select an item (1/1)");
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_242");
  await reply("player_trade", a.player, a.messages.at(-1)!, "set_max");
  expect(b.messages.at(-1)).toContain("10 x Item 242");
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_242");
  await reply("player_trade", a.player, a.messages.at(-1)!, "set_one");
  expect(b.messages.at(-1)).toContain("1 x Item 242");
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  await reply("player_trade", a.player, a.messages.at(-1)!, "withdraw");
  expect(b.overlays.at(-1)).toContain("withdrew their acceptance");
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");
  expect(a.player.inventory.getAmount(242)).toBe(10);
});

test("World Key trade transfers inventory and the matching world's ownership", async () => {
  const world = new World({
    name: "KEYWORLD",
    width: 100,
    height: 60,
    blocks: [{
      fg: 242,
      bg: 0,
      x: 10,
      y: 10,
      flags: 1,
      lock: { ownerPlayerId: 990001, permission: 0, adminIds: [], adminLimited: false, ignoreEmptyAir: false, ownedTiles: [] },
      worldLockData: { bpm: 100, customMusicBlocksDisabled: false, invisMusicBlocks: false, minLevel: 1 },
    }],
    dropped: { uid: 0, items: [] },
    weather: { id: 41 },
    worldLockIndex: 0,
  });
  world.markDirty = () => {};
  world.refreshNameColors = () => {};
  worldManager.worlds.set(world.name, world);
  const a = fixture(990001, world), b = fixture(990002, world);
  Object.defineProperty(world, "players", { value: [], configurable: true });
  a.player.inventory.items.set(1424, 1);
  await sql`INSERT INTO players (id, inventory) VALUES (${a.player.playerId}, ${a.player.inventory.toBuffer()}), (${b.player.playerId}, ${b.player.inventory.toBuffer()})`.execute(db);
  await sql`INSERT INTO world_keys (world_name, holder_player_id) VALUES ('KEYWORLD', ${a.player.playerId})`.execute(db);

  await requestTrade(a.player, b.player);
  await reply("trade_request", b.player, b.messages.at(-1)!, "accept");
  await reply("player_trade", a.player, a.messages.at(-1)!, "open_inventory");
  expect(a.messages.at(-1)).toContain("World Key (KEYWORLD)");
  await reply("player_trade", a.player, a.messages.at(-1)!, "pick_1424");
  await reply("player_trade", a.player, a.messages.at(-1)!, "set_offer", "amount|1");
  await reply("player_trade", a.player, a.messages.at(-1)!, "accept");
  await reply("player_trade", b.player, b.messages.at(-1)!, "accept");

  expect(a.player.inventory.getAmount(1424)).toBe(0);
  expect(b.player.inventory.getAmount(1424)).toBe(1);
  expect(world.getOwnerPlayerId()).toBe(b.player.playerId);
  const holder = await sql<{ holder_player_id: number }>`SELECT holder_player_id FROM world_keys WHERE world_name = 'KEYWORLD'`.execute(db);
  expect(holder.rows[0]?.holder_player_id).toBe(b.player.playerId);
});

test("wrench-issued World Keys are persisted and cannot be duplicated", async () => {
  const owner = fixture(990001, {});
  await sql`INSERT INTO players (id, inventory) VALUES (${owner.player.playerId}, ${owner.player.inventory.toBuffer()})`.execute(db);

  const result = grantWorldKey(owner.player, "KEYGRANT");
  expect(result.ok).toBe(true);
  expect(owner.player.inventory.getAmount(1424)).toBe(1);
  expect(getWorldKeyName(owner.player.playerId)).toBe("KEYGRANT");
  const duplicate = grantWorldKey(owner.player, "OTHERWORLD");
  expect(duplicate.ok).toBe(false);
  expect(owner.player.inventory.getAmount(1424)).toBe(1);
});

test("ignored players cannot request trades", async () => {
  const world = {};
  const a = fixture(990001, world), b = fixture(990002, world);
  await sql`INSERT INTO social_ignores (player_id, ignored_id) VALUES (${b.player.playerId}, ${a.player.playerId})`.execute(db);
  await requestTrade(a.player, b.player);
  expect(b.messages).toHaveLength(0);
  await sql`DELETE FROM social_ignores WHERE player_id = ${b.player.playerId} AND ignored_id = ${a.player.playerId}`.execute(db);
});
