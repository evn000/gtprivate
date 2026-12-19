import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { DialogBuilder } from "../../utils/dialog-builder";
import { logger } from "../../utils/logger";
import { getItem } from "../item/item-utils";
import { getMaxTradeAmount, isRestrictedItem } from "../item/item-restrictions";
import { PlayerInventory, type Player } from "../player";
import { serverManager } from "../server/server-manager";
import { registerDialog } from "./dialog-handler";
import { isIgnored } from "./social";

type Offer = { id: number; amount: number };
type Trade = { id: string; players: [Player, Player]; offers: [Offer[], Offer[]]; selected: [number | null, number | null]; drafts: [string | null, string | null]; views: ["summary" | "inventory", "summary" | "inventory"]; pages: [number, number]; accepted: [boolean, boolean]; confirmed: [boolean, boolean]; revision: number; expires: number };
const MAX_OFFERS = 4;
const ITEMS_PER_PAGE = 8;
const sessions = new WeakMap<Player, Trade>();
const requests = new WeakMap<Player, { from: Player; id: string; expires: number; senderEpoch: number; recipientEpoch: number }>();
const departures = new WeakMap<Player, number>();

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
    theirs.forEach(({ id, amount }) => dialog.addLabelWithIcon(`${amount} x ${clean(getItem(id)?.name ?? `Item ${id}`)}`, id, "small"));
    if (!theirs.length) dialog.addTextBox("No items offered yet.");
    dialog.addSpacer("small").addLabel(`Your offer (${own.length}/${MAX_OFFERS})`, "big");
    own.forEach(({ id, amount }) => dialog.addButtonWithIcon(`pick_${id}`, id, `Edit: ${amount} x ${clean(getItem(id)?.name ?? `Item ${id}`)}`, "left", amount));
    if (!own.length) dialog.addTextBox("No items offered yet.");
    const selected = trade.selected[index] ?? null;
    if (selected !== null) {
      const current = own.find((offer) => offer.id === selected);
      dialog.addSpacer("small")
        .addLabelWithIcon(`Set amount: ${clean(getItem(selected)?.name ?? `Item ${selected}`)}`, selected, "small")
        .addTextBox(`You own ${player.inventory.getAmount(selected)}. Enter an amount from 1 to ${getMaxTradeAmount()}.`)
        .addInputBox("amount", "Amount:", trade.drafts[index] ?? current?.amount ?? 1, String(getMaxTradeAmount()).length)
        .addButton("set_offer", "Save amount")
        .addButton("set_one", "Set to 1")
        .addButton("set_max", "Set to maximum owned");
      if (current) dialog.addButton("remove_offer", "Remove from offer");
      dialog.addButton("back", "Back to trade");
    } else if (trade.views[index] === "inventory") {
      const items = [...player.inventory.items].filter(([id, amount]) => amount > 0 && !isRestrictedItem(id) && !!getItem(id) && !player.inventory.isEquipped(id));
      const lastPage = Math.max(0, Math.ceil(items.length / ITEMS_PER_PAGE) - 1);
      const page = Math.min(trade.pages[index]!, lastPage);
      trade.pages[index] = page;
      dialog.addSpacer("small").addTextBox(`Your backpack - select an item (${page + 1}/${lastPage + 1})`);
      for (const [id, amount] of items.slice(page * ITEMS_PER_PAGE, (page + 1) * ITEMS_PER_PAGE)) {
        dialog.addButtonWithIcon(`pick_${id}`, id, `${clean(getItem(id)?.name ?? `Item ${id}`)} (owned ${amount})`, "left", amount);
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
  const trade: Trade = { id: randomUUID(), players: [request.from, player], offers: [[], []], selected: [null, null], drafts: [null, null], views: ["summary", "summary"], pages: [0, 0], accepted: [false, false], confirmed: [false, false], revision: 0, expires: Date.now() + 300_000 };
  for (const p of trade.players) sessions.set(p, trade);
  show(trade);
});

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
  end(trade, "`2Trade completed.``");
  a.sendInventory();
  b.sendInventory();
  return true;
}

function showFinalConfirmation(trade: Trade): void {
  trade.players.forEach((player, index) => {
    const own = trade.offers[index]!;
    const theirs = trade.offers[1 - index]!;
    const dialog = new DialogBuilder().defaultColor().embed("trade_id", trade.id).embed("revision", trade.revision)
      .addLabel("Confirm Trade", "big")
      .addTextBox("Review the exact exchange. The items move only after both players confirm this screen.")
      .addSpacer("small").addLabel("You give", "small");
    if (!own.length) dialog.addTextBox("Nothing");
    own.forEach(({ id, amount }) => dialog.addLabelWithIcon(`${amount} x ${clean(getItem(id)?.name ?? `Item ${id}`)}`, id, "small"));
    dialog.addSpacer("small").addLabel("You receive", "small");
    if (!theirs.length) dialog.addTextBox("Nothing");
    theirs.forEach(({ id, amount }) => dialog.addLabelWithIcon(`${amount} x ${clean(getItem(id)?.name ?? `Item ${id}`)}`, id, "small"));
    if (!own.length || !theirs.length) {
      dialog.addSpacer("small").addTextBox("Scam warning: one side gives items without receiving any. Only confirm if this is intentional.");
    }
    dialog.addSpacer("small").addTextBox(`Your confirmation: ${trade.confirmed[index] ? "confirmed" : "waiting"}; other player: ${trade.confirmed[1 - index] ? "confirmed" : "waiting"}.`)
      .addButton("confirm_trade", trade.confirmed[index] ? "Confirmed" : "Confirm Exchange")
      .addButton("review_trade", "Back to Offers")
      .endDialog("trade_confirmation", "Close", "");
    player.variants.sendOnDialogRequest(dialog.str(), 0);
  });
}

