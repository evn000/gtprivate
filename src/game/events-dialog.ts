import { DialogBuilder } from "../utils/dialog-builder";
import { Collection } from "../utils/collection";
import { items } from "./item/item-info";
import { getItem } from "./item/item-utils";
import { registerCommand } from "./commands/registry";
import { registerDialog } from "./network/dialog-handler";
import type { Player } from "./player";
import { MAX_ITEM_STACK } from "./player/inventory";
import { isEventActive } from "./events";
import { GROWGANOTH_GUARANTEED_PAIRS } from "./growganoth-guarantees";

const REWARD_TIERS: readonly { rarity: number; names: readonly string[] }[] = [
  { rarity: 1, names: ["Candy Corn"] },
  { rarity: 5, names: ["Pumpkin Candy", "Hanging Thread", "Angry Block"] },
  { rarity: 10, names: ["Vined Grandfather Clock", "Pumpkin Block", "Halloween Lantern", "Creepstone Platform"] },
  { rarity: 15, names: ["Jack O' Block", "Creepy Wallpaper"] },
  { rarity: 20, names: ["Twisted Roof", "Sigil Of K'Tesh", "Rickety Wallpaper"] },
  { rarity: 25, names: ["Lit Jack O' Block", "Hanging Bats"] },
  { rarity: 30, names: ["Vapor Vent", "Twisted Windows", "Spooky Window", "Rickety Window", "Looming Shadows", "Cobweb"] },
  { rarity: 35, names: ["Slick Black Hair", "Demon Cow Cube"] },
  { rarity: 40, names: ["Vined Statue of Enlightenment", "Vamp Vest", "Rickety Door", "Hellgate"] },
  { rarity: 45, names: ["Frankenhair"] },
  { rarity: 50, names: ["Twisted Mansion Door", "Haunted House", "Emo Hair", "Creepy Hair"] },
  { rarity: 55, names: ["Knife Head", "Evil Eye"] },
  { rarity: 60, names: ["Jack O' Lantern", "Crystal Ball Buddy"] },
  { rarity: 65, names: ["Eldritch Flame Wall Torch", "Boney Block"] },
  { rarity: 70, names: ["Zombie Hand Chair", "Wolfman Mask", "Skull Mask", "Mummy Mask", "Muerto Mask", "Hockey Mask", "Evil Grin", "Edvoid's Mistake", "Claw Glove"] },
  { rarity: 73, names: ["Neon Voodoo Mask - Pure White", "Fish Monster Mask", "Jack o' Lantern Mask", "Eldritch Flame", "Demon Clown Mask", "Creepy Baby Suit"] },
  { rarity: 75, names: ["Doppelganger Potion"] },
  { rarity: 80, names: ["Vampire Fangs", "Obake Lantern", "Creepy Baby Head Mask", "Buzzsaw"] },
  { rarity: 85, names: ["Haunted Mausoleum"] },
  { rarity: 90, names: ["Vampiress Dress", "Spooky Rags", "Nightmare Vampiress Dress", "Headsman's Hood", "Cultist Robe", "Cultist Hood"] },
  { rarity: 97, names: ["Stone Demon Statue", "Ghost Costume"] },
  { rarity: 100, names: ["Growmoji Ghost"] },
  { rarity: 101, names: ["Cape Tatters"] },
];

interface SacrificeSession {
  itemId?: number;
}

const sessions = new WeakMap<Player, SacrificeSession>();
const ticketSessions = new WeakMap<Player, { itemId?: number }>();

function sacrificeRarity(item: NonNullable<ReturnType<typeof getItem>>): number {
  const rarity = item.rarity ?? 999;
  return rarity >= 999 ? 1 : Math.max(1, rarity);
}

