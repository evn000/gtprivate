import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { DialogBuilder } from "../../utils/dialog-builder";
import { logger } from "../../utils/logger";
import { getItem } from "../item/item-utils";
import { isRestrictedItemForPlayer } from "../item/item-restrictions";
import { PlayerInventory, type Player } from "../player";
import { serverManager } from "../server/server-manager";
import { ITEM_ID } from "../world/constants";
import { worldManager } from "../world/world-manager";
import { tileFrom } from "../world/tiles";
import { getWorldKeyName } from "../world/world-key";
import type { World } from "../world/world";
import type { TileData } from "../world/types";
import { registerDialog } from "./dialog-handler";
import { isIgnored } from "./social";

type Offer = { id: number; amount: number; worldName?: string };
type Trade = { id: string; players: [Player, Player]; offers: [Offer[], Offer[]]; selected: [number | null, number | null]; selectedWorldNames: [string | null, string | null]; drafts: [string | null, string | null]; views: ["summary" | "inventory", "summary" | "inventory"]; pages: [number, number]; accepted: [boolean, boolean]; revision: number; expires: number };
const MAX_OFFERS = 4;
const ITEMS_PER_PAGE = 8;
const sessions = new WeakMap<Player, Trade>();
const requests = new WeakMap<Player, { from: Player; id: string; expires: number; senderEpoch: number; recipientEpoch: number }>();
const departures = new WeakMap<Player, number>();

function isTradeable(id: number, player: Player): boolean {
  return id === ITEM_ID.WORLD_KEY || !isRestrictedItemForPlayer(id, player);
}

function offerName(offer: Offer): string {
  const itemName = clean(getItem(offer.id)?.name ?? `Item ${offer.id}`);
  const world = offer.id === ITEM_ID.WORLD_KEY && offer.worldName ? ` for ${clean(offer.worldName)}` : "";
  return `${offer.amount} x ${itemName}${world}`;
}

function validPair(a: Player, b: Player): boolean {
  return a !== b && Number.isSafeInteger(a.playerId) && Number.isSafeInteger(b.playerId) && a.playerId > 0 && b.playerId > 0 && a.playerId !== b.playerId && !!a.world && a.world === b.world && serverManager.players.get(a.id) === a && serverManager.players.get(b.id) === b;
}

function live(trade: Trade): boolean {
  return trade.expires > Date.now() && validPair(...trade.players) && trade.players.every((p) => sessions.get(p) === trade);
}

