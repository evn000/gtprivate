import { afterEach, beforeAll, expect, mock, test } from "bun:test";
import { sql } from "kysely";
import { db } from "../src/database/db";
import { dialogs } from "../src/game/network/dialog-handler";
import { PlayerInventory, type Player } from "../src/game/player";
import { serverManager } from "../src/game/server/server-manager";
import { TextParser } from "../src/utils/text-parser";

const lockTileUpdates: number[] = [];
mock.module("../src/game/item/item-utils", () => ({
  getItem: (id: number) => id === 1424 ? { id, name: "World Key", maxAmount: 1 } : ((id >= 242 && id <= 280 && id % 2 === 0) || id === 14440) ? { id, name: `Item ${id}`, maxAmount: 200 } : undefined,
}));
mock.module("../src/game/world/tiles", () => ({ tileFrom: () => ({ tileUpdate: () => lockTileUpdates.push(1) }) }));
const { requestTrade, handleTradeAccept, handleTradeItemAdd, handleTradeItemRemove, cancelTrade } = await import("../src/game/network/trade");

beforeAll(async () => {
  await sql`CREATE TABLE IF NOT EXISTS players (id INTEGER PRIMARY KEY, inventory BLOB, updated_at TEXT, deleted_at TEXT)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS social_ignores (player_id INTEGER, ignored_id INTEGER)`.execute(db);
});

afterEach(async () => {
  serverManager.players.clear();
  await sql`DELETE FROM players WHERE id IN (990001, 990002)`.execute(db);
  await sql`DELETE FROM social_ignores WHERE player_id IN (990001, 990002) OR ignored_id IN (990001, 990002)`.execute(db);
});

type TestWorld = {
  name?: string;
  players: Player[];
  data?: { worldLockIndex?: number; blocks: Array<{ lock?: { ownerPlayerId: number }; worldLockData?: object }> };
  getTileByIndex?: (index: number) => { lock?: { ownerPlayerId: number }; worldLockData?: object } | undefined;
  markDirty?: () => void;
};

function fixture(id: number, world: TestWorld) {
  const dialogsSent: string[] = [];
  const consoleMessages: string[] = [];
  const overlays: string[] = [];
  const tradeStatuses: Array<{ netID: number; items: string; status: string; locked: string }> = [];
  let tradeEndCount = 0;
  const inventory = new PlayerInventory();
  const player = {
    id: `trade-${id}`,
    playerId: id,
    netID: id - 990000,
    tankIDName: `Player${id}`,
    displayName: `Player${id}`,
    world,
    inventory,
    canCommitInventoryExchange: true,
    homeWorld: null,
    variants: {
      sendOnDialogRequest: (message: string) => dialogsSent.push(message),
      sendOnConsoleMessage: (message: string) => consoleMessages.push(message),
      sendOnTextOverlay: (message: string) => overlays.push(message),
      sendOnTradeStatus: (netID: number, items: string, status: string, locked: string) => tradeStatuses.push({ netID, items, status, locked }),
      sendOnForceTradeEnd: () => { tradeEndCount++; },
    },
    sendInventory: () => {},
    setHomeWorld: () => {},
  } as unknown as Player;
  serverManager.players.set(player.id, player);
  world.players.push(player);
  return { player, dialogsSent, consoleMessages, overlays, tradeStatuses, get tradeEndCount() { return tradeEndCount; } };
}

function field(dialog: string, name: string): string {
  return new RegExp(`embed_data\\|${name}\\|([^\\n]+)`).exec(dialog)?.[1] ?? "";
}

async function dialogReply(name: string, player: Player, dialog: string, button: string, extra = ""): Promise<void> {
  const requestId = field(dialog, "request_id");
  const tradeId = field(dialog, "trade_id");
  const revision = field(dialog, "revision");
  const itemId = field(dialog, "item_id");
  const fields = name === "trade_request"
    ? `request_id|${requestId}`
    : `trade_id|${tradeId}\nrevision|${revision}\nitem_id|${itemId}`;
  await dialogs.get(name)!(player, new TextParser(`dialog_name|${name}\n${fields}\nbuttonClicked|${button}\n${extra}`));
}

async function setup() {
  const world = { players: [] as Player[] };
  const a = fixture(990001, world), b = fixture(990002, world);
  a.player.inventory.items.set(242, 10);
  b.player.inventory.items.set(244, 7);
  await sql`INSERT INTO players (id, inventory) VALUES (${a.player.playerId}, ${a.player.inventory.toBuffer()}), (${b.player.playerId}, ${b.player.inventory.toBuffer()})`.execute(db);
  await requestTrade(a.player, b.player);
  await dialogReply("trade_request", b.player, b.dialogsSent.at(-1)!, "accept");
  return { a, b, world };
}