function normalizeItemName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function matchesSacrificedName(pattern: string, itemName: string): boolean {
  const normalizedPattern = normalizeItemName(pattern);
  if (normalizedPattern.startsWith("anysheetmusic")) {
    return itemName.startsWith("Sheet Music:") && normalizeItemName(itemName) !== normalizeItemName("Sheet Music: Blank");
  }
  if (normalizedPattern.startsWith("anyweathermachine")) {
    return itemName.startsWith("Weather Machine")
      && normalizeItemName(itemName) !== normalizeItemName("Weather Machine - Sunny")
      && normalizeItemName(itemName) !== normalizeItemName("Weather Machine - Stargazing");
  }
  return normalizedPattern === normalizeItemName(itemName);
}

function guaranteedRewardNames(sacrificedName: string): string[] {
  return GROWGANOTH_GUARANTEED_PAIRS
    .filter(([, sacrificed]) => matchesSacrificedName(sacrificed, sacrificedName))
    .map(([reward]) => reward);
}

function loadedIdByName(name: string): number | undefined {
  return [...items.meta.items.values()].find((item) => item.name && normalizeItemName(item.name) === normalizeItemName(name))?.id;
}

function guaranteedRewardIds(sacrificedName: string): { matched: boolean; ids: number[] } {
  const names = guaranteedRewardNames(sacrificedName);
  return {
    matched: names.length > 0,
    ids: [...new Set(names.map(loadedIdByName).filter((id): id is number => typeof id === "number" && id > 0 && Boolean(getItem(id))))],
  };
}

function showSelection(player: Player): void {
  const dialog = new DialogBuilder().defaultColor().addLabelWithIcon("Growganoth Sacrifice", 1208, "big")
    .addTextBox("Choose an item stack to sacrifice. Guaranteed Wiki exchanges return one item for each item sacrificed; other rewards depend on rarity and quantity.")
    .addSpacer("small");
  let count = 0;
  for (const [itemId, amount] of player.inventory.items) {
    const item = getItem(itemId);
    if (!item || amount <= 0 || itemId === 18 || itemId === 32 || itemId === 112) continue;
    dialog.addButtonWithIcon(`sacrifice_item_${itemId}`, itemId, `${item.name ?? `Item ${itemId}`} x${amount}`, "left", amount);
    count++;
  }
  if (count === 0) dialog.addSmallText("You have no items eligible for sacrifice.");
  player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("growganoth_sacrifice", "Close", "").str());
}