function clean(text: string): string {
  return text.replace(/[`|\r\n\x00-\x1f]/g, "").slice(0, 60);
}

function end(trade: Trade, message: string): void {
  for (const p of trade.players) {
    if (sessions.get(p) === trade) sessions.delete(p);
    p.variants.sendOnConsoleMessage(message);
  }
}

function show(trade: Trade, onlyPlayer?: Player): void {
  trade.players.forEach((player, index) => {
    if (onlyPlayer && player !== onlyPlayer) return;
    const other = 1 - index;
    const own = trade.offers[index]!;
    const theirs = trade.offers[other]!;
    const dialog = new DialogBuilder().defaultColor().embed("trade_id", trade.id).embed("revision", trade.revision)
      .addLabel(`Trade with ${clean(trade.players[other]!.tankIDName)}`, "big")
      .addTextBox(`You: ${trade.accepted[index] ? "accepted" : "not accepted"}; Them: ${trade.accepted[other] ? "accepted" : "not accepted"}`);
    if (trade.accepted[other]) dialog.addTextBox("The other player accepted the trade. Review the offers before accepting.");
    dialog.addSpacer("small").addLabel(`Their offer (${theirs.length}/${MAX_OFFERS})`, "big");
    theirs.forEach((offer) => dialog.addLabelWithIcon(offerName(offer), offer.id, "small"));
    if (!theirs.length) dialog.addTextBox("No items offered yet.");
    dialog.addSpacer("small").addLabel(`Your offer (${own.length}/${MAX_OFFERS})`, "big");
    own.forEach((offer) => dialog.addButtonWithIcon(`pick_${offer.id}`, offer.id, `Edit: ${offerName(offer)}`, "left", offer.amount));
    if (!own.length) dialog.addTextBox("No items offered yet.");
    const selected = trade.selected[index] ?? null;
    if (selected !== null) {
      const current = own.find((offer) => offer.id === selected);
      const selectedName = selected === ITEM_ID.WORLD_KEY && trade.selectedWorldNames[index]
        ? `World Key for ${clean(trade.selectedWorldNames[index]!)}`
        : clean(getItem(selected)?.name ?? `Item ${selected}`);
      const amountHint = selected === ITEM_ID.WORLD_KEY ? "World Keys are unique and can only be traded one at a time." : `You own ${player.inventory.getAmount(selected)}. Enter an amount from 1 to 200.`;
      dialog.addSpacer("small")
        .addLabelWithIcon(`Set amount: ${selectedName}`, selected, "small")
        .addTextBox(amountHint)
        .addInputBox("amount", "Amount:", trade.drafts[index] ?? current?.amount ?? 1, 3)
        .addButton("set_offer", "Save amount")
        .addButton("set_one", "Set to 1")
        .addButton("set_max", "Set to maximum owned");
      if (current) dialog.addButton("remove_offer", "Remove from offer");
      dialog.addButton("back", "Back to trade");
    } else if (trade.views[index] === "inventory") {
      const worldKeyName = getWorldKeyName(player.playerId);
      const items = [...player.inventory.items].filter(([id, amount]) => amount > 0 && isTradeable(id, player) && !!getItem(id) && !player.inventory.isEquipped(id) && (id !== ITEM_ID.WORLD_KEY || worldKeyName !== null));
      const lastPage = Math.max(0, Math.ceil(items.length / ITEMS_PER_PAGE) - 1);
      const page = Math.min(trade.pages[index]!, lastPage);
      trade.pages[index] = page;
      dialog.addSpacer("small").addTextBox(`Your backpack - select an item (${page + 1}/${lastPage + 1})`);
      for (const [id, amount] of items.slice(page * ITEMS_PER_PAGE, (page + 1) * ITEMS_PER_PAGE)) {
        const itemName = id === ITEM_ID.WORLD_KEY && worldKeyName ? `World Key (${clean(worldKeyName)})` : clean(getItem(id)?.name ?? `Item ${id}`);
        dialog.addButtonWithIcon(`pick_${id}`, id, `${itemName} (owned ${amount})`, "left", amount);
      }
      if (!items.length) dialog.addTextBox("No eligible items. Unequip items to trade them.");
      if (page > 0) dialog.addButton("previous_page", "Previous items");
      if (page < lastPage) dialog.addButton("next_page", "More items");
      dialog.addButton("back", "Back to trade");
    } else {
      dialog.addSpacer("small").addTextBox("Changing an offer resets both acceptances.");
      if (own.length < MAX_OFFERS) dialog.addButton("open_inventory", "Add an item");
      if (trade.accepted[index]) dialog.addButton("withdraw", "Undo my acceptance");
      else dialog.addButton("accept", "Accept trade");
    }
    dialog.endDialog("player_trade", "Cancel trade", "");
    player.variants.sendOnDialogRequest(dialog.str(), 0);
  });
}

function announceChange(trade: Trade, actorIndex: number, message: string): void {
  const recipient = trade.players[1 - actorIndex]!;
  recipient.variants.sendOnConsoleMessage(message);
  show(trade, trade.players[actorIndex]);
  if (trade.selected[1 - actorIndex] === null) show(trade, recipient);
  recipient.variants.sendOnTextOverlay(message);
}

/** Cancels a trade and invalidates requests when a player leaves a world. */
export function cancelTrade(player: Player): void {
  departures.set(player, (departures.get(player) ?? 0) + 1);
  requests.delete(player);
  const trade = sessions.get(player);
  if (trade) end(trade, "`4Trade cancelled because a player left the world.``");
}

/** Requests a trade with another player in the same world. */
export async function requestTrade(player: Player, target: Player): Promise<void> {
  if (!validPair(player, target)) return;
  if (await isIgnored(target.playerId, player.playerId)) return player.variants.sendOnConsoleMessage("`4Unable to send that request.``");
  if (!validPair(player, target)) return;
  for (const p of [player, target]) {
    const existing = sessions.get(p);
    if (existing && !live(existing)) end(existing, "`4Trade cancelled because a player left or the trade expired.``");
  }
  if (sessions.has(player) || sessions.has(target)) return player.variants.sendOnConsoleMessage("`4A player is already trading.``");
  const id = randomUUID();
  requests.set(target, { from: player, id, expires: Date.now() + 60_000, senderEpoch: departures.get(player) ?? 0, recipientEpoch: departures.get(target) ?? 0 });
  target.variants.sendOnDialogRequest(new DialogBuilder().defaultColor().embed("request_id", id)
    .addLabel("Trade request", "big").addTextBox(`${clean(player.tankIDName)} wants to trade with you.`)
    .addButton("accept", "Accept").addButton("decline", "Decline").endDialog("trade_request", "Close", "").str());
  player.variants.sendOnConsoleMessage("`2Trade request sent.``");
}

registerDialog("trade_request", async (player, action) => {
  const request = requests.get(player);
  if (!request || action.get("request_id") !== request.id) return;
  requests.delete(player);
  if (action.get("buttonClicked") !== "accept") return;
  if (request.expires <= Date.now() || (request.senderEpoch !== (departures.get(request.from) ?? 0) || request.recipientEpoch !== (departures.get(player) ?? 0)) || !validPair(player, request.from) || sessions.has(player) || sessions.has(request.from)) return;
  if (await isIgnored(player.playerId, request.from.playerId) || await isIgnored(request.from.playerId, player.playerId)) return;
  if (request.expires <= Date.now() || (request.senderEpoch !== (departures.get(request.from) ?? 0) || request.recipientEpoch !== (departures.get(player) ?? 0)) || !validPair(player, request.from) || sessions.has(player) || sessions.has(request.from)) return;
  const trade: Trade = { id: randomUUID(), players: [request.from, player], offers: [[], []], selected: [null, null], selectedWorldNames: [null, null], drafts: [null, null], views: ["summary", "summary"], pages: [0, 0], accepted: [false, false], revision: 0, expires: Date.now() + 300_000 };
  for (const p of trade.players) sessions.set(p, trade);
  show(trade);
});

function resultingInventory(player: Player, outgoing: Offer[], incoming: Offer[]): PlayerInventory | null {
  const copy = new PlayerInventory();
  if (!copy.load(player.inventory.toBuffer())) return null;
  for (const offer of outgoing) {
    if (!getItem(offer.id) || !isTradeable(offer.id, player) || copy.isEquipped(offer.id) || copy.getAmount(offer.id) < offer.amount) return null;
    if (offer.id === ITEM_ID.WORLD_KEY && (offer.amount !== 1 || !offer.worldName)) return null;
    if (copy.removeItem(offer.id, offer.amount) !== offer.amount) return null;
  }
  for (const offer of incoming) {
    if (!getItem(offer.id) || !copy.canAddItem(offer.id, offer.amount) || copy.addItem(offer.id, offer.amount) !== offer.amount) return null;
  }
  return copy;
}

async function commit(trade: Trade): Promise<boolean> {
  const [a, b] = trade.players;
  if (!a.canCommitInventoryExchange || !b.canCommitInventoryExchange) return false;

  const keyOffers = trade.offers.flatMap((offers, index) => offers
    .filter((offer) => offer.id === ITEM_ID.WORLD_KEY)
    .map((offer) => ({ offer, from: trade.players[index]!, to: trade.players[1 - index]! })));
  if (keyOffers.length > 1) {
    end(trade, "`4Only one World Key can be transferred in a trade. Trade one world at a time.``");
    return true;
  }

  let keyTransfer: { worldName: string; from: Player; to: Player; world: World; lockTile: TileData } | null = null;
  if (keyOffers.length === 1) {
    const { offer, from, to } = keyOffers[0]!;
    const worldName = offer.worldName;
    if (offer.amount !== 1 || !worldName || getWorldKeyName(from.playerId) !== worldName || getWorldKeyName(to.playerId)) {
      end(trade, "`4World Key transfer cancelled: the key is no longer valid or the recipient already holds one.``");
      return true;
    }
    const world = await worldManager.get(worldName);
    const lockTile = world.data.worldLockIndex === undefined ? undefined : world.getTileByIndex(world.data.worldLockIndex);
    if (!lockTile?.lock || !lockTile.worldLockData || lockTile.lock.ownerPlayerId !== from.playerId) {
      end(trade, "`4World Key transfer cancelled: this world is no longer owned by the key holder.``");
      return true;
    }
    keyTransfer = { worldName, from, to, world, lockTile };
  }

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
      if (keyTransfer) {
        const transfer = db!.query("UPDATE world_keys SET holder_player_id = ? WHERE world_name = ? AND holder_player_id = ?");
        if (transfer.run(keyTransfer.to.playerId, keyTransfer.worldName, keyTransfer.from.playerId).changes !== 1) throw new Error("world key ownership changed during the trade");
      }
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
  if (keyTransfer) {
    keyTransfer.lockTile.lock!.ownerPlayerId = keyTransfer.to.playerId;
    keyTransfer.lockTile.lock!.adminIds = [];
    if (keyTransfer.from.homeWorld === keyTransfer.worldName) keyTransfer.from.setHomeWorld(null);
    keyTransfer.world.refreshNameColors();
    tileFrom(keyTransfer.world, keyTransfer.lockTile).tileUpdate();
    keyTransfer.world.markDirty();
  }
  end(trade, keyTransfer ? `\`2Trade completed. ${clean(keyTransfer.to.tankIDName)} now owns ${clean(keyTransfer.worldName)}.\`\`` : "`2Trade completed.``");
  a.sendInventory();
  b.sendInventory();
  return true;
}

registerDialog("player_trade", async (player, action) => {
  const trade = sessions.get(player);
  if (!trade || action.get("trade_id") !== trade.id) return;
  if (!live(trade)) return end(trade, "`4Trade cancelled because a player left or the trade expired.``");
  const index = trade.players.indexOf(player);
  if (index < 0) return;
  const button = action.get("buttonClicked");
  if (button === "cancel" || button === "") return end(trade, "`4Trade cancelled.``");
  if (action.get("revision") !== String(trade.revision)) {
    const amount = action.get("amount");
    if (trade.selected[index] !== null && /^\d{0,3}$/.test(amount)) trade.drafts[index] = amount;
    player.variants.sendOnConsoleMessage("`4The trade changed. Review the current offers and try again.``");
    show(trade, player);
    return;
  }
  if (button === "open_inventory") {
    trade.selected[index] = null;
    trade.selectedWorldNames[index] = null;
    trade.drafts[index] = null;
    trade.views[index] = "inventory";
    return show(trade, player);
  }
  if (button === "next_page" || button === "previous_page") {
    if (trade.views[index] !== "inventory" || trade.selected[index] !== null) return show(trade, player);
    trade.pages[index] = Math.max(0, trade.pages[index]! + (button === "next_page" ? 1 : -1));
    return show(trade, player);
  }
  if (button === "back") {
    trade.selected[index] = null;
    trade.selectedWorldNames[index] = null;
    trade.drafts[index] = null;
    trade.views[index] = "summary";
    return show(trade, player);
  }
  if (button === "withdraw") {
    if (!trade.accepted[index]) return show(trade, player);
    trade.accepted[index] = false;
    trade.revision++;
    return announceChange(trade, index, `\`4${clean(player.tankIDName)} withdrew their acceptance.\`\``);
  }
  const picked = /^pick_(\d{1,8})$/.exec(button);
  if (picked) {
    const id = Number(picked[1]);
    const alreadyOffered = trade.offers[index]!.some((offer) => offer.id === id);
    const currentOffer = trade.offers[index]!.find((offer) => offer.id === id);
    const worldName = id === ITEM_ID.WORLD_KEY ? getWorldKeyName(player.playerId) : null;
    if (!alreadyOffered && (!getItem(id) || !isTradeable(id, player) || player.inventory.getAmount(id) < 1 || player.inventory.isEquipped(id) || (id === ITEM_ID.WORLD_KEY && (!worldName || player.inventory.getAmount(id) !== 1)))) {
      player.variants.sendOnConsoleMessage("`4You cannot offer that item. Unequip it first and check your World Key.``");
      return show(trade, player);
    }
    if (!alreadyOffered && trade.offers[index]!.length >= MAX_OFFERS) {
      player.variants.sendOnConsoleMessage("`4You can offer at most four different items. Remove one first.``");
      return show(trade, player);
    }
    trade.selected[index] = id;
    trade.selectedWorldNames[index] = id === ITEM_ID.WORLD_KEY ? currentOffer?.worldName ?? worldName : null;
    trade.drafts[index] = null;
    if (trade.accepted[index]) {
      trade.accepted[index] = false;
      trade.revision++;
      return announceChange(trade, index, `\`4${clean(player.tankIDName)} withdrew their acceptance.\`\``);
    }
    return show(trade, player);
  }
  if (button === "set_offer" || button === "set_one" || button === "set_max" || button === "remove_offer") {
    const id = trade.selected[index] ?? null;
    if (id === null) return show(trade, player);
    const offers = trade.offers[index]!;
    const position = offers.findIndex((offer) => offer.id === id);
    const itemName = clean(getItem(id)?.name ?? `Item ${id}`);
    let description: string;
    if (button === "remove_offer") {
      if (position < 0) return show(trade, player);
      offers.splice(position, 1);
      description = `removed ${itemName} from the trade`;
    } else {
      const rawAmount = button === "set_one" ? "1" : button === "set_max" ? String(Math.min(player.inventory.getAmount(id), 200)) : action.get("amount");
      const amount = Number(rawAmount);
      const worldName = id === ITEM_ID.WORLD_KEY ? trade.selectedWorldNames[index] : undefined;
      if (!/^\d{1,3}$/.test(rawAmount) || !getItem(id) || !isTradeable(id, player) || amount < 1 || amount > 200 || (id === ITEM_ID.WORLD_KEY && (amount !== 1 || !worldName || getWorldKeyName(player.playerId) !== worldName)) || player.inventory.getAmount(id) < amount || player.inventory.isEquipped(id) || (position < 0 && offers.length >= MAX_OFFERS)) {
        player.variants.sendOnConsoleMessage("`4You cannot offer that item or amount. Unequip it first.``");
        return show(trade, player);
      }
      if (position >= 0 && offers[position]!.amount === amount) {
        trade.selected[index] = null;
        trade.selectedWorldNames[index] = null;
        trade.drafts[index] = null;
        trade.views[index] = "summary";
        return show(trade, player);
      }
      if (position < 0) offers.push({ id, amount, ...(worldName ? { worldName } : {}) });
      else offers[position] = { id, amount, ...(worldName ? { worldName } : {}) };
      description = position < 0 ? `added ${amount} x ${itemName} to the trade` : `changed ${itemName} to ${amount}`;
    }
    trade.selected[index] = null;
    trade.selectedWorldNames[index] = null;
    trade.drafts[index] = null;
    trade.views[index] = "summary";
    trade.accepted = [false, false];
    trade.revision++;
    return announceChange(trade, index, `\`2${clean(player.tankIDName)} ${description}.\`\``);
  }
  if (button !== "accept") return;
  if (trade.selected[index] !== null) {
    player.variants.sendOnConsoleMessage("`4Set the amount or go back before accepting.``");
    return show(trade, player);
  }
  if (trade.accepted[index]) return show(trade, player);
  trade.accepted[index] = true;
  if (trade.accepted.every(Boolean)) {
    if (!(await commit(trade))) {
      trade.accepted = [false, false];
      trade.revision++;
      const message = "`4A player is saving. Both players must accept again.``";
      for (const participant of trade.players) participant.variants.sendOnConsoleMessage(message);
      show(trade);
      for (const participant of trade.players) participant.variants.sendOnTextOverlay(message);
    }
  } else {
    announceChange(trade, index, `\`2${clean(player.tankIDName)} accepted the trade. Review the offers before accepting.\`\``);
  }
});