async function addOffer(player: Player, dialogsSent: string[], itemId: number, amount: number): Promise<void> {
  handleTradeItemAdd(player, new TextParser(`itemID|${itemId}`));
  const amountDialog = dialogsSent.at(-1)!;
  await dialogReply("trade_add", player, amountDialog, "OK", `count_${itemId}|${amount}`);
}

function accept(player: Player): void {
  handleTradeAccept(player, new TextParser("status|1"));
}

async function confirm(player: Player, dialog: string): Promise<void> {
  await dialogReply("trade_confirm", player, dialog, "accept");
}

test("starts the native trade panel with both players' offer slots", async () => {
  const { a, b } = await setup();
  expect(a.tradeStatuses).toHaveLength(2);
  expect(b.tradeStatuses).toHaveLength(2);
  expect(a.tradeStatuses[0]).toMatchObject({ netID: a.player.netID, items: "", status: "`oSelect an item from the inventory.``" });
  expect(a.tradeStatuses[1]).toMatchObject({ netID: b.player.netID, items: "", status: "`wPlayer990002`o's offer.``" });
  expect(b.dialogsSent.at(-1)).toContain("end_dialog|trade_request|");
});

test("native item selection, amount entry, live offer updates, accept and confirm exchange", async () => {
  const { a, b } = await setup();
  await addOffer(a.player, a.dialogsSent, 242, 3);
  await addOffer(b.player, b.dialogsSent, 244, 2);
  expect(a.tradeStatuses.at(-2)?.items).toContain("add_slot|242|3");
  expect(b.tradeStatuses.at(-2)?.items).toContain("add_slot|244|2");
  expect(b.overlays.at(-1)).toContain("offered 3 x Item 242");

  accept(a.player);
  expect(b.consoleMessages.at(-1)).toContain("accepted the trade");
  accept(b.player);
  expect(a.tradeEndCount).toBeGreaterThan(0);
  const aConfirmation = a.dialogsSent.at(-1)!;
  const bConfirmation = b.dialogsSent.at(-1)!;
  expect(aConfirmation).toContain("You give:");
  expect(aConfirmation).toContain("3 x Item 242");
  expect(aConfirmation).toContain("2 x Item 244");

  await confirm(a.player, aConfirmation);
  expect(a.player.inventory.getAmount(242)).toBe(10);
  await confirm(b.player, bConfirmation);
  expect(a.player.inventory.getAmount(242)).toBe(7);
  expect(a.player.inventory.getAmount(244)).toBe(2);
  expect(b.player.inventory.getAmount(242)).toBe(3);
  expect(b.player.inventory.getAmount(244)).toBe(5);
  const rows = await sql<{ id: number; inventory: Uint8Array }>`SELECT id, inventory FROM players WHERE id IN (990001, 990002) ORDER BY id`.execute(db);
  for (const [index, player] of [a.player, b.player].entries()) {
    expect(JSON.parse(new TextDecoder().decode(rows.rows[index]!.inventory))).toEqual(player.inventory.serialize());
  }
  expect(a.tradeEndCount).toBeGreaterThan(1);
});

test("rejects restricted and forged inventory selections and leaves the native trade open", async () => {
  const { a, b } = await setup();
  a.player.inventory.items.set(14440, 2);
  handleTradeItemAdd(a.player, new TextParser("itemID|14440"));
  expect(a.overlays.at(-1)).toContain("cannot offer");
  handleTradeItemAdd(a.player, new TextParser("itemID|999999"));
  expect(a.overlays.at(-1)).toContain("cannot offer");
  handleTradeItemAdd(a.player, new TextParser("itemID|242"));
  const amountDialog = a.dialogsSent.at(-1)!;
  dialogReply("trade_add", a.player, amountDialog, "OK", "count_242|999");
  expect(a.overlays.at(-1)).toContain("cannot offer");
  expect(a.tradeStatuses.at(-1)?.items).not.toContain("14440");
  expect(b.player.inventory.getAmount(14440)).toBe(0);
});

