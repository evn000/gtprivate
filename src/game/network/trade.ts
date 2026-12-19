import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { DialogBuilder } from "../../utils/dialog-builder";
import { logger } from "../../utils/logger";
import type { TextParser } from "../../utils/text-parser";
import { getItem } from "../item/item-utils";
import { getMaxTradeAmount, isRestrictedItem } from "../item/item-restrictions";
import { PlayerInventory, type Player } from "../player";
import { serverManager } from "../server/server-manager";
import { registerDialog } from "./dialog-handler";
import { isIgnored } from "./social";
import { tileFrom } from "../world/tiles";

type Offer = { id: number; amount: number };
type Trade = {
  id: string;
  players: [Player, Player];
  offers: [Offer[], Offer[]];
  accepted: [boolean, boolean];
  confirmed: [boolean, boolean];
  revision: number;
  expires: number;
  confirmationOpen: boolean;
};
type TradeRequest = { from: Player; id: string; expires: number; senderEpoch: number; recipientEpoch: number };
type WorldTransfer = { world: NonNullable<Player["world"]>; from: Player; to: Player };

const MAX_OFFERS = 4;
const sessions = new WeakMap<Player, Trade>();
const requests = new WeakMap<Player, TradeRequest>();
const departures = new WeakMap<Player, number>();
const WORLD_KEY_ID = 1424;

function validPair(a: Player, b: Player): boolean {
  return a !== b && Number.isSafeInteger(a.playerId) && Number.isSafeInteger(b.playerId) && a.playerId > 0 && b.playerId > 0 && a.playerId !== b.playerId && !!a.world && a.world === b.world && serverManager.players.get(a.id) === a && serverManager.players.get(b.id) === b;
}

function live(trade: Trade): boolean {
  return trade.expires > Date.now() && validPair(...trade.players) && trade.players.every((player) => sessions.get(player) === trade);
}

function clean(text: string): string {
  return text.replace(/[`|\r\n\x00-\x1f]/g, "").slice(0, 60);
}

function offerSlots(offers: Offer[]): string {
  return offers.map(({ id, amount }) => `add_slot|${id}|${amount}\n`).join("");
}

function end(trade: Trade, message: string): void {
  for (const player of trade.players) {
    if (sessions.get(player) === trade) sessions.delete(player);
    player.variants.sendOnForceTradeEnd();
    player.variants.sendOnConsoleMessage(message);
  }
}

/** Refreshes both native trade panels from the server-owned offer state. */
function show(trade: Trade): void {
  trade.players.forEach((player, index) => {
    const other = trade.players[1 - index]!;
    player.variants.sendOnTradeStatus(
      player.netID,
      offerSlots(trade.offers[index]!),
      "`oSelect an item from the inventory.``",
      `locked|${Number(trade.accepted[index])}\nreset_locks|1\naccepted|${Number(trade.accepted[index])}\n`,
    );
    player.variants.sendOnTradeStatus(
      other.netID,
      offerSlots(trade.offers[1 - index]!),
      `\`w${clean(other.tankIDName)}\`o's offer.\`\``,
      `locked|${Number(trade.accepted[1 - index])}\naccepted|${Number(trade.accepted[1 - index])}\n`,
    );
  });
}

function announceChange(trade: Trade, actorIndex: number, message: string): void {
  const recipient = trade.players[1 - actorIndex]!;
  recipient.variants.sendOnConsoleMessage(message);
  recipient.variants.sendOnTextOverlay(message);
}

function resetAcceptances(trade: Trade): void {
  trade.accepted = [false, false];
  trade.confirmed = [false, false];
  trade.confirmationOpen = false;
  trade.revision++;
}

function mutationAllowed(trade: Trade, player: Player, index: number): boolean {
  if (!live(trade)) {
    end(trade, "`4Trade cancelled because a player left or the trade expired.``");
    return false;
  }
  if (trade.confirmationOpen) {
    showFinalConfirmation(trade);
    return false;
  }
  if (index < 0) return false;
  if (trade.accepted[index]) {
    trade.accepted[index] = false;
    trade.confirmed = [false, false];
    trade.confirmationOpen = false;
  }
  return true;
}

