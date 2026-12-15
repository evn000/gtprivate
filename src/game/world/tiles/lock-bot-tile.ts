import { TANK_PACKET_TYPE } from "../../../constants";
import { DialogBuilder } from "../../../utils/dialog-builder";
import { registerDialog, tileFromDialog } from "../../network/dialog-handler";
import { getItem } from "../../item/item-utils";
import { GameUpdatePacket } from "../../packets/game-packet";
import type { Player } from "../../player";
import { DefaultExtraTile } from "./default-extra-tile";
import { LockPermission } from "../constants";
import type { TileData } from "../types";
import type { World } from "../world";

const LOCK_BOT_ID = 3682;
const LOCK_BOT_REMOTE_ID = 3684;
const LOCK_BOT_LIFETIME_MS = 24 * 60 * 60 * 1000;

interface LockBotOffer {
  itemId: number;
  costItemId: number;
  cost: number;
}

const OFFERS: readonly LockBotOffer[] = [
  { itemId: 204, costItemId: 202, cost: 5 },
  { itemId: 206, costItemId: 204, cost: 3 },
  { itemId: 242, costItemId: 206, cost: 5 },
  { itemId: 5262, costItemId: 206, cost: 2 },
  { itemId: 5954, costItemId: 242, cost: 1 },
  { itemId: 3156, costItemId: 242, cost: 3 },
  { itemId: 3676, costItemId: 242, cost: 5 },
  { itemId: 8878, costItemId: 242, cost: 6 },
  { itemId: LOCK_BOT_REMOTE_ID, costItemId: 242, cost: 10 },
  { itemId: 5258, costItemId: 242, cost: 10 },
  { itemId: 6140, costItemId: 242, cost: 15 },
  { itemId: 1280, costItemId: 242, cost: 15 },
  { itemId: 3560, costItemId: 242, cost: 20 },
  { itemId: 7190, costItemId: 242, cost: 65 },
  { itemId: 1486, costItemId: 1796, cost: 1 },
  { itemId: 5264, costItemId: 1796, cost: 5 },
  { itemId: 5260, costItemId: 1796, cost: 10 },
  { itemId: 12480, costItemId: 242, cost: 10 },
  { itemId: 12482, costItemId: 242, cost: 10 },
  { itemId: 12484, costItemId: 242, cost: 10 },
  { itemId: 12358, costItemId: 242, cost: 50 },
  { itemId: 13790, costItemId: 242, cost: 25 },
];

interface LockBotSession {
  world: World;
  x: number;
  y: number;
}

const sessions = new WeakMap<Player, LockBotSession>();

function itemName(id: number): string {
  return getItem(id)?.name ?? `item ${id}`;
}

export class LockBotTile extends DefaultExtraTile {
  public expireIfExpired(): boolean {
    let expiresAt = this.data.lockBot?.expiresAt;
    if (!expiresAt) {
      expiresAt = Date.now() + LOCK_BOT_LIFETIME_MS;
      this.data.lockBot = { expiresAt };
      this.world.markDirty();
    }
    if (expiresAt > Date.now()) return false;

    this.data.fg = 0;
    this.data.damage = 0;
    delete this.data.lockBot;
    this.world.markDirty();
    return true;
  }

  public override serialize(buffer: Parameters<DefaultExtraTile["serialize"]>[0]): void {
    if (this.expireIfExpired()) return;
    super.serialize(buffer);
  }

  public override async onWrench(player: Player): Promise<boolean> {
    if (!(await super.onWrench(player))) return false;
    if (this.expireIfExpired()) {
      this.tileUpdate();
      player.sendTextBubble("Lock-Bot has left for another world.", true);
      return true;
    }

    const dialog = new DialogBuilder()
      .defaultColor()
      .embed("tilex", this.data.x)
      .embed("tiley", this.data.y)
      .addLabelWithIcon("`wLock-Bot``", LOCK_BOT_ID, "big")
      .addTextBox("Trade locks for useful items. Lock-Bot will leave after 24 hours.")
      .addSpacer("small");

    for (const [index, offer] of OFFERS.entries()) {
      dialog.addButtonWithIcon(`lockbot_buy_${index}`, offer.itemId, `${itemName(offer.itemId)} — ${offer.cost} ${itemName(offer.costItemId)}`);
    }

    player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("lock_bot_trade", "Close", "").str());
    sessions.set(player, { world: this.world, x: this.data.x, y: this.data.y });
    return true;
  }

  public async placeFromRemote(player: Player): Promise<boolean> {
    if (this.data.fg !== 0 || !(await this.world.hasTilePermission(player, this.data, LockPermission.BUILD))) return false;
    if (player.inventory.getAmount(LOCK_BOT_REMOTE_ID) < 1) return false;
    if (player.removeItemInven(LOCK_BOT_REMOTE_ID, 1) !== 1) return false;

    this.data.fg = LOCK_BOT_ID;
    this.data.damage = 0;
    this.data.resetStateAt = 0;
    this.data.lockBot = { expiresAt: Date.now() + LOCK_BOT_LIFETIME_MS };
    this.world.broadcast(GameUpdatePacket.create({
      type: TANK_PACKET_TYPE.TILE_CHANGE_REQUEST,
      netID: -1,
      itemID: LOCK_BOT_ID,
      tileX: this.data.x,
      tileY: this.data.y,
    }).parse()!);
    this.tileUpdate();
    this.world.markDirty();
    return true;
  }
}

export async function placeLockBotFromRemote(player: Player, world: World, block: TileData): Promise<boolean> {
  return new LockBotTile(world, block).placeFromRemote(player);
}

registerDialog("lock_bot_trade", async (player, action) => {
  const session = sessions.get(player);
  const target = tileFromDialog(player, action);
  if (!session || !target || target.world !== session.world || target.block.x !== session.x || target.block.y !== session.y || target.block.fg !== LOCK_BOT_ID) return;
  const match = /^lockbot_buy_(\d+)$/.exec(action.get("buttonClicked"));
  if (!match) return;
  const offer = OFFERS[Number(match[1])];
  if (!offer || !(await target.world.hasTilePermission(player, target.block, LockPermission.BUILD))) return;

  const bot = new LockBotTile(target.world, target.block);
  if (bot.expireIfExpired()) {
    bot.tileUpdate();
    player.sendTextBubble("Lock-Bot has left for another world.", true);
    return;
  }

  if (player.inventory.getAmount(offer.costItemId) < offer.cost) {
    player.sendTextBubble(`You need ${offer.cost} ${itemName(offer.costItemId)} to buy ${itemName(offer.itemId)}.`, true);
    return;
  }
  if (!player.inventory.canAddItem(offer.itemId)) {
    player.sendTextBubble("Make room in your backpack before trading.", true);
    return;
  }

  if (player.removeItemInven(offer.costItemId, offer.cost) !== offer.cost) return;
  if (player.addItemInven(offer.itemId, 1) !== 1) {
    player.addItemInven(offer.costItemId, offer.cost);
    player.sendTextBubble("The trade could not be completed; your locks were returned.", true);
    return;
  }
  await player.saveToDatabase();
  player.sendTextBubble(`You traded ${offer.cost} ${itemName(offer.costItemId)} for ${itemName(offer.itemId)}.`, true);
  await bot.onWrench(player);
});