test("removes offers, resets both acceptances, and enforces the four-item limit", async () => {
  const { a, b } = await setup();
  for (const id of [242, 246, 248, 250]) {
    a.player.inventory.items.set(id, 10);
    await addOffer(a.player, a.dialogsSent, id, 2);
  }
  a.player.inventory.items.set(252, 5);
  handleTradeItemAdd(a.player, new TextParser("itemID|252"));
  expect(a.overlays.at(-1)).toContain("at most four");
  accept(b.player);
  await handleTradeItemRemove(a.player, new TextParser("itemID|246"));
  expect(b.tradeStatuses.at(-2)?.items).not.toContain("add_slot|246|2");
  expect(a.tradeStatuses.at(-1)?.locked).toContain("accepted|0");
  await addOffer(a.player, a.dialogsSent, 252, 4);
  expect(b.tradeStatuses.at(-1)?.items).toContain("add_slot|252|4");
});

test("does not complete after a player leaves or while a save is pending", async () => {
  const leaving = await setup();
  await addOffer(leaving.a.player, leaving.a.dialogsSent, 242, 3);
  leaving.b.player.world = null;
  accept(leaving.a.player);
  expect(leaving.a.player.inventory.getAmount(242)).toBe(10);
  expect(leaving.b.player.inventory.getAmount(242)).toBe(0);

  await sql`DELETE FROM players WHERE id IN (990001, 990002)`.execute(db);
  const saving = await setup();
  await addOffer(saving.a.player, saving.a.dialogsSent, 242, 3);
  (saving.a.player as unknown as { canCommitInventoryExchange: boolean }).canCommitInventoryExchange = false;
  accept(saving.a.player);
  accept(saving.b.player);
  await confirm(saving.a.player, saving.a.dialogsSent.at(-1)!);
  await confirm(saving.b.player, saving.b.dialogsSent.at(-1)!);
  expect(saving.a.player.inventory.getAmount(242)).toBe(10);
  expect(saving.a.consoleMessages.at(-1)).toContain("accept the trade again");
});

test("trading the legacy World Key transfers the current world lock to the receiver", async () => {
  lockTileUpdates.length = 0;
  let saveCount = 0;
  const lockBlock = { lock: { ownerPlayerId: 990001 }, worldLockData: {} };
  const world: TestWorld = {
    name: "KEYWORLD",
    players: [],
    data: { worldLockIndex: 0, blocks: [lockBlock] },
    getTileByIndex: (index) => index === 0 ? lockBlock : undefined,
    markDirty: () => { saveCount++; },
  };
  const a = fixture(990001, world), b = fixture(990002, world);
  a.player.inventory.items.set(1424, 1);
  b.player.inventory.items.set(244, 7);
  await sql`INSERT INTO players (id, inventory) VALUES (${a.player.playerId}, ${a.player.inventory.toBuffer()}), (${b.player.playerId}, ${b.player.inventory.toBuffer()})`.execute(db);
  await requestTrade(a.player, b.player);
  await dialogReply("trade_request", b.player, b.dialogsSent.at(-1)!, "accept");
  handleTradeItemAdd(a.player, new TextParser("itemID|1424"));
  await addOffer(b.player, b.dialogsSent, 244, 2);
  accept(a.player);
  accept(b.player);
  expect(a.dialogsSent.at(-1)).toContain("World Key transfers ownership of KEYWORLD");
  await confirm(a.player, a.dialogsSent.at(-1)!);
  await confirm(b.player, b.dialogsSent.at(-1)!);
  expect(lockBlock.lock?.ownerPlayerId).toBe(990002);
  expect(saveCount).toBe(1);
  expect(lockTileUpdates).toHaveLength(1);
  expect(a.player.inventory.getAmount(1424)).toBe(0);
  expect(b.player.inventory.getAmount(1424)).toBe(1);
});

test("cancels the shared trade when either player leaves and honors ignore settings", async () => {
  const { a, b } = await setup();
  const oldDialog = b.dialogsSent.at(-1)!;
  cancelTrade(a.player);
  accept(b.player);
  expect(a.player.inventory.getAmount(242)).toBe(10);
  expect(b.player.inventory.getAmount(242)).toBe(0);
  expect(a.tradeEndCount).toBeGreaterThan(0);

  const world = { players: [] as Player[] };
  const ignoredA = fixture(990001, world), ignoredB = fixture(990002, world);
  await sql`INSERT INTO social_ignores (player_id, ignored_id) VALUES (${ignoredB.player.playerId}, ${ignoredA.player.playerId})`.execute(db);
  await requestTrade(ignoredA.player, ignoredB.player);
  expect(ignoredB.dialogsSent).toHaveLength(0);
  expect(ignoredA.consoleMessages.at(-1)).toContain("Unable to send");
  expect(oldDialog).toContain("Trade request");
});
