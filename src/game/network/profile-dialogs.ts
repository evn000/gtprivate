import { DialogBuilder } from "../../utils/dialog-builder";
import { logger } from "../../utils/logger";
import { getItem } from "../item/item-utils";
import { Variant } from "../packets/variants";
import { MAX_LEVEL, Player } from "../player";
import { formatDuration } from "../player/play-mods";
import { PLAYER_ROLE_NAMES } from "../../constants";
import { ITEM_ID } from "../world/constants";
import { worldManager } from "../world/world-manager";
import { questDailyDialog, sendGoalsDialog } from "../quests";
import { registerDialog } from "./dialog-handler";
import { executeCommand } from "../commands/registry";
import { requestFriend, toggleIgnore, openReport } from "./social";
import { requestTrade } from "./trade";
import { openGuildCenter } from "./guild";

/** Buttons of the wrench menu that open one of the client's RML pages. */
const RML_PAGES: Record<string, string> = {
  seed_diary_customization: "show_seed_diary_ui",
  open_worldlock_storage: "show_world_lock_storage",
};

/**
 * The wrench menu a player gets for their own avatar: level card and account summary.
 */
export function selfProfileDialog(player: Player): string {
  const requiredXp = player.level >= MAX_LEVEL ? 0 : Player.requiredXpForLevel(player.level);
  const world = player.world;
  const tileX = Math.floor(player.state.x / 32);
  const tileY = Math.floor(player.state.y / 32);

  const dialog = new DialogBuilder()
    .embed("netID", player.netID)
    .raw("add_popup_name|WrenchMenu|\n")
    .defaultColor()
    .addPlayerInfo(player.formattedName, player.level, player.xp, requiredXp)
    .addSpacer("small");

  // active play mods, like the real game's "Active effects" list
  const mods = player.playMods.list();
  if (mods.length > 0) {
    dialog.addTextBox("`wActive effects:``");
    for (const { def, secondsLeft } of mods) {
      const left = secondsLeft > 0 ? ` \`o(\`w${formatDuration(secondsLeft)} \`oleft)\`\`` : "";
      dialog.addLabelWithIcon(`\`w${def.name}\`\`${left}`, def.displayItem, "small");
    }
    dialog.addSpacer("small");
  }

  const since = player.createdAt.toISOString().slice(0, 10);
  dialog
    .addTextBox(`\`oYou have \`w${player.inventory.max}\`\` backpack slots.\`\``)
    .addTextBox(
      world
        ? `\`oCurrent world: \`w${world.name}\`\` (\`w${tileX}\`\`, \`w${tileY}\`\`) (\`w${world.players.length}\`\` ${world.players.length === 1 ? "person" : "people"})\`\``
        : "`oYou are not in a world.``",
    )
    .addSpacer("small")
    .addTextBox(`\`oGems: \`w${player.gems}\`\`  Role: \`w${PLAYER_ROLE_NAMES[player.role] ?? "Player"}\`\``)
    .addSpacer("small")
    .addButton("daily_quests", "`2Daily Quests``")
    .addButton("role_goals", "`2Goals``")
    .addButton("guild_center", "`2Guild Center``")
    .addButton("legacy_god_quest", "`2Zeus Quest``")
    .addTextBox(`\`oTime played: \`w${formatDuration(player.playtime)}\`\``)
    .addTextBox(`\`oPlaying since: \`w${since}\`\` (\`w${player.accountAgeDays}\`\` ${player.accountAgeDays === 1 ? "day" : "days"} ago)\`\``)
    .addSpacer("small")
    .addQuickExit()
    .endDialog("popup", "", "Continue");

  return dialog.str();
}

/**
 * The wrench menu for another player's avatar.
 */
export function otherProfileDialog(target: Player, viewer?: Player): string {
  const dialog = new DialogBuilder()
    .embed("netID", target.netID)
    .raw("add_popup_name|WrenchMenu|\n")
    .defaultColor()
    .addLabelWithIcon(`${target.formattedName} (\`2${target.level}\`\`)\`\``, ITEM_ID.FIST, "big")
    .addSpacer("small");
  const world = viewer?.world;
  if (viewer && world && target.world === world && (viewer.isModerator || world.getOwnerPlayerId() === viewer.playerId || world.isWorldAdmin(viewer.playerId))) {
    dialog.addSpacer("small")
      .addButton("world_pull", "`2Pull``")
      .addButton("world_kick", "`4Kick``")
      .addButton("world_ban", "`4World Ban (1 hour)``");
    if (viewer.isModerator) {
      dialog.addButton("staff_mute", "`4Mute (10 minutes)``");
      dialog.addButton("staff_serverban", "`4Server Ban (1 day)``");
      dialog.addButton("staff_history", "`5Moderation History``");
    }
  }
  dialog.addSpacer("small")
    .addButton("trade", "`wTrade``")
    .addButton("sendpm", "`wSend Message``")
    .addButton("friend_add", "`wAdd as friend``")
    .addButton("show_clothes", "`wView worn clothes``")
    .addButton("ignore_player", "`wIgnore Player``")
    .addButton("report_player", "`wReport Player``");
  return dialog.addSpacer("small").addQuickExit().endDialog("popup", "", "Continue").str();
}

