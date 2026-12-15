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
const sessions = new WeakMap<Player, { world: World; x: number; y: number }>();

function validDonationWorld(world: World): boolean {
  return world.name.startsWith("GROWCH") && world.data.worldLockIndex !== undefined && isEventActive("winterfest");
}

function showDonationDialog(player: Player): void {
  const session = sessions.get(player);
  if (!session) return;
  const progress = player.quests.stuff4toysProgress;
  const nextMilestone = DONATION_MILESTONES.find((milestone) => milestone > progress.donatedRarity);
  const body = nextMilestone
    ? `You have donated ${progress.donatedRarity.toLocaleString()} rarity. Your next reward is at ${nextMilestone.toLocaleString()} rarity.`
    : `You have donated ${progress.donatedRarity.toLocaleString()} rarity and earned every personal reward.`;
  const dialog = new DialogBuilder()
    .defaultColor()
    .embed("tilex", session.x)
    .embed("tiley", session.y)
    .addLabelWithIcon("`wStuff-4-Toys``", STUFF4TOYS_BOX_ID, "big")
    .addTextBox(body)
    .addSmallText("Enter an item ID and quantity. Items are consumed and their item-data rarity is added to your donation total.")
    .addInputBox("donation_item", "Item ID", "", 6)
    .addInputBox("donation_amount", "Quantity", "", 4)
    .addButtonWithIcon("donate_stuff4toys", STUFF4TOYS_BOX_ID, "Donate items")
    .addQuickExit()
    .endDialog("stuff4toys", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

export function openStuff4Toys(player: Player, world: World, block: TileData): void {
  if (block.fg !== STUFF4TOYS_BOX_ID) return;
  if (world !== player.world || !validDonationWorld(world)) {
    player.sendTextBubble("The Stuff-4-Toys drive is available in a locked GROWCH world during WinterFest.", true);
    return;
  }
  sessions.set(player, { world, x: block.x, y: block.y });
  showDonationDialog(player);
}

export class Stuff4ToysTile extends DefaultExtraTile {
  public override async onWrench(player: Player): Promise<boolean> {
    openStuff4Toys(player, this.world, this.data);
    return true;
  }
}

registerDialog("stuff4toys", async (player, action) => {
  const session = sessions.get(player);
  const target = tileFromDialog(player, action);
  if (!session || !target || target.world !== session.world || target.block.x !== session.x || target.block.y !== session.y || target.block.fg !== STUFF4TOYS_BOX_ID) return;
  if (target.world !== player.world || !validDonationWorld(target.world)) {
    player.sendTextBubble("The Stuff-4-Toys drive is not active in this world right now.", true);
    return;
  }
  if (action.get("buttonClicked") !== "donate_stuff4toys") return;

  const itemIdText = action.get("donation_item");
  const amountText = action.get("donation_amount");
  if (!/^\d{1,6}$/.test(itemIdText) || !/^[1-9]\d{0,3}$/.test(amountText)) {
    player.sendTextBubble("Enter a valid item ID and a positive quantity.", true);
    showDonationDialog(player);
    return;
  }
  const itemId = Number(itemIdText);
  const amount = Number(amountText);
  const item = getItem(itemId);
  const rarity = item?.rarity ?? 0;
  if (!item || itemId <= 0 || item.type === ActionTypes.SEED || !Number.isSafeInteger(rarity) || rarity <= 0 || amount > MAX_ITEM_STACK) {
    player.sendTextBubble("Only items with a positive rarity can be donated; seeds are not accepted.", true);
    showDonationDialog(player);
    return;
  }
  if (!Number.isSafeInteger(rarity * amount) || player.inventory.getAmount(itemId) < amount) {
    player.sendTextBubble(`You need ${amount} ${item.name} to make that donation.`, true);
    showDonationDialog(player);
    return;
  }
  if (player.removeItemInven(itemId, amount) !== amount) {
    showDonationDialog(player);
    return;
  }

  const rarityDonated = rarity * amount;
  const rewardIds = player.quests.recordStuff4ToysDonation(rarityDonated);
  for (const rewardId of rewardIds) {
    const added = player.addItemInven(rewardId, 1);
    if (added < 1) target.world.drop(player, player.state.x, player.state.y + 16, rewardId, 1 - added);
  }
  await player.saveToDatabase();
  player.sendTextBubble(`You donated ${amount} ${item.name} worth ${rarityDonated.toLocaleString()} rarity.`, true);
  showDonationDialog(player);
});