registerDialog("trade_confirmation", (player, action) => {
  const trade = sessions.get(player);
  if (!trade || action.get("trade_id") !== trade.id || !live(trade)) return;
  const index = trade.players.indexOf(player);
  if (index < 0) return;
  if (action.get("revision") !== String(trade.revision)) return show(trade, player);
  const button = action.get("buttonClicked");
  if (button === "review_trade" || button === "") {
    trade.accepted = [false, false];
    trade.confirmed = [false, false];
    trade.revision++;
    show(trade);
    return;
  }
  if (button !== "confirm_trade" || !trade.accepted.every(Boolean) || trade.confirmed[index]) return showFinalConfirmation(trade);
  trade.confirmed[index] = true;
  if (trade.confirmed.every(Boolean)) {
    if (!commit(trade)) {
      trade.accepted = [false, false];
      trade.confirmed = [false, false];
      trade.revision++;
      for (const participant of trade.players) participant.variants.sendOnConsoleMessage("`4A player is saving. Both players must review and accept the trade again.``");
      show(trade);
    }
    return;
  }
  for (const participant of trade.players) participant.variants.sendOnConsoleMessage("`2One player confirmed. The exchange completes only after both confirm.``");
  showFinalConfirmation(trade);
});

registerDialog("player_trade", (player, action) => {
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
    trade.drafts[index] = null;
    trade.views[index] = "summary";
    return show(trade, player);
  }
  if (button === "withdraw") {
    if (!trade.accepted[index]) return show(trade, player);
    trade.accepted[index] = false;
    trade.confirmed = [false, false];
    trade.revision++;
    return announceChange(trade, index, `\`4${clean(player.tankIDName)} withdrew their acceptance.\`\``);
  }
  const picked = /^pick_(\d{1,8})$/.exec(button);
  if (picked) {
    const id = Number(picked[1]);
    const alreadyOffered = trade.offers[index]!.some((offer) => offer.id === id);
    if (!alreadyOffered && (!getItem(id) || isRestrictedItem(id) || player.inventory.getAmount(id) < 1 || player.inventory.isEquipped(id))) {
      player.variants.sendOnConsoleMessage("`4You cannot offer that item. Unequip it first.``");
      return show(trade, player);
    }
    if (!alreadyOffered && trade.offers[index]!.length >= MAX_OFFERS) {
      player.variants.sendOnConsoleMessage("`4You can offer at most four different items. Remove one first.``");
      return show(trade, player);
    }
    trade.selected[index] = id;
    trade.drafts[index] = null;
    if (trade.accepted[index]) {
      trade.accepted[index] = false;
      trade.confirmed = [false, false];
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
      const rawAmount = button === "set_one" ? "1" : button === "set_max" ? String(Math.min(player.inventory.getAmount(id), getMaxTradeAmount())) : action.get("amount");
      const amount = Number(rawAmount);
      if (!/^\d{1,8}$/.test(rawAmount) || !getItem(id) || isRestrictedItem(id) || amount < 1 || amount > getMaxTradeAmount() || player.inventory.getAmount(id) < amount || player.inventory.isEquipped(id) || (position < 0 && offers.length >= MAX_OFFERS)) {
        player.variants.sendOnConsoleMessage("`4You cannot offer that item or amount. Unequip it first.``");
        return show(trade, player);
      }
      if (position >= 0 && offers[position]!.amount === amount) {
        trade.selected[index] = null;
        trade.drafts[index] = null;
        trade.views[index] = "summary";
        return show(trade, player);
      }
      if (position < 0) offers.push({ id, amount });
      else offers[position] = { id, amount };
      description = position < 0 ? `added ${amount} x ${itemName} to the trade` : `changed ${itemName} to ${amount}`;
    }
    trade.selected[index] = null;
    trade.drafts[index] = null;
    trade.views[index] = "summary";
    trade.accepted = [false, false];
    trade.confirmed = [false, false];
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
    trade.confirmed = [false, false];
    showFinalConfirmation(trade);
  } else {
    announceChange(trade, index, `\`2${clean(player.tankIDName)} accepted the trade. Review the offers before accepting.\`\``);
  }
});
