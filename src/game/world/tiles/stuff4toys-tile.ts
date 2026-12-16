import { DialogBuilder } from "../../../utils/dialog-builder";
import { registerDialog, tileFromDialog } from "../../network/dialog-handler";
import { getItem } from "../../item/item-utils";
import type { Player } from "../../player";
import { MAX_ITEM_STACK } from "../../player/inventory";
import { ActionTypes } from "../constants";
import type { TileData } from "../types";
import type { World } from "../world";
import { DefaultExtraTile } from "./default-extra-tile";
import { isEventActive } from "../../events";

const STUFF4TOYS_BOX_ID = 4264;
const DONATION_MILESTONES = [100_000, 250_000, 500_000, 1_000_000] as const;

interface DonationSession {
  world: World;
  x?: number;
  y?: number;
  itemId?: number;
}

const sessions = new WeakMap<Player, DonationSession>();

function validDonationWorld(world: World): boolean {
  return world.name.startsWith("GROWCH") && isEventActive("winterfest");
}

function donationProgressText(player: Player): string {
  const progress = player.quests.stuff4toysProgress;
  const nextMilestone = DONATION_MILESTONES.find((milestone) => milestone > progress.donatedRarity);
  return nextMilestone
    ? `You have donated ${progress.donatedRarity.toLocaleString()} rarity. Your next reward is at ${nextMilestone.toLocaleString()} rarity.`
    : `You have donated ${progress.donatedRarity.toLocaleString()} rarity and earned every personal reward.`;
}

function addTileBinding(dialog: DialogBuilder, session: DonationSession): DialogBuilder {
  if (session.x !== undefined && session.y !== undefined) dialog.embed("tilex", session.x).embed("tiley", session.y);
  return dialog;
}

function showDonationSelection(player: Player): void {
  const session = sessions.get(player);
  if (!session) return;
  const dialog = addTileBinding(new DialogBuilder().defaultColor(), session)
    .addLabelWithIcon("`wStuff-4-Toys``", STUFF4TOYS_BOX_ID, "big")
    .addTextBox(donationProgressText(player))
    .addSmallText("Choose an item in your backpack. Items are consumed and their item-data rarity is added to your donation total.")
    .addSpacer("small");

  let count = 0;
  for (const [itemId, amount] of player.inventory.items) {
    const item = getItem(itemId);
    const rarity = item?.rarity ?? 0;
    if (!item || amount <= 0 || itemId === 18 || itemId === 32 || itemId === 112 || item.type === ActionTypes.SEED || !Number.isSafeInteger(rarity) || rarity <= 0) continue;
    dialog.addButtonWithIcon(`donation_item_${itemId}`, itemId, `${item.name ?? `Item ${itemId}`} x${amount} (rarity ${rarity})`, "left", amount);
    count++;
  }
  if (count === 0) dialog.addSmallText("You have no eligible items to donate.");
  player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("stuff4toys", "Close", "").str());
}

function showDonationAmount(player: Player, itemId: number): void {
  const session = sessions.get(player);
  const item = getItem(itemId);
  const owned = player.inventory.getAmount(itemId);
  if (!session || !item || owned <= 0) return showDonationSelection(player);

  const dialog = addTileBinding(new DialogBuilder().defaultColor(), session)
    .addLabelWithIcon("Confirm Stuff-4-Toys Donation", itemId, "big")
    .addTextBox(`${donationProgressText(player)} Donate ${item.name ?? `Item ${itemId}`} (rarity ${item.rarity ?? 0})?`)
    .addSmallText(`You have ${owned} in your backpack.`)
    .addInputBox("donation_amount", "Quantity", "1", 4)
    .addButtonWithIcon("donate_stuff4toys", itemId, "Donate selected item")
    .addButton("donation_back", "Choose a different item");
  player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("stuff4toys", "Close", "").str());
}

function isCurrentDonationSession(player: Player, session: DonationSession, action: import("../../../utils/text-parser").TextParser): boolean {
  if (player.world !== session.world || !validDonationWorld(session.world)) return false;
  if (session.x === undefined || session.y === undefined) return true;
  const target = tileFromDialog(player, action);
  return target?.world === session.world && target.block.x === session.x && target.block.y === session.y && target.block.fg === STUFF4TOYS_BOX_ID;
}

export function openStuff4Toys(player: Player, world: World, block?: TileData): void {
  if (block && block.fg !== STUFF4TOYS_BOX_ID) return;
  if (world !== player.world || !validDonationWorld(world)) {
    player.sendTextBubble("The Stuff-4-Toys drive is available in a GROWCH world during WinterFest.", true);
    return;
  }
  sessions.set(player, { world, ...(block ? { x: block.x, y: block.y } : {}) });
  showDonationSelection(player);
}

export class Stuff4ToysTile extends DefaultExtraTile {
  public override async onWrench(player: Player): Promise<boolean> {
    openStuff4Toys(player, this.world, this.data);
    return true;
  }
}

registerDialog("stuff4toys", async (player, action) => {
  const session = sessions.get(player);
  if (!session || !isCurrentDonationSession(player, session, action)) return;
  const clicked = action.get("buttonClicked");
  if (clicked === "donation_back") {
    delete session.itemId;
    return showDonationSelection(player);
  }

  const selected = /^donation_item_(\d+)$/.exec(clicked);
  if (selected) {
    const itemId = Number(selected[1]);
    const item = getItem(itemId);
    if (!item || item.type === ActionTypes.SEED || (item.rarity ?? 0) <= 0 || player.inventory.getAmount(itemId) <= 0) return showDonationSelection(player);
    session.itemId = itemId;
    return showDonationAmount(player, itemId);
  }

  if (clicked !== "donate_stuff4toys" || session.itemId === undefined) return;
  const itemId = session.itemId;
  const amountText = action.get("donation_amount");
  if (!/^[1-9]\d{0,3}$/.test(amountText)) {
    player.sendTextBubble("Enter a positive quantity.", true);
    return showDonationAmount(player, itemId);
  }
  const amount = Number(amountText);
  const item = getItem(itemId);
  const rarity = item?.rarity ?? 0;
  if (!item || item.type === ActionTypes.SEED || !Number.isSafeInteger(rarity) || rarity <= 0 || amount > MAX_ITEM_STACK || player.inventory.getAmount(itemId) < amount) {
    player.sendTextBubble("Choose an eligible item and a quantity you have in your backpack.", true);
    return showDonationSelection(player);
  }
  if (!Number.isSafeInteger(rarity * amount) || player.removeItemInven(itemId, amount) !== amount) return showDonationAmount(player, itemId);

  const rarityDonated = rarity * amount;
  const rewardIds = player.quests.recordStuff4ToysDonation(rarityDonated);
  for (const rewardId of rewardIds) {
    const added = player.addItemInven(rewardId, 1);
    if (added < 1) session.world.drop(player, player.state.x, player.state.y + 16, rewardId, 1 - added);
  }
  await player.saveToDatabase();
  player.sendTextBubble(`You donated ${amount} ${item.name} worth ${rarityDonated.toLocaleString()} rarity.`, true);
  delete session.itemId;
  showDonationSelection(player);
});
