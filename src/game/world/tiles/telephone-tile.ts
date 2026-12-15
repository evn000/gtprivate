import { DialogBuilder } from "../../../utils/dialog-builder";
import { registerDialog, tileFromDialog } from "../../network/dialog-handler";
import { getItem } from "../../item/item-utils";
import type { Player } from "../../player";
import { questDailyDialog } from "../../quests/daily-quest";
import { Tile } from "../tile";
import type { TileData } from "../types";
import type { World } from "../world";

const TELEPHONE_ID = 3898;
const sessions = new WeakMap<Player, { world: World; x: number; y: number }>();

function inRange(player: Player, tile: TileData): boolean {
  const playerX = Math.floor((player.state.x + 10) / 32);
  const playerY = Math.floor((player.state.y + 16) / 32);
  return Math.max(Math.abs(playerX - tile.x), Math.abs(playerY - tile.y)) <= 3;
}

function showTelephone(player: Player): void {
  const session = sessions.get(player);
  if (!session) return;
  const dialog = new DialogBuilder()
    .defaultColor()
    .embed("tilex", session.x)
    .embed("tiley", session.y)
    .addLabelWithIcon("`wTelephone``", TELEPHONE_ID, "big")
    .addTextBox("Dial a five-digit number to reach an available Growtopia service.")
    .addInputBox("telephone_number", "Phone number", "", 5)
    .addButton("telephone_dial", "Dial")
    .addQuickExit()
    .endDialog("telephone", "Hang up", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

function showOperator(player: Player): void {
  const session = sessions.get(player);
  if (!session) return;
  const dialog = new DialogBuilder()
    .defaultColor()
    .embed("tilex", session.x)
    .embed("tiley", session.y)
    .addLabelWithIcon("`wTelephone Operator``", TELEPHONE_ID, "big")
    .addTextBox("Who would you like to call? Available names: Locke, Beverly Hills, Growtopizza, Crazy Jim.")
    .addInputBox("telephone_npc", "NPC name", "", 24)
    .addButton("telephone_operator_call", "Connect")
    .addQuickExit()
    .endDialog("telephone", "Hang up", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

function callNumber(player: Player, number: string): void {
  switch (number) {
    case "00000":
      showOperator(player);
      return;
    case "12345":
      player.variants.sendOnDialogRequest(questDailyDialog(player));
      return;
    case "53785":
      player.sendTextBubble("The Sales-Man is not connected to a trade catalog on this server yet.", true);
      return;
    case "52368":
      player.sendTextBubble("The ghost-removal service is not available on this server yet.", true);
      return;
    case "30912":
    case "02893":
    case "90210":
    case "77777":
      player.sendTextBubble("You hear a response, but that telephone service has no gameplay handler on this server yet.", true);
      return;
    default:
      player.sendTextBubble("That number is not in service.", true);
  }
}

export class TelephoneTile extends Tile {
  public override async onWrench(player: Player): Promise<boolean> {
    if (!(await super.onWrench(player))) return false;
    if (!inRange(player, this.data)) {
      player.sendTextBubble("The phone cord doesn't reach that far!", true);
      return true;
    }
    sessions.set(player, { world: this.world, x: this.data.x, y: this.data.y });
    showTelephone(player);
    return true;
  }
}

registerDialog("telephone", async (player, action) => {
  const session = sessions.get(player);
  const target = tileFromDialog(player, action);
  if (!session || !target || target.world !== session.world || target.block.x !== session.x || target.block.y !== session.y || target.block.fg !== TELEPHONE_ID) return;
  if (!inRange(player, target.block)) {
    player.sendTextBubble("The phone cord doesn't reach that far!", true);
    return;
  }

  const button = action.get("buttonClicked");
  if (button === "telephone_dial") {
    const number = action.get("telephone_number");
    if (!/^\d{5}$/.test(number)) {
      player.sendTextBubble("Enter a five-digit phone number.", true);
      showTelephone(player);
      return;
    }
    callNumber(player, number);
    return;
  }

  if (button === "telephone_operator_call") {
    const npc = action.get("telephone_npc").trim().toLowerCase();
    if (npc === "crazy jim") {
      player.variants.sendOnDialogRequest(questDailyDialog(player));
      return;
    }
    if (["locke", "beverly hills", "growtopizza"].includes(npc)) {
      player.sendTextBubble(`The operator connected you to ${npc}, but that NPC has no gameplay handler on this server yet.`, true);
      return;
    }
    player.sendTextBubble("The operator couldn't find that NPC.", true);
    showOperator(player);
  }
});