/** Worlds owned by a player among the loaded ones. */
function ownedWorldNames(player: Player): string[] {
  return worldManager.worlds.filter((world) => world.getOwnerPlayerId() === player.playerId).map((world) => world.name);
}

registerDialog("popup", async (player, action) => {
  const button = action.get("buttonClicked");
  const targetNetId = action.getInt("netID", 0, -1);
  const target = player.world?.players.find((other) => other.netID === targetNetId);

  // Quick shortcuts are only present in the player's own wrench popup.
  if (["home_world", "daily_quests", "role_goals", "guild_center", "legacy_god_quest", "my_worlds"].includes(button) && targetNetId !== player.netID) return;
  switch (button) {
    case "staff_mute": {
      if (!target || target === player || !Number.isSafeInteger(target.playerId) || target.playerId <= 0) return;
      await executeCommand(player, `mute #${target.playerId} 10m`);
      return;
    }
    case "staff_serverban": {
      if (!target || target === player || !Number.isSafeInteger(target.playerId) || target.playerId <= 0) return;
      await executeCommand(player, `serverban #${target.playerId} 1d`);
      return;
    }
    case "staff_history": {
      if (!target || !Number.isSafeInteger(target.playerId) || target.playerId <= 0) return;
      await executeCommand(player, `modhistory #${target.playerId}`);
      return;
    }
    case "world_pull":
    case "world_kick":
    case "world_ban": {
      if (!target || target === player || !Number.isSafeInteger(target.playerId) || target.playerId <= 0) return;
      await executeCommand(player, `${button.slice(6)} #${target.playerId}`);
      return;
    }
    case "daily_quests": {
      player.variants.sendOnDialogRequest(questDailyDialog(player));
      return;
    }
    case "role_goals": {
      sendGoalsDialog(player);
      return;
    }
    case "guild_center": {
      await openGuildCenter(player);
      return;
    }
    case "legacy_god_quest": {
      await executeCommand(player, "godquest");
      return;
    }
    case "my_worlds": {
      const dialog = new DialogBuilder()
        .defaultColor()
        .addLabel("Locked Worlds", "big")
        .addSpacer("small")
        .addTextBox("Place a World Lock in a world to lock it. Break your World Lock to unlock a world.")
        .addSpacer("small");
      for (const name of ownedWorldNames(player)) dialog.addWorldLinkButton(name, name, name);
      dialog.addSpacer("small").addQuickExit().endDialog("worlds_list", "", "Back");
      player.variants.sendOnDialogRequest(dialog.str());
      return;
    }
    case "show_clothes": {
      if (!target) return;
      const dialog = new DialogBuilder().defaultColor().addLabelWithIcon(`${target.formattedName}'s clothes`, ITEM_ID.WRENCH, "big").addSpacer("small");
      const worn = Object.values(target.inventory.clothes).filter((id) => id > 0);
      if (worn.length === 0) dialog.addTextBox("`oNothing worn.``");
      for (const id of worn) dialog.addLabelWithIcon(`\`w${getItem(id)?.name ?? id}\`\``, id, "small");
      dialog.addSpacer("small").addQuickExit().endDialog("clothes_end", "", "Close");
      player.variants.sendOnDialogRequest(dialog.str());
      return;
    }
    case "friend_add":
      if (target) await requestFriend(player, target);
      return;
    case "ignore_player":
      if (target) await toggleIgnore(player, target);
      return;
    case "report_player":
      if (target) openReport(player, target);
      return;
    case "trade":
      if (target) await requestTrade(player, target);
      return;
    case "sendpm":
      player.variants.sendOnConsoleMessage("`4That feature isn't available on this server yet.``");
      return;
    default: {
      const page = RML_PAGES[button];
      if (page) {
        player.variants.sendVariant(Variant.from("OnDialogRequestRML", page));
        return;
      }
      if (button) logger.debug({ button, player: player.tankIDName }, "unhandled wrench menu button");
    }
  }
});

registerDialog("worlds_list", () => {});
registerDialog("clothes_end", () => {});
registerDialog("wrench_end", () => {});