/** Requests a trade; the recipient can accept or answer by requesting back. */
export async function requestTrade(player: Player, target: Player): Promise<void> {
  if (!validPair(player, target)) return;
  if (await isIgnored(target.playerId, player.playerId) || await isIgnored(player.playerId, target.playerId)) {
    return player.variants.sendOnConsoleMessage("`4Unable to send that request.``");
  }
  if (!validPair(player, target)) return;

  for (const participant of [player, target]) {
    const existing = sessions.get(participant);
    if (existing && !live(existing)) end(existing, "`4Trade cancelled because a player left or the trade expired.``");
  }
  if (sessions.has(player) || sessions.has(target)) return player.variants.sendOnConsoleMessage("`4A player is already trading.``");

  const reciprocal = requests.get(player);
  if (reciprocal?.from === target && reciprocal.expires > Date.now() && reciprocal.senderEpoch === (departures.get(target) ?? 0) && reciprocal.recipientEpoch === (departures.get(player) ?? 0)) {
    requests.delete(player);
    requests.delete(target);
    beginTrade(target, player);
    return;
  }

  const id = randomUUID();
  requests.set(target, { from: player, id, expires: Date.now() + 60_000, senderEpoch: departures.get(player) ?? 0, recipientEpoch: departures.get(target) ?? 0 });
  target.variants.sendOnDialogRequest(new DialogBuilder().defaultColor().embed("request_id", id)
    .addLabel("Trade request", "big").addTextBox(`${clean(player.tankIDName)} wants to trade with you.`)
    .addButton("accept", "Accept").addButton("decline", "Decline").endDialog("trade_request", "Close", "").str());
  player.variants.sendOnConsoleMessage("`2Trade request sent.``");
}

function beginTrade(a: Player, b: Player): void {
  if (!validPair(a, b) || sessions.has(a) || sessions.has(b)) return;
  const trade: Trade = {
    id: randomUUID(),
    players: [a, b],
    offers: [[], []],
    accepted: [false, false],
    confirmed: [false, false],
    revision: 0,
    expires: Date.now() + 300_000,
    confirmationOpen: false,
  };
  sessions.set(a, trade);
  sessions.set(b, trade);
  show(trade);
}

/** Cancels a trade and invalidates requests when a player leaves a world. */
export function cancelTrade(player: Player): void {
  departures.set(player, (departures.get(player) ?? 0) + 1);
  requests.delete(player);
  const trade = sessions.get(player);
  if (trade) end(trade, "`4Trade cancelled because a player left the world.``");
}

/** Handles the client's native request to trade with a world netID. */
export async function handleTradeStarted(player: Player, action: TextParser): Promise<void> {
  const netId = action.getInt("netid", 0, action.getInt("netID", 0, -1));
  const target = player.world?.players.find((candidate) => candidate.netID === netId);
  if (!target) return player.variants.sendOnConsoleMessage("`4That player is no longer here.``");
  await requestTrade(player, target);
}

/** Cancels the current native trade panel. */
export function handleTradeCancel(player: Player): void {
  const trade = sessions.get(player);
  if (trade && live(trade)) end(trade, "`4Trade cancelled.``");
}

function getTrade(player: Player): { trade: Trade; index: number } | null {
  const trade = sessions.get(player);
  if (!trade) return null;
  if (!live(trade)) {
    end(trade, "`4Trade cancelled because a player left or the trade expired.``");
    return null;
  }
  return { trade, index: trade.players.indexOf(player) };
}

function offerItem(trade: Trade, player: Player, index: number, itemId: number, amount: number): boolean {
  const item = getItem(itemId);
  const offers = trade.offers[index]!;
  const position = offers.findIndex((offer) => offer.id === itemId);
  if (!item || isRestrictedItem(itemId) || player.inventory.isEquipped(itemId) || !Number.isSafeInteger(amount) || amount < 1 || amount > getMaxTradeAmount() || player.inventory.getAmount(itemId) < amount || (position < 0 && offers.length >= MAX_OFFERS)) {
    player.variants.sendOnTextOverlay("`4You cannot offer that item or amount.``");
    return false;
  }
  if (!mutationAllowed(trade, player, index)) return false;

  if (position < 0) offers.push({ id: itemId, amount });
  else offers[position] = { id: itemId, amount };
  resetAcceptances(trade);
  show(trade);
  announceChange(trade, index, `\`2${clean(player.tankIDName)} offered ${amount} x ${clean(item.name ?? `Item ${itemId}`)}.\`\``);
  return true;
}