function showAmount(player: Player, itemId: number): void {
  const item = getItem(itemId);
  const owned = player.inventory.getAmount(itemId);
  if (!item || owned <= 0) return showSelection(player);
  const guaranteed = guaranteedRewardNames(item.name ?? "");
  const detail = guaranteed.length
    ? `Guaranteed one-for-one reward: ${guaranteed.join(", ")}.`
    : "A larger stack raises the rarity tier available for the reward.";
  const dialog = new DialogBuilder().defaultColor().addLabelWithIcon("Confirm Sacrifice", 1208, "big")
    .addTextBox(`Sacrifice ${item.name ?? `Item ${itemId}`} (rarity ${sacrificeRarity(item)}) to Growganoth?`)
    .addSmallText(`You own ${owned}. ${detail}`)
    .addInputBox("sacrifice_amount", "Amount", "1", 4)
    .addButtonWithIcon("sacrifice_confirm", itemId, "Sacrifice selected stack")
    .addButton("back", "Choose a different item")
    .addQuickExit().endDialog("growganoth_sacrifice", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

function rewardCandidates(maxRarity: number): number[] {
  const names = REWARD_TIERS.filter((tier) => tier.rarity <= maxRarity).flatMap((tier) => tier.names);
  return [...new Set(names.map(loadedIdByName).filter((id): id is number => typeof id === "number" && id > 0 && Boolean(getItem(id))))];
}

registerCommand({
  name: "sacrifice",
  description: "Select an item stack to sacrifice to Growganoth during Halloween.",
  usage: "/sacrifice",
  cooldown: 2,
  execute(player) {
    if (!player.world) return player.variants.sendOnConsoleMessage("`4Enter a world before sacrificing items.``");
    if (!isEventActive("halloween")) return player.variants.sendOnConsoleMessage("`4Growganoth is not active right now.``");
    sessions.set(player, {});
    showSelection(player);
  },
});

registerDialog("growganoth_sacrifice", (player, action) => {
  const session = sessions.get(player);
  if (!session || !player.world || !isEventActive("halloween")) return;
  const clicked = action.get("buttonClicked");
  if (clicked === "back") {
    delete session.itemId;
    return showSelection(player);
  }
  const selected = /^sacrifice_item_(\d+)$/.exec(clicked);
  if (selected) {
    const itemId = Number(selected[1]);
    const item = getItem(itemId);
    if (!item || player.inventory.getAmount(itemId) <= 0 || itemId === 18 || itemId === 32 || itemId === 112) return showSelection(player);
    session.itemId = itemId;
    return showAmount(player, itemId);
  }
  if (clicked !== "sacrifice_confirm" || !session.itemId) return;
  const itemId = session.itemId;
  const amountRaw = action.get("sacrifice_amount");
  if (!/^([1-9]\d{0,4})$/.test(amountRaw)) return showAmount(player, itemId);
  const amount = Number(amountRaw);
  const item = getItem(itemId);
  const owned = player.inventory.getAmount(itemId);
  if (!item || amount > owned || amount > MAX_ITEM_STACK || !player.world || !isEventActive("halloween")) return showAmount(player, itemId);

  const guaranteed = guaranteedRewardIds(item.name ?? "");
  if (guaranteed.matched) {
    if (!guaranteed.ids.length) {
      player.sendTextBubble("The guaranteed reward is not loaded; your items were not consumed.");
      return showAmount(player, itemId);
    }
    if (player.removeItemInven(itemId, amount) !== amount) return showAmount(player, itemId);
    const rewards: Collection<number, number> = new Collection();
    for (let index = 0; index < amount; index++) {
      const rewardId = guaranteed.ids[Math.floor(Math.random() * guaranteed.ids.length)]!;
      rewards.set(rewardId, (rewards.get(rewardId) ?? 0) + 1);
    }
    const world = player.world;
    for (const [rewardId, count] of rewards) world.drop(player, player.state.x + 8, player.state.y + 8, rewardId, count, { tree: true, noSimilar: true });
    player.sendTextBubble(`Growganoth returns ${amount} guaranteed one-for-one reward${amount === 1 ? "" : "s"} for your ${item.name}.`, true);
    player.variants.sendOnConsoleMessage(`Sacrificed ${amount} ${item.name}; guaranteed one-for-one exchange completed.`);
    delete session.itemId;
    return showSelection(player);
  }

  const totalRarity = Math.min(101, sacrificeRarity(item) * amount);
  const candidates = rewardCandidates(totalRarity);
  if (!candidates.length) {
    player.sendTextBubble("No Growganoth reward items for that rarity are loaded. Your items were not consumed.");
    return showAmount(player, itemId);
  }
  if (player.removeItemInven(itemId, amount) !== amount) return showAmount(player, itemId);
  const rewardId = candidates[Math.floor(Math.random() * candidates.length)]!;
  const world = player.world;
  world.drop(player, player.state.x + 8, player.state.y + 8, rewardId, 1, { tree: true, noSimilar: true });
  player.sendTextBubble(`Growganoth accepts your offering and returns ${getItem(rewardId)?.name ?? "a prize"}!`, true);
  player.variants.sendOnConsoleMessage(`Sacrificed ${amount} ${item.name ?? `Item ${itemId}`} (rarity value ${totalRarity}).`);
  delete session.itemId;
});

registerDialog("growganoth_sacrifice_end", () => {});

function showTicketItems(player: Player): void {
  const dialog = new DialogBuilder().defaultColor().addLabelWithIcon("Carnival Golden Tickets", 1898, "big")
    .addTextBox("Exchange 100 rarity worth of items for one Golden Ticket, or trade one World Lock for 30 tickets.")
    .addButtonWithIcon("ticket_world_lock", 242, "Trade 1 World Lock for 30 tickets")
    .addSpacer("small");
  for (const [itemId, amount] of player.inventory.items) {
    const item = getItem(itemId);
    const rarity = item?.rarity ?? 999;
    if (!item || amount <= 0 || itemId === 18 || itemId === 32 || itemId === 112 || itemId === 242 || rarity < 1 || rarity > 100) continue;
    dialog.addButtonWithIcon(`ticket_item_${itemId}`, itemId, `${item.name ?? `Item ${itemId}`} x${amount}`, "left", amount);
  }
  dialog.addQuickExit().endDialog("carnival_tickets", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

function showTicketAmount(player: Player, itemId: number): void {
  const item = getItem(itemId);
  if (!item || player.inventory.getAmount(itemId) <= 0) return showTicketItems(player);
  player.variants.sendOnDialogRequest(new DialogBuilder().defaultColor()
    .addLabelWithIcon("Exchange items for Golden Tickets", 1898, "big")
    .addSmallText(`Each ${item.rarity ?? 0}-rarity ${item.name ?? `Item ${itemId}`} contributes that much value.`)
    .addInputBox("ticket_amount", "Amount to exchange", "1", 5)
    .addButton("exchange_tickets", "Exchange for tickets")
    .addButton("ticket_back", "Back")
    .addQuickExit().endDialog("carnival_tickets", "Close", "").str());
}

registerCommand({
  name: "tickets",
  description: "Exchange items or a World Lock for Carnival Golden Tickets.",
  usage: "/tickets",
  cooldown: 2,
  execute(player) {
    if (!isEventActive("carnival")) return player.variants.sendOnConsoleMessage("`4The Carnival is not active right now.``");
    ticketSessions.set(player, {});
    showTicketItems(player);
  },
});

registerDialog("carnival_tickets", (player, action) => {
  const session = ticketSessions.get(player);
  if (!session || !isEventActive("carnival")) return;
  const clicked = action.get("buttonClicked");
  if (clicked === "ticket_back") {
    delete session.itemId;
    return showTicketItems(player);
  }
  if (clicked === "ticket_world_lock") {
    if (player.inventory.getAmount(242) < 1 || !player.inventory.canAddItem(1898, 30)) {
      player.sendTextBubble("You need a World Lock and room for 30 Golden Tickets.");
      return showTicketItems(player);
    }
    if (player.removeItemInven(242, 1) !== 1 || player.addItemInven(1898, 30) !== 30) return showTicketItems(player);
    player.sendTextBubble("Exchanged 1 World Lock for 30 Golden Tickets.", true);
    return showTicketItems(player);
  }
  const selected = /^ticket_item_(\d+)$/.exec(clicked);
  if (selected) {
    const itemId = Number(selected[1]);
    const item = getItem(itemId);
    if (!item || player.inventory.getAmount(itemId) <= 0 || (item.rarity ?? 999) < 1 || (item.rarity ?? 999) > 100) return showTicketItems(player);
    session.itemId = itemId;
    return showTicketAmount(player, itemId);
  }
  if (clicked !== "exchange_tickets" || !session.itemId) return;
  const itemId = session.itemId;
  const raw = action.get("ticket_amount");
  if (!/^[1-9]\d{0,4}$/.test(raw)) return showTicketAmount(player, itemId);
  const amount = Number(raw);
  const item = getItem(itemId);
  if (!item || amount > player.inventory.getAmount(itemId) || !isEventActive("carnival")) return showTicketAmount(player, itemId);
  const tickets = Math.floor((item.rarity ?? 0) * amount / 100);
  if (tickets < 1 || !player.inventory.canAddItem(1898, tickets)) {
    player.sendTextBubble("That stack is worth less than one ticket, or your backpack has no room for the tickets.");
    return showTicketAmount(player, itemId);
  }
  if (player.removeItemInven(itemId, amount) !== amount || player.addItemInven(1898, tickets) !== tickets) return showTicketAmount(player, itemId);
  player.sendTextBubble(`Exchanged ${amount} ${item.name ?? `Item ${itemId}`} for ${tickets} Golden Tickets.`, true);
  delete session.itemId;
  return showTicketItems(player);
});