function showAmountDialog(player: Player, trade: Trade, index: number, itemId: number): void {
  const item = getItem(itemId);
  if (!item) return;
  const owned = player.inventory.getAmount(itemId);
  const current = trade.offers[index]!.find((offer) => offer.id === itemId)?.amount ?? owned;
  const dialog = new DialogBuilder().defaultColor()
    .addLabelWithIcon(`Trade ${clean(item.name ?? `Item ${itemId}`)}`, itemId, "big")
    .addTextBox(`You own ${owned}. Choose an amount from 1 to ${Math.min(owned, getMaxTradeAmount())}.`)
    .addInputBox(`count_${itemId}`, "Amount:", Math.min(current, getMaxTradeAmount()), String(getMaxTradeAmount()).length)
    .embed("trade_id", trade.id).embed("revision", trade.revision).embed("item_id", itemId)
    .endDialog("trade_add", "Cancel", "OK");
  player.variants.sendOnDialogRequest(dialog.str());
}

/** Handles the native inventory selection action (`mod_trade`). */
export function handleTradeItemAdd(player: Player, action: TextParser): void {
  const current = getTrade(player);
  if (!current) return;
  const { trade, index } = current;
  if (!mutationAllowed(trade, player, index)) return;
  const rawId = action.get("itemID");
  if (!/^\d{1,8}$/.test(rawId)) return;
  const itemId = Number(rawId);
  const owned = player.inventory.getAmount(itemId);
  if (!getItem(itemId) || isRestrictedItem(itemId) || owned < 1 || player.inventory.isEquipped(itemId)) {
    player.variants.sendOnTextOverlay("`4You cannot offer that item.``");
    return;
  }
  const existing = trade.offers[index]!.some((offer) => offer.id === itemId);
  if (!existing && trade.offers[index]!.length >= MAX_OFFERS) {
    player.variants.sendOnTextOverlay("`4You can offer at most four different items.``");
    return;
  }
  if (owned === 1) offerItem(trade, player, index, itemId, 1);
  else showAmountDialog(player, trade, index, itemId);
}

/** Removes an offered item in response to `rem_trade`. */
export function handleTradeItemRemove(player: Player, action: TextParser): void {
  const current = getTrade(player);
  if (!current) return;
  const { trade, index } = current;
  if (!mutationAllowed(trade, player, index)) return;
  const rawId = action.get("itemID");
  if (!/^\d{1,8}$/.test(rawId)) return;
  const itemId = Number(rawId);
  const offers = trade.offers[index]!;
  const position = offers.findIndex((offer) => offer.id === itemId);
  if (position < 0) return show(trade);
  offers.splice(position, 1);
  resetAcceptances(trade);
  show(trade);
  announceChange(trade, index, `\`2${clean(player.tankIDName)} removed ${clean(getItem(itemId)?.name ?? `Item ${itemId}`)} from the offer.\`\``);
}

/** Applies the selected amount after validating the dialog against current trade state. */
registerDialog("trade_add", (player, action) => {
  const current = getTrade(player);
  if (!current) return;
  const { trade, index } = current;
  if (action.get("trade_id") !== trade.id || action.get("revision") !== String(trade.revision)) return show(trade);
  if (action.get("buttonClicked") !== "OK") return show(trade);
  const itemId = Number(action.get("item_id"));
  const rawAmount = action.get(`count_${itemId}`);
  if (!/^\d{1,8}$/.test(rawAmount)) return showAmountDialog(player, trade, index, itemId);
  offerItem(trade, player, index, itemId, Number(rawAmount));
});

function transferWorldKey(trade: Trade): WorldTransfer | null {
  const world = trade.players[0]!.world;
  if (!world || world !== trade.players[1]!.world || !world.data) return null;
  const lockIndex = world.data.worldLockIndex;
  if (lockIndex === undefined) return null;
  const lockTile = world.getTileByIndex(lockIndex);
  const ownerId = lockTile?.lock?.ownerPlayerId;
  if (!lockTile?.worldLockData || ownerId === undefined) return null;
  const keyOffers = trade.players.flatMap((player, index) => trade.offers[index]!.some((offer) => offer.id === WORLD_KEY_ID) ? [{ player, index }] : []);
  if (keyOffers.length !== 1) return null;
  const { player: from, index } = keyOffers[0]!;
  if (from.playerId !== ownerId) return null;
  return { world, from, to: trade.players[1 - index]! };
}

function resultingInventory(player: Player, outgoing: Offer[], incoming: Offer[]): PlayerInventory | null {
  const copy = new PlayerInventory();
  if (!copy.load(player.inventory.toBuffer())) return null;
  for (const offer of outgoing) {
    if (!getItem(offer.id) || isRestrictedItem(offer.id) || copy.isEquipped(offer.id) || copy.getAmount(offer.id) < offer.amount) return null;
    if (copy.removeItem(offer.id, offer.amount) !== offer.amount) return null;
  }
  for (const offer of incoming) {
    if (!getItem(offer.id) || !copy.canAddItem(offer.id, offer.amount) || copy.addItem(offer.id, offer.amount) !== offer.amount) return null;
  }
  return copy;
}

function commit(trade: Trade): boolean {
  const [a, b] = trade.players;
  if (!a.canCommitInventoryExchange || !b.canCommitInventoryExchange) return false;
  const inventoryA = resultingInventory(a, trade.offers[0], trade.offers[1]);
  const inventoryB = resultingInventory(b, trade.offers[1], trade.offers[0]);
  if (!inventoryA || !inventoryB || (!trade.offers[0].length && !trade.offers[1].length)) {
    end(trade, "`4Trade cancelled: items changed, are equipped, or do not fit in a backpack.``");
    return true;
  }

  let db: Database | undefined;
  try {
    db = new Database("data/local.db", { readwrite: true });
    db.run("PRAGMA busy_timeout = 1000");
    const update = db.query("UPDATE players SET inventory = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL");
    db.transaction(() => {
      if (update.run(inventoryA.toBuffer(), a.playerId).changes !== 1 || update.run(inventoryB.toBuffer(), b.playerId).changes !== 1) throw new Error("trade player record missing");
    }).immediate();
  } catch (err) {
    logger.error({ err }, "trade exchange failed");
    end(trade, "`4Trade could not be completed. No exchange was made.``");
    return true;
  } finally {
    try { db?.close(); } catch (err) { logger.error({ err }, "failed to close trade database"); }
  }

  a.inventory.load(inventoryA.toBuffer());
  b.inventory.load(inventoryB.toBuffer());
  const worldTransfer = transferWorldKey(trade);
  if (worldTransfer) {
    const { world, from, to } = worldTransfer;
    const oldOwnerId = from.playerId;
    for (const block of world.data.blocks) {
      if (!block.lock || block.lock.ownerPlayerId !== oldOwnerId) continue;
      block.lock.ownerPlayerId = to.playerId;
      tileFrom(world, block).tileUpdate();
    }
    if (from.homeWorld === world.name) from.setHomeWorld(null);
    world.markDirty();
    const message = `\`5[\`w${world.name}\`\` is now owned by ${clean(to.displayName)} after a trade.\`5]`;
    for (const player of world.players) player.variants.sendOnConsoleMessage(message);
  }

  const world = a.world;
  if (world) {
    for (const [index, offers] of trade.offers.entries()) {
      const from = trade.players[index]!;
      const to = trade.players[1 - index]!;
      for (const offer of offers) {
        const itemName = clean(getItem(offer.id)?.name ?? `Item ${offer.id}`);
        const message = `\`1${clean(from.displayName)} traded ${offer.amount} x ${itemName} to ${clean(to.displayName)}.\`\``;
        for (const player of world.players) player.variants.sendOnConsoleMessage(message);
      }
    }
  }

  end(trade, "`2Trade completed.``");
  a.sendInventory();
  b.sendInventory();
  return true;
}

function showFinalConfirmation(trade: Trade): void {
  if (!trade.confirmationOpen) {
    trade.confirmationOpen = true;
    for (const player of trade.players) player.variants.sendOnForceTradeEnd();
  }
  const worldTransfer = transferWorldKey(trade);
  trade.players.forEach((player, index) => {
    const own = trade.offers[index]!;
    const theirs = trade.offers[1 - index]!;
    const dialog = new DialogBuilder().defaultColor().embed("trade_id", trade.id).embed("revision", trade.revision).addLabel("Trade Confirmation", "big")
      .addTextBox("Review the exact exchange. Items move only after both players confirm.")
      .addSpacer("small").addTextBox("You give:");
    if (!own.length) dialog.addTextBox("Nothing");
    for (const offer of own) dialog.addLabelWithIcon(`${offer.amount} x ${clean(getItem(offer.id)?.name ?? `Item ${offer.id}`)}`, offer.id, "small");
    dialog.addSpacer("small").addTextBox("You receive:");
    if (!theirs.length) dialog.addTextBox("Nothing");
    for (const offer of theirs) dialog.addLabelWithIcon(`${offer.amount} x ${clean(getItem(offer.id)?.name ?? `Item ${offer.id}`)}`, offer.id, "small");
    if (!own.length || !theirs.length) dialog.addTextBox("`4Scam warning: one side gives items without receiving any. Confirm only if this is intentional.``");
    if (worldTransfer) dialog.addTextBox(`\`4World trade: the ${clean(getItem(WORLD_KEY_ID)?.name ?? "World Key")} transfers ownership of ${clean(worldTransfer.world.name)} to ${clean(worldTransfer.to.displayName)}.\`\``);
    dialog.addTextBox(`Your confirmation: ${trade.confirmed[index] ? "confirmed" : "waiting"}; other player: ${trade.confirmed[1 - index] ? "confirmed" : "waiting"}.`)
      .addButton("accept", trade.confirmed[index] ? "Confirmed" : "Do The Trade!")
      .endDialog("trade_confirm", "back", "accept");
    player.variants.sendOnDialogRequest(dialog.str(), 0);
  });
}

/** Handles the native acceptance toggle sent by the client. */
export function handleTradeAccept(player: Player, action: TextParser): void {
  const current = getTrade(player);
  if (!current) return;
  const { trade, index } = current;
  if (index < 0) return;
  const status = action.get("status");
  if (status !== "0" && status !== "1") return;
  if (trade.confirmationOpen) return showFinalConfirmation(trade);
  trade.accepted[index] = status === "1";
  if (!trade.accepted[index]) {
    trade.confirmed = [false, false];
    trade.revision++;
    show(trade);
    return;
  }
  show(trade);
  if (trade.accepted.every(Boolean)) {
    trade.confirmed = [false, false];
    showFinalConfirmation(trade);
  } else {
    const other = trade.players[1 - index]!;
    other.variants.sendOnConsoleMessage(`\`2${clean(player.tankIDName)} accepted the trade. Review the offers before accepting.\`\``);
    other.variants.sendOnTextOverlay(`${clean(player.tankIDName)} accepted the trade.`);
  }
}

function handleTradeConfirmation(player: Player, action: TextParser): void {
  const current = getTrade(player);
  if (!current) return;
  const { trade, index } = current;
  if (index < 0 || !trade.accepted.every(Boolean) || !trade.confirmationOpen) return show(trade);
  if (action.get("trade_id") !== trade.id || action.get("revision") !== String(trade.revision)) return showFinalConfirmation(trade);
  const button = action.get("buttonClicked");
  if (button === "back") return end(trade, "`4Trade cancelled.``");
  if (button !== "accept" || trade.confirmed[index]) return showFinalConfirmation(trade);
  trade.confirmed[index] = true;
  if (trade.confirmed.every(Boolean)) {
    if (!commit(trade)) {
      trade.accepted = [false, false];
      trade.confirmed = [false, false];
      trade.confirmationOpen = false;
      trade.revision++;
      for (const participant of trade.players) participant.variants.sendOnConsoleMessage("`4A player is saving. Both players must review and accept the trade again.``");
      show(trade);
    }
    return;
  }
  for (const participant of trade.players) participant.variants.sendOnConsoleMessage("`2One player confirmed. The exchange completes only after both confirm.``");
  showFinalConfirmation(trade);
}

registerDialog("trade_confirm", handleTradeConfirmation);
registerDialog("trade_confirmation", handleTradeConfirmation);

registerDialog("trade_request", async (player, action) => {
  const request = requests.get(player);
  if (!request || action.get("request_id") !== request.id) return;
  requests.delete(player);
  if (action.get("buttonClicked") !== "accept") return;
  if (request.expires <= Date.now() || request.senderEpoch !== (departures.get(request.from) ?? 0) || request.recipientEpoch !== (departures.get(player) ?? 0) || !validPair(player, request.from) || sessions.has(player) || sessions.has(request.from)) return;
  if (await isIgnored(player.playerId, request.from.playerId) || await isIgnored(request.from.playerId, player.playerId)) return;
  if (request.expires <= Date.now() || !validPair(player, request.from) || sessions.has(player) || sessions.has(request.from)) return;
  beginTrade(request.from, player);
});
