import { CHARACTER_STATE, PLAYER_ROLE, PLAYER_ROLE_NAMES, playerRoleRank } from "../../constants";
import { DialogBuilder } from "../../utils/dialog-builder";
import { searchItemNames } from "../item/item-search";
import { PlayerDB } from "../../database/services/player-db";
import { items } from "../item/item-info";
import { getItem } from "../item/item-utils";
import { Variant } from "../packets/variants";
import type { Player } from "../player";
import { serverManager } from "../server/server-manager";
import { registerDialog } from "../network/dialog-handler";
import { isIgnored } from "../network/social";
import { homeWorldDialog } from "../network/home-world-dialog";
import { requestTrade } from "../network/trade";
import { getModerationHistory, recordModerationAction, revokeModerationActions } from "../network/moderation";
import { questDailyDialog, sendGoalsDialog } from "../quests";
import { ActionTypes, ITEM_ID, LOCKS } from "../world/constants";
import type { World } from "../world/world";
import { worldManager } from "../world/world-manager";
import { canUseCommand, commands, registerCommand, type ChatCommand } from "./registry";

const ROLE_NAMES = PLAYER_ROLE_NAMES;

/**
 * Resolves a command target written as `/name` (exact GrowID), `name`, or `#id`
 * (database id) to an online player or a database record.
 */
async function resolveTarget(raw: string): Promise<{ online?: Player; playerId?: number; name?: string; role?: PLAYER_ROLE } | null> {
  if (raw.startsWith("#")) {
    const id = Number.parseInt(raw.slice(1), 10);
    if (Number.isNaN(id)) return null;
    const online = serverManager.players.find((player) => player.playerId === id);
    if (online) return { online, playerId: id, name: online.tankIDName, role: online.role };
    const record = await PlayerDB.getById(id);
    return record ? { playerId: record.id, name: record.name, role: (record.role_id ?? PLAYER_ROLE.BASIC) as PLAYER_ROLE } : null;
  }

  const name = raw.replace(/^\//, "").trim().toLowerCase();
  if (!name) return null;
  const online = serverManager.players.find((player) => player.tankIDName.toLowerCase() === name);
  if (online) return { online, playerId: online.playerId, name: online.tankIDName, role: online.role };
  const record = await PlayerDB.getByName(name);
  return record ? { playerId: record.id, name: record.name, role: (record.role_id ?? PLAYER_ROLE.BASIC) as PLAYER_ROLE } : null;
}

function sendTargetUsage(player: Player, usage: string): void {
  player.variants.sendOnConsoleMessage("`4Usage: " + usage + "`o - target is `/username`` or `#id``");
}

/** Parses duration strings like `30s`, `10m`, `2h`, `1d` or plain numbers (seconds). */
function parseDurationMs(raw?: string): number | null {
  if (!raw) return null;
  const match = /^(\d+)([smhd])?$/i.exec(raw.trim());
  if (!match) return null;
  const value = Number.parseInt(match[1] ?? "", 10);
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_592_000) return null;

  const unit = (match[2] ?? "s").toLowerCase();
  switch (unit) {
    case "s":
      return value * 1000;
    case "m":
      return value * 60_000;
    case "h":
      return value * 3_600_000;
    case "d":
      return value * 86_400_000;
    default:
      return null;
  }
}

function formatDuration(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const mins = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (mins < 60) return remSec ? `${mins}m ${remSec}s` : `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMin = mins % 60;
  return remMin ? `${hours}h ${remMin}m` : `${hours}h`;
}

/**
 * Checks whether `actor` can perform a world moderation action (`ban`, `unban`, `kick`)
 * in `world` against an optional `target`.
 */
function canModerateWorld(
  actor: Player,
  world: World,
  target?: { online?: Player; playerId?: number; role?: PLAYER_ROLE },
): { ok: true } | { ok: false; reason: string } {
  if (target?.playerId !== undefined && target.playerId === actor.playerId) {
    return { ok: false, reason: "`4You cannot perform this action on yourself.``" };
  }

  const isServerStaff = actor.isModerator;
  const isWorldOwner = world.getOwnerPlayerId() === actor.playerId;
  const isWorldAdmin = world.isWorldAdmin(actor.playerId);

  if (!isServerStaff && !isWorldOwner && !isWorldAdmin) {
    return { ok: false, reason: "`4You don't have permission to moderate this world.``" };
  }

  if (actor.world !== world) {
    return { ok: false, reason: "`4You can only moderate your current world.``" };
  }

  if (target) {
    const targetRole = target.online?.role ?? target.role ?? PLAYER_ROLE.BASIC;
    if ((!isServerStaff && playerRoleRank(targetRole) >= playerRoleRank(PLAYER_ROLE.MODERATOR)) ||
        (isServerStaff && playerRoleRank(targetRole) >= playerRoleRank(actor.role))) {
      return { ok: false, reason: "`4You cannot moderate this staff member.``" };
    }

    const targetId = target.online?.playerId ?? target.playerId;
    if (targetId !== undefined && !isServerStaff && world.getOwnerPlayerId() === targetId) {
      return { ok: false, reason: "`4You cannot target the world owner.``" };
    }
  }

  return { ok: true };
}

registerCommand({
  name: "help",
  aliases: ["?"],
  description: "Shows available commands",
  usage: "/help [command]",
  cooldown: 2,
  execute(player, args) {
    const requested = args[0]?.replace(/^\//, "").toLowerCase();
    if (requested) {
      const command = commands.get(requested) ?? commands.find((entry) => (entry.aliases ?? []).includes(requested));
      if (!command) return player.variants.sendOnConsoleMessage("It seems that command doesn't exist.");

      const dialog = new DialogBuilder()
        .defaultColor()
        .addLabelWithIcon(`/${command.name}`, ITEM_ID.WRENCH, "small")
        .addSpacer("small")
        .addSmallText(`Description: ${command.description}`) .addSmallText(`Usage: ${command.usage ?? `/${command.name}`}`)
        .addSmallText(`Aliases: ${command.aliases?.length ? command.aliases.map((alias) => `/${alias}`).join(", ") : "None"}`) .addSmallText(`Cooldown: ${command.cooldown ?? 1}s`)
        .addSmallText(`Role: ${ROLE_NAMES[command.role ?? PLAYER_ROLE.BASIC]}`) .addQuickExit() .endDialog("help_end", "", "Ok") .str(); return player.variants.sendOnDialogRequest(dialog); }  const available = commands .toArray() .filter((command: ChatCommand) => canUseCommand(player, command)) .map((command) => `/${command.name}`)
      .sort();
    player.variants.sendOnConsoleMessage(`Available commands: ${available.join(", ")}`);
  },
});

registerCommand({
  name: "trade",
  description: "Request a trade with a player in your current world.",
  usage: "/trade <player>",
  cooldown: 3,
  async execute(player, args) {
    const targetName = args[0]?.replace(/^@/, "").trim().toLowerCase();
    if (!targetName) return player.variants.sendOnConsoleMessage("`4Usage: /trade <player>``");
    const target = serverManager.players.find((candidate) => candidate.tankIDName.toLowerCase() === targetName);
    if (!target) return player.variants.sendOnConsoleMessage("`4That player isn't online.``");
    await requestTrade(player, target);
  },
});

registerCommand({
  name: "ping",
  aliases: ["pong"],
  description: "Ping pong",
  cooldown: 2,
  execute(player) {
    player.variants.sendOnConsoleMessage("Pong :>");
  },
});

registerCommand({
  name: "sb",
  description: "Broadcast a message to everyone",
  usage: "/sb <message>",
  cooldown: 5,
  async execute(player, args) {
    if (player.isCurrentlyMuted) return player.variants.sendOnConsoleMessage("`4You cannot broadcast while muted.``");
    const message = args.join(" ").replace(/`./g, "").trim();
    if (!message) return player.variants.sendOnConsoleMessage("`4A message is required.``");
    if (player.gems < 150) return player.variants.sendOnConsoleMessage("`4A super broadcast costs 150 gems.``");
    const recipients: Player[] = [];
    for (const other of serverManager.players.values()) {
      if (other === player || !(await isIgnored(other.playerId, player.playerId))) recipients.push(other);
    }
    if (player.isCurrentlyMuted || player.gems < 150 || serverManager.players.get(player.id) !== player) return;
    player.setGems(player.gems - 150);
    const location = player.currentWorld || "the menu";
    const worldLabel = player.world?.signalJammed ? "`4JAMMED!``" : location;
    const textColor = player.isDeveloper ? "`5" : player.isModerator ? "`^" : "`$";
    const text = "CP:_PL:0_OID:_CT:[SB]_ `5** from (`0" + player.formattedName + "`````5) in [```$" + worldLabel + "```5] ** : ``" + textColor + message + "``";
    for (const other of recipients) {
      if (serverManager.players.get(other.id) !== other) continue;
      other.variants.sendVariant(Variant.from("OnConsoleMessage", text));
      other.sendSfx("audio/beep.wav");
    }
  },
});

registerCommand({
  name: "sdb",
  description: "Send a global message to everyone via a dialog box",
  usage: "/sdb <message>",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 5,
  execute(player, args) {
    if (args.length === 0) return player.variants.sendOnConsoleMessage("Message are required.");

    const dialog = new DialogBuilder()
      .defaultColor()
      .addLabelWithIcon("Super Duper Broadcast", 2480, "big")
      .addSpacer("small")
      .addSmallText("`oMessage from: `$" + player.displayName)
      .addSmallText("`oWorld: `o" + (player.currentWorld || "the menu"))
      .addSpacer("small")
      .addSmallText("`5" + args.join(" "))
      .addQuickExit()
      .endDialog("ok", "Close", "")
      .str();

    for (const other of serverManager.players.values()) {
      other.variants.sendOnDialogRequest(dialog);
      other.sendSfx("audio/beep.wav");
    }
    player.variants.sendOnConsoleMessage("`2Super Duper Broadcast sent to all players.");
  },
});

registerCommand({
  name: "warp",
  description: "Warp to another world or door.",
  usage: "/warp <world name:door id>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  async execute(player, args) {
    const destination = args[0];
    if (!destination) return player.variants.sendOnConsoleMessage("`4Usage: /warp <world name:door id>");

    const [rawWorld, doorId] = destination.split(":");
    const worldName = (rawWorld || player.currentWorld).toUpperCase();
    if (!worldName) return player.variants.sendOnConsoleMessage("`4That world name is empty.");
    if (/\W|_/.test(worldName) || worldName === "EXIT") return player.variants.sendOnConsoleMessage("`4That world name contains invalid characters.");

    const world = await worldManager.get(worldName);
    const door = (doorId && world.data.blocks.find((block) => block.door?.id?.toUpperCase() === doorId.toUpperCase())) || world.mainDoor;
    if (doorId && !door) return player.variants.sendOnConsoleMessage("`4Door not found in that world.");

    player.variants.sendOnConsoleMessage("Warping to `2" + (doorId ? `${worldName}:${doorId}` : worldName) + "``...");
    if (player.world === world) {
      player.variants.sendOnZoomCamera(10000, 1000);
      player.setPosition((door?.x ?? 0) * 32, (door?.y ?? 0) * 32);
      world.playPositioned("audio/door_open.wav", player.netID);
      return;
    }
    await player.enterWorld(worldName, door?.x, door?.y);
  },
});

registerCommand({
  name: "sethome",
  aliases: ["addhome"],
  description: "Set the world you are in as your home world.",
  usage: "/sethome",
  cooldown: 2,
  execute(player) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.");

    if (world.getOwnerPlayerId() !== player.playerId) {
      return player.variants.sendOnConsoleMessage("`4You can only set your home world in a World Locked world that you own.");
    }
    if (player.homeWorld === world.name) {
      return player.variants.sendOnConsoleMessage("`2" + world.name + "`` is already your home world!");
    }

    player.setHomeWorld(world.name);
    const message = "`2" + world.name + "`` has been set as your home world!";
    player.sendTextBubble(message, false);
    player.variants.sendOnConsoleMessage(message);
  },
});

registerCommand({
  name: "removehome",
  aliases: ["delhome", "unhome", "unsethome"],
  description: "Remove the home world from your account.",
  usage: "/removehome",
  cooldown: 2,
  execute(player) {
    if (!player.homeWorld) return player.variants.sendOnConsoleMessage("`4You don't have a home world set.");

    const removed = player.homeWorld;
    player.setHomeWorld(null);
    const message = "`2" + removed + "`` has been removed as your home world!";
    player.sendTextBubble(message, false);
    player.variants.sendOnConsoleMessage(message);
  },
});

registerCommand({
  name: "home",
  aliases: ["gethome"],
  description: "Warp to your home world.",
  usage: "/home",
  cooldown: 15,
  async execute(player) {
    const name = player.homeWorld;
    if (!name) {
      player.variants.sendOnDialogRequest(homeWorldDialog(player));
      return;
    }

    player.variants.sendOnConsoleMessage("Magically warping to home world `5" + name + "``...");
    if (player.world?.name === name) {
      const door = player.world.mainDoor;
      player.setPosition((door?.x ?? 0) * 32, (door?.y ?? 0) * 32);
      player.world.playPositioned("audio/door_open.wav", player.netID);
      return;
    }
    await player.enterWorld(name);
  },
});

registerCommand({
  name: "homeworld",
  description: "Open your home-world settings.",
  cooldown: 1,
  execute(player) {
    player.variants.sendOnDialogRequest(homeWorldDialog(player));
  },
});

registerCommand({
  name: "daily",
  aliases: ["dailyquest", "dailyquests"],
  description: "Open Crazy Jim's daily quest.",
  cooldown: 1,
  execute(player) {
    player.variants.sendOnDialogRequest(questDailyDialog(player));
  },
});

registerCommand({
  name: "roles",
  aliases: ["rolequest", "rolequests", "quests"],
  description: "Open your role quests and level rewards.",
  cooldown: 1,
  execute(player) {
    sendGoalsDialog(player);
  },
});

function sendFindResults(player: Player, query: string, seedsOnly: boolean): void {
  const dialog = new DialogBuilder().defaultColor().addQuickExit().addLabelWithIcon("Find the item", 6016, "big").addSpacer("small");
  const result = searchItemNames(items.meta.items.values(), query, seedsOnly);
  if (!result.query) return;
  if (result.corrected) dialog.addSmallText(`No exact matches; showing results for: ${result.query}`);
  for (const item of result.matches) {
    const id = item.id!;
    dialog.addButtonWithIcon(id, id, item.name ?? String(id), "staticBlueFrame", id);
  }

  if (result.matches.length === 0) dialog.addSmallText("`4No items found.``");
  dialog.endDialog("find_item_end", "Cancel", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

registerCommand({
  name: "find",
  description: "Find some items",
  usage: "/find [item name]",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 2,
  execute(player, args) {
    if (args.length > 0) return sendFindResults(player, args.join(" "), false);

    const dialog = new DialogBuilder()
      .defaultColor()
      .addLabelWithIcon("Find the item", 6016, "big")
      .addCheckbox("seed_only", "Only seed", "not_selected")
      .addInputBox("find_item_name", "", "", 30)
      .addQuickExit()
      .endDialog("find_item", "Cancel", "Find")
      .str();
    player.variants.sendOnDialogRequest(dialog);
  },
});

registerDialog("find_item", (player, action) => {
  if (!player.isDeveloper) return;
  const query = action.get("find_item_name");
  if (!query) return;
  sendFindResults(player, query, action.get("seed_only") === "1");
});

registerDialog("find_item_end", (player, action) => {
  if (!player.isDeveloper) return;
  const itemId = action.getInt("buttonClicked", 0, 0);
  const item = getItem(itemId);
  if (!item) return;
  player.addItemInven(itemId, 200);
  player.variants.sendOnConsoleMessage("Added `6" + item.name + "`` to your inventory.");
});

registerCommand({
  name: "search",
  description: "Search items with the searchable item list",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 2,
  execute(player) {
    const dialog = new DialogBuilder()
      .defaultColor()
      .addInputBox("n", "Search: ", "", 26)
      .raw("add_searchable_item_list||sourceType:allItems;listType:iconWithCustomLabel;resultLimit:50|n|\n")
      .addQuickExit()
      .endDialog("search_item", "", "")
      .str();
    player.variants.sendOnDialogRequest(dialog);
  },
});

registerDialog("search_item", (player, action) => {
  if (!player.isDeveloper) return;
  const clicked = action.get("buttonClicked");
  const itemId = Number.parseInt(clicked.startsWith("searchableItemListButton_") ? (clicked.split("_")[1] ?? "") : clicked, 10);
  const item = getItem(itemId);
  if (!item) return player.variants.sendOnConsoleMessage("`4Error: Invalid item ID.``");
  player.addItemInven(itemId, 200);
  player.variants.sendOnConsoleMessage("Added `6" + item.name + "`` (200) to your inventory.");
});

const GHOST_STATE = CHARACTER_STATE.WALK_IN_BLOCKS | CHARACTER_STATE.DOUBLE_JUMP | CHARACTER_STATE.HAVE_FLYING_PINEAPPLE;

registerCommand({
  name: "ghost",
  description: "Toggle ghost mode to walk through blocks.",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  execute(player) {
    player.state.isGhost = !player.state.isGhost;

    if (player.state.isGhost) {
      player.state.characterState |= GHOST_STATE;
      player.variants.sendOnConsoleMessage("`2Ghost mode enabled``. You can now walk through blocks!");
      for (const other of player.world?.players ?? [player]) {
        other.variants.sendClothes(player.netID, player.inventory.clothes, 0xffffff80);
      }
    } else {
      player.state.characterState &= ~GHOST_STATE;
      player.variants.sendOnConsoleMessage("`4Ghost mode disabled``. You are back to normal.");
      player.sendClothesToWorld();
    }
    player.sendCharacterState();
  },
});

registerCommand({
  name: "fly",
  description: "Toggle flight mode.",
  usage: "/fly",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 1,
  execute(player) {
    const flyMask = CHARACTER_STATE.HAVE_FLYING_PINEAPPLE | CHARACTER_STATE.DOUBLE_JUMP;
    const enabled = (player.state.characterState & CHARACTER_STATE.HAVE_FLYING_PINEAPPLE) === 0;

    if (enabled) {
      player.state.characterState |= flyMask;
      player.variants.sendOnConsoleMessage("`2Fly mode enabled.``");
      player.sendTextBubble("`2Fly ON``", true);
    } else {
      player.state.characterState &= ~flyMask;
      player.variants.sendOnConsoleMessage("`4Fly mode disabled.``");
      player.sendTextBubble("`4Fly OFF``", true);
    }
    player.sendCharacterState();
  },
});

registerCommand({
  name: "color",
  description: "Change your character skin color using a color code.",
  usage: "/color <hex|decimal>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 1,
  execute(player, args) {
    const raw = args[0]?.trim().replace(/^#/, "");
    if (!raw) return player.variants.sendOnConsoleMessage("`4Usage: /color <hex|decimal>`` (e.g. `/color ff5500` or `/color 0xff5500ff`)");

    let parsedColor: number;
    if (/^0x[0-9a-f]+$/i.test(raw)) {
      parsedColor = Number.parseInt(raw, 16) >>> 0;
    } else if (/^[0-9a-f]{6}$/i.test(raw)) {
      parsedColor = ((Number.parseInt(raw, 16) << 8) | 0xff) >>> 0;
    } else if (/^[0-9a-f]{8}$/i.test(raw)) {
      parsedColor = Number.parseInt(raw, 16) >>> 0;
    } else if (/^\d+$/.test(raw)) {
      parsedColor = Number.parseInt(raw, 10) >>> 0;
    } else {
      return player.variants.sendOnConsoleMessage("`4Invalid color code. Use hex (e.g. ff0000 or 0xff0000ff) or decimal.``");
    }

    player.skinColor = parsedColor;
    player.sendClothesToWorld();
    player.scheduleInventorySave();
    player.variants.sendOnConsoleMessage("`2Character color updated to `w0x" + parsedColor.toString(16).padStart(8, "0") + "`2.``");
  },
});

registerCommand({
  name: "bless",
  description: "Place gems across every tile in the world, including inside blocks.",
  usage: "/bless",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 5,
  execute(player) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.``");

    let placedCount = 0;
    for (let y = 0; y < world.height; y++) {
      for (let x = 0; x < world.width; x++) {
        world.drop(player, x * 32 + 16, y * 32 + 16, ITEM_ID.GEMS, 1, { tree: true });
        placedCount++;
      }
    }

    world.broadcastVariant(
      Variant.from("OnConsoleMessage", "`2" + player.formattedName + "`2 blessed `w" + world.name + "`2 with `o" + placedCount + "`2 gems!``"),
    );
    world.playSfx("audio/change_clothes.wav");
  },
});

registerCommand({
  name: "mute",
  description: "Persistently mute a player for a specified duration.",
  usage: "/mute <player> <duration> <reason>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  async execute(player, args) {
    const [rawTarget, rawDuration, ...reasonParts] = args;
    const durationMs = parseDurationMs(rawDuration);
    if (!rawTarget || !durationMs || durationMs > 30 * 86_400_000) {
      return sendTargetUsage(player, "/mute <player> <duration: 30s|10m|2h|1d, max 30d> [reason]");
    }

    const target = await resolveTarget(rawTarget);
    if (!target?.playerId) return player.variants.sendOnConsoleMessage("`4Player `o" + rawTarget + "`4 not found.``");
    if (target.playerId === player.playerId) return player.variants.sendOnConsoleMessage("`4You cannot mute yourself.``");

    const targetRole = target.online?.role ?? target.role ?? PLAYER_ROLE.BASIC;
    if (playerRoleRank(targetRole) >= playerRoleRank(player.role)) {
      return player.variants.sendOnConsoleMessage("`4You cannot mute a staff member of equal or higher rank.``");
    }

    const reason = reasonParts.join(" ").replace(/[|`\r\n\x00-\x1f]/g, " ").trim().slice(0, 240) || "No reason specified";
    const expiresAt = Date.now() + durationMs;
    await recordModerationAction(target.playerId, player.playerId, "mute", reason, expiresAt);
    const online = serverManager.players.find((candidate) => candidate.playerId === target.playerId);
    online?.mute(expiresAt, reason);
    online?.variants.sendOnConsoleMessage("`4You have been muted for `w" + formatDuration(durationMs) + "`4. Reason: `w" + reason + "`4.``");
    player.variants.sendOnConsoleMessage("`2Muted `w" + target.name + "`2 for `w" + formatDuration(durationMs) + "`2 (`o" + reason + "`2).``");
  },
});

registerCommand({
  name: "warn",
  description: "Record and deliver an official player warning.",
  usage: "/warn <player> <reason>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  async execute(player, args) {
    const [rawTarget, ...reasonParts] = args;
    const reason = reasonParts.join(" ").replace(/[|`\r\n\x00-\x1f]/g, " ").trim().slice(0, 200);
    if (!rawTarget || !reason) return sendTargetUsage(player, "/warn <player> <reason>");
    const target = await resolveTarget(rawTarget);
    if (!target?.playerId || target.playerId === player.playerId) return player.variants.sendOnConsoleMessage("`4Choose another player.``");
    if (playerRoleRank(target.online?.role ?? target.role ?? PLAYER_ROLE.BASIC) >= playerRoleRank(player.role)) return player.variants.sendOnConsoleMessage("`4You cannot warn staff of equal or higher rank.``");
    await recordModerationAction(target.playerId, player.playerId, "warning", reason, null);
    if (target.online) {
      const dialog = new DialogBuilder().defaultColor().addLabelWithIcon("Official Warning", ITEM_ID.WRENCH, "big")
        .addTextBox(reason).addQuickExit().endDialog("warning_end", "", "OK").str();
      target.online.variants.sendOnDialogRequest(dialog);
    }
    player.variants.sendOnConsoleMessage("`2Warning recorded for `w" + target.name + "``.");
  },
});

registerCommand({
  name: "unmute",
  description: "Unmute a player.",
  usage: "/unmute <player>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  async execute(player, args) {
    const rawTarget = args[0];
    if (!rawTarget) return sendTargetUsage(player, "/unmute <player>");

    const target = await resolveTarget(rawTarget);
    if (!target?.playerId) return player.variants.sendOnConsoleMessage("`4Player `o" + rawTarget + "`4 not found.``");
    if (target.playerId === player.playerId || playerRoleRank(target.online?.role ?? target.role ?? PLAYER_ROLE.BASIC) >= playerRoleRank(player.role)) {
      return player.variants.sendOnConsoleMessage("`4You cannot unmute this staff member.``");
    }

    const revoked = await revokeModerationActions(target.playerId, player.playerId, "mute");
    const online = serverManager.players.find((candidate) => candidate.playerId === target.playerId);
    online?.unmute();
    if (online) online.variants.sendOnConsoleMessage("`2You have been unmuted.``");
    player.variants.sendOnConsoleMessage(revoked ? "`2Unmuted `w" + target.name + "`2.``" : "`4That player has no active mute.``");
  },
});

registerCommand({
  name: "serverban",
  description: "Ban a player from the server.",
  usage: "/serverban <player> <duration|perm> [reason]",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 3,
  async execute(player, args) {
    const [rawTarget, rawDuration, ...reasonParts] = args;
    const permanent = rawDuration?.toLowerCase() === "perm" || rawDuration?.toLowerCase() === "permanent";
    const durationMs = permanent ? null : parseDurationMs(rawDuration);
    if (!rawTarget || (!permanent && !durationMs)) return sendTargetUsage(player, "/serverban <player> <duration: 30s|10m|2h|1d, max 30d|perm> [reason]");
    const target = await resolveTarget(rawTarget);
    if (!target?.playerId || target.playerId === player.playerId) return player.variants.sendOnConsoleMessage("`4Choose another player.``");
    const targetRole = target.online?.role ?? target.role ?? PLAYER_ROLE.BASIC;
    if (playerRoleRank(targetRole) >= playerRoleRank(player.role)) return player.variants.sendOnConsoleMessage("`4You cannot ban staff of equal or higher rank.``");
    const reason = reasonParts.join(" ").replace(/[|`\r\n\x00-\x1f]/g, " ").trim().slice(0, 240) || "No reason specified";
    const expiresAt = durationMs === null ? null : Date.now() + durationMs;
    await recordModerationAction(target.playerId, player.playerId, "server_ban", reason, expiresAt);
    const online = serverManager.players.find((candidate) => candidate.playerId === target.playerId);
    if (online) {
      online.variants.sendOnConsoleMessage(`\`4Your account was banned ${permanent ? "permanently" : `for ${formatDuration(durationMs!)}`}. Reason: \`w${reason}\`4.\`\``);
      online.disconnectLater();
    }
    const durationLabel = permanent ? "permanently" : `for ${formatDuration(durationMs!)}`;
    player.variants.sendOnConsoleMessage(`\`2Banned ${target.name} ${durationLabel}.\`\``);
  },
});

registerCommand({
  name: "serverunban",
  description: "Revoke active server bans for a player.",
  usage: "/serverunban <player>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  async execute(player, args) {
    const rawTarget = args[0];
    if (!rawTarget) return sendTargetUsage(player, "/serverunban <player>");
    const target = await resolveTarget(rawTarget);
    if (!target?.playerId || target.playerId === player.playerId) return player.variants.sendOnConsoleMessage("`4Choose another player.``");
    const targetRole = target.online?.role ?? target.role ?? PLAYER_ROLE.BASIC;
    if (playerRoleRank(targetRole) >= playerRoleRank(player.role)) return player.variants.sendOnConsoleMessage("`4You cannot unban staff of equal or higher rank.``");
    const revoked = await revokeModerationActions(target.playerId, player.playerId, "server_ban");
    player.variants.sendOnConsoleMessage(revoked ? `\`2Server ban revoked for ${target.name}.\`\`` : `\`4${target.name} has no active server ban.\`\``);
  },
});

registerCommand({
  name: "modhistory",
  description: "View recent moderation actions for a player.",
  usage: "/modhistory <player>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  async execute(player, args) {
    const rawTarget = args[0];
    if (!rawTarget) return sendTargetUsage(player, "/modhistory <player>");
    const target = await resolveTarget(rawTarget);
    if (!target?.playerId) return player.variants.sendOnConsoleMessage("`4Player not found.``");
    const history = await getModerationHistory(target.playerId);
    const dialog = new DialogBuilder().defaultColor().addLabel(`Moderation History: ${target.name}`, "big").addSpacer("small");
    if (!history.length) dialog.addTextBox("No recorded moderation actions.");
    for (const entry of history) {
      const status = entry.action === "warning" ? "recorded" : entry.revoked_at ? "revoked" : entry.expires_at && entry.expires_at <= Date.now() ? "expired" : "active";
      const when = new Date(entry.created_at).toISOString().replace("T", " ").slice(0, 19);
      dialog.addTextBox(`${entry.action} — ${status} — ${when} — ${entry.reason}`);
    }
    player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("modhistory_end", "Close", "").str());
  },
});

registerDialog("modhistory_end", () => {});

registerCommand({
  name: "ban",
  description: "Ban a player from the current world.",
  usage: "/ban <player> <reason>",
  cooldown: 2,
  async execute(player, args) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.``");

    const [rawTarget, ...reasonParts] = args;
    if (!rawTarget) return sendTargetUsage(player, "/ban <player> [reason]");

    const target = await resolveTarget(rawTarget);
    if (!target?.playerId) return player.variants.sendOnConsoleMessage("`4Player `o" + rawTarget + "`4 not found.``");

    const check = canModerateWorld(player, world, target);
    if (!check.ok) return player.variants.sendOnConsoleMessage(check.reason);

    const reason = reasonParts.join(" ").trim() || "No reason specified";
    world.banPlayer(target.playerId, target.name ?? String(target.playerId), reason, player.playerId);

    if (target.online && target.online.world === world) {
      target.online.variants.sendOnConsoleMessage("`4You have been banned from world `w" + world.name + "`4. Reason: `w" + reason + "`4.``");
      target.online.leaveWorld();
    }

    world.broadcastVariant(
      Variant.from("OnConsoleMessage", "`4" + target.name + "`4 has been banned from `w" + world.name + "`4 by " + player.formattedName + "`4 (`o" + reason + "`4).``"),
    );
  },
});

registerCommand({
  name: "unban",
  description: "Remove a player's ban from the current world.",
  usage: "/unban <player>",
  cooldown: 2,
  async execute(player, args) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.``");

    const rawTarget = args[0];
    if (!rawTarget) return sendTargetUsage(player, "/unban <player>");

    const target = await resolveTarget(rawTarget);
    if (!target?.playerId) return player.variants.sendOnConsoleMessage("`4Player `o" + rawTarget + "`4 not found.``");

    const check = canModerateWorld(player, world, target);
    if (!check.ok) return player.variants.sendOnConsoleMessage(check.reason);

    const removed = world.unbanPlayer(target.playerId);
    if (!removed) {
      return player.variants.sendOnConsoleMessage("`4" + target.name + "`4 is not banned from `w" + world.name + "`4.``");
    }

    player.variants.sendOnConsoleMessage("`2Removed world ban for `w" + target.name + "`2 in `w" + world.name + "`2.``");
  },
});

registerCommand({
  name: "kick",
  description: "Kick a player from the current world.",
  usage: "/kick <player> <reason>",
  cooldown: 2,
  async execute(player, args) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.``");

    const [rawTarget, ...reasonParts] = args;
    if (!rawTarget) return sendTargetUsage(player, "/kick <player> [reason]");

    const target = await resolveTarget(rawTarget);
    if (!target?.playerId) return player.variants.sendOnConsoleMessage("`4Player `o" + rawTarget + "`4 not found.``");

    const check = canModerateWorld(player, world, target);
    if (!check.ok) return player.variants.sendOnConsoleMessage(check.reason);

    if (!target.online || target.online.world !== world) {
      return player.variants.sendOnConsoleMessage("`4" + target.name + "`4 is not in this world.``");
    }

    const reason = reasonParts.join(" ").trim() || "No reason specified";
    target.online.variants.sendOnConsoleMessage("`4You have been kicked from `w" + world.name + "`4 by " + player.formattedName + "`4. Reason: `w" + reason + "`4.``");
    target.online.leaveWorld();

    world.broadcastVariant(
      Variant.from("OnConsoleMessage", "`4" + target.name + "`4 was kicked from `w" + world.name + "`4 by " + player.formattedName + "`4 (`o" + reason + "`4).``"),
    );
  },
});

registerCommand({
  name: "pull",
  description: "Pull a player to you in the current world.",
  usage: "/pull <player>",
  cooldown: 2,
  async execute(player, args) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.``");
    if (!args[0]) return sendTargetUsage(player, "/pull <player>");
    const target = await resolveTarget(args[0]);
    if (!target?.online || target.online.world !== world) return player.variants.sendOnConsoleMessage("`4That player is not in this world.``");
    const check = canModerateWorld(player, world, target);
    if (!check.ok) return player.variants.sendOnConsoleMessage(check.reason);
    target.online.setPosition(player.state.x, player.state.y);
    target.online.variants.sendOnConsoleMessage("`w" + player.displayName + "`` pulled you.");
    player.variants.sendOnConsoleMessage("`2Pulled `w" + target.online.displayName + "``.");
  },
});

registerCommand({
  name: "unbanall",
  description: "Clear the current world's temporary bans.",
  usage: "/unbanall",
  cooldown: 2,
  execute(player) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.``");
    const check = canModerateWorld(player, world);
    if (!check.ok) return player.variants.sendOnConsoleMessage(check.reason);
    const count = world.unbanAllPlayers();
    player.variants.sendOnConsoleMessage("`2Cleared `w" + count + "`2 world ban(s).``");
  },
});

registerCommand({
  name: "who",
  description: "List players and their roles in the current world.",
  usage: "/who",
  cooldown: 2,
  execute(player) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.``");

    const entries = world.players.map((p) => {
      const tags: string[] = [ROLE_NAMES[p.role] ?? "User"];
      if (world.getOwnerPlayerId() === p.playerId) tags.push("World Owner");
      else if (world.isWorldAdmin(p.playerId)) tags.push("World Admin");
      return `${p.formattedName} \`0[\`w${tags.join(", ")}\`0]\`\``;
    });

    player.variants.sendOnConsoleMessage("Players in `w" + world.name + "`` (`w" + entries.length + "``): " + entries.join(", "));
  },
});

registerCommand({
  name: "clearinv",
  description: "Clear a player's inventory (keeps Fist and Wrench).",
  usage: "/clearinv [player]",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 2,
  async execute(player, args) {
    const target = args[0] ? await resolveTarget(args[0]) : { online: player, playerId: player.playerId, name: player.tankIDName };
    if (!target?.online) {
      return player.variants.sendOnConsoleMessage("`4Target player must be online to clear inventory.``");
    }

    const invPlayer = target.online;
    for (const [itemId, amount] of [...invPlayer.inventory.items]) {
      if (itemId !== ITEM_ID.FIST && itemId !== ITEM_ID.WRENCH && amount > 0) {
        invPlayer.removeItemInven(itemId, amount, true);
      }
    }
    invPlayer.sendInventory();
    invPlayer.scheduleInventorySave();

    if (invPlayer === player) {
      player.variants.sendOnConsoleMessage("`2Your inventory has been cleared.``");
    } else {
      invPlayer.variants.sendOnConsoleMessage("`4Your inventory was cleared by " + player.formattedName + "`4.``");
      player.variants.sendOnConsoleMessage("`2Cleared `w" + invPlayer.displayName + "`2's inventory.``");
    }
  },
});

registerCommand({
  name: "respawn",
  description: "Respawn a player in the current world.",
  usage: "/respawn <player>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  async execute(player, args) {
    const rawTarget = args[0];
    if (!rawTarget) return sendTargetUsage(player, "/respawn <player>");

    const target = await resolveTarget(rawTarget);
    if (!target?.online || !target.online.world) {
      return player.variants.sendOnConsoleMessage("`4Online player `o" + rawTarget + "`4 in a world not found.``");
    }

    target.online.respawn();
    player.variants.sendOnConsoleMessage("`2Respawned `w" + target.online.displayName + "`2.``");
  },
});

registerCommand({
  name: "weather",
  description: "Change the weather id of the current world.",
  usage: "/weather <id>",
  role: PLAYER_ROLE.MODERATOR,
  cooldown: 2,
  execute(player, args) {
    const world = player.world;
    if (!world) return player.variants.sendOnConsoleMessage("`4You are not in a world.``");

    const weatherId = Number.parseInt(args[0] ?? "", 10);
    if (Number.isNaN(weatherId) || weatherId < 0) {
      return player.variants.sendOnConsoleMessage("`4Usage: /weather <id>``");
    }

    world.data.weather.id = weatherId;
    world.broadcastVariant(Variant.from("OnSetCurrentWeather", weatherId));
    world.markDirty();
    player.variants.sendOnConsoleMessage("`2World `w" + world.name + "`2 weather set to `w" + weatherId + "`2.``");
  },
});

registerCommand({
  name: "pid",
  aliases: ["punchid"],
  description: "Change your punch effect id",
  usage: "/pid <id>",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 1,
  execute(player, args) {
    const punchId = Number.parseInt(args[0] ?? "", 10);
    if (Number.isNaN(punchId) || punchId < 0 || punchId > 255) return player.variants.sendOnConsoleMessage("`4Usage: /pid <id> (0-255)");
    player.customPunchId = punchId;
    player.variants.sendOnConsoleMessage("`2Your punch id has been changed to: " + punchId);
    player.sendCharacterState();
  },
});

registerCommand({
  name: "addgems",
  description: "Add gems to a player.",
  usage: "/addgems <target> <amount>",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 1,
  async execute(player, args) {
    const [rawTarget, rawAmount] = args;
    const amount = Number.parseInt(rawAmount ?? "", 10);
    if (!rawTarget || Number.isNaN(amount) || amount <= 0) return sendTargetUsage(player, "/addgems <target> <amount>");

    const target = await resolveTarget(rawTarget);
    if (!target?.playerId) return player.variants.sendOnConsoleMessage("`4Player `o" + rawTarget + "`4 not found.``");

    if (target.online) {
      target.online.addGems(amount);
      target.online.variants.sendOnConsoleMessage("`2You have received `o" + amount + "`2 gems from an administrator!``");
    } else {
      await PlayerDB.addGems(target.playerId, amount);
    }
    player.variants.sendOnConsoleMessage("`2Successfully added `o" + amount + "`2 gems to `o" + target.name + "`2" + (target.online ? "" : " (offline)") + ".``");
  },
});

registerCommand({
  name: "giverole",
  description: "Change a player's role.",
  usage: "/giverole <target> <0 user|1 developer|2 moderator|3 supporter|4 owner>",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 1,
  async execute(player, args) {
    const [rawTarget, rawRole] = args;
    const role = Number.parseInt(rawRole ?? "", 10) as PLAYER_ROLE;
    if (!rawTarget || !(role in ROLE_NAMES)) return sendTargetUsage(player, "/giverole <target> <0|1|2|3|4>");

    const target = await resolveTarget(rawTarget);
    if (!target?.playerId) return player.variants.sendOnConsoleMessage("`4Player `o" + rawTarget + "`4 not found.``");

    await PlayerDB.updateById(target.playerId, { role_id: role });
    if (target.online) {
      target.online.role = role;
      target.online.variants.sendOnConsoleMessage("`2Your role has been changed to `o" + ROLE_NAMES[role] + "`2 by an administrator!``");
      target.online.sendCountryState();
      if (target.online.world) target.online.world.broadcastVariant(Variant.from({ netID: target.online.netID }, "OnNameChanged", target.online.formattedName));
    }
    player.variants.sendOnConsoleMessage("`2Successfully changed role of `o" + target.name + "`2 to `o" + ROLE_NAMES[role] + "`2.``");
  },
});

registerCommand({
  name: "clearworld",
  description: "Clear everything in your world",
  cooldown: 10,
  execute(player) {
    const world = player.world;
    if (!world) return;
    const ownerId = world.getOwnerPlayerId();
    if (ownerId === undefined || (ownerId !== player.playerId && !player.isDeveloper)) {
      return player.variants.sendOnConsoleMessage("`4You need to own this world to clear it.``");
    }

    const dialog = new DialogBuilder()
      .defaultColor()
      .addLabelWithIcon("Warning", 1432, "big")
      .addTextBox("This will clear everything on your world, including your building. Are you sure?")
      .endDialog("confirm_clearworld", "Nevermind", "Yes")
      .str();
    player.variants.sendOnDialogRequest(dialog);
  },
});

registerDialog("confirm_clearworld", (player) => {
  const world = player.world;
  if (!world) return;
  const ownerId = world.getOwnerPlayerId();
  if (ownerId === undefined || (ownerId !== player.playerId && !player.isDeveloper)) return;

  for (const block of world.data.blocks) {
    const item = getItem(block.fg || block.bg);
    const isAreaLock = LOCKS.some((lock) => lock.id === item?.id);
    if (block.fg === ITEM_ID.MAIN_DOOR || block.fg === ITEM_ID.BEDROCK || (item?.type === ActionTypes.LOCK && !isAreaLock)) continue;

    const { x, y } = block;
    const record = block as unknown as Record<string, unknown>;
    for (const key of Object.keys(record)) delete record[key];
    Object.assign(block, { x, y, fg: 0, bg: 0, flags: 0 });
  }
  world.clearDrops();
  world.markDirty();

  for (const other of world.players) other.leaveWorld();
});

registerCommand({
  name: "save",
  aliases: ["saveserver"],
  description: "Save every player and world now",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 5,
  async execute(player) {
    for (const other of serverManager.players.values()) await other.saveToDatabase();
    await worldManager.saveAll();
    player.variants.sendOnConsoleMessage("Successfully saved all worlds & players");
  },
});

registerCommand({
  name: "nuke",
  description: "Ban a world and eject everyone inside it.",
  usage: "/nuke <world>",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 2,
  async execute(player, args) {
    const rawName = args[0];

    if (!rawName || args.length !== 1 || !/^[a-z0-9]{1,24}$/i.test(rawName)) {
      return player.variants.sendOnConsoleMessage("`4Usage: /nuke <world>");
    }

    const worldName = rawName.toUpperCase();

    try {
      const result = await worldManager.nuke(worldName);

      if (!result.changed) {
        return player.variants.sendOnConsoleMessage("`4" + worldName + "`` is already nuked.");
      }

      player.variants.sendOnConsoleMessage(
        "`2World `w" + worldName + "`` has been nuked. `w" + result.kicked + "`` player(s) ejected.",
      );
    } catch {
      player.variants.sendOnConsoleMessage("`4Failed to nuke the world. Check the server logs.");
    }
  },
});

registerCommand({
  name: "unnuke",
  description: "Remove a world ban.",
  usage: "/unnuke <world>",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 2,
  async execute(player, args) {
    const rawName = args[0];

    if (!rawName || args.length !== 1 || !/^[a-z0-9]{1,24}$/i.test(rawName)) {
      return player.variants.sendOnConsoleMessage("`4Usage: /unnuke <world>");
    }

    const worldName = rawName.toUpperCase();

    try {
      const removed = await worldManager.unnuke(worldName);

      if (!removed) {
        return player.variants.sendOnConsoleMessage("`4" + worldName + "`` is not nuked.");
      }

      player.variants.sendOnConsoleMessage("`2World `w" + worldName + "`` has been unnuked.");
    } catch {
      player.variants.sendOnConsoleMessage("`4Failed to unnuke the world. Check the server logs.");
    }
  },
});

registerCommand({
  name: "changename",
  description: "Change your display name",
  usage: "/changename <new name>",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 5,
  async execute(player, args) {
    const name = args.join(" ").trim();
    if (!name) return player.variants.sendOnConsoleMessage("`4Usage: /changename <new name>");

    player.displayName = name;
    await PlayerDB.updateById(player.playerId, { display_name: name });
    player.world?.broadcastVariant(Variant.from({ netID: player.netID }, "OnNameChanged", player.formattedName));
    player.variants.sendOnConsoleMessage("Your display name has been changed to " + player.formattedName + ".");
  },
});

registerCommand({
  name: "online",
  description: "Show how many players are online",
  cooldown: 2,
  execute(player) {
    const total = serverManager.getTotalPlayersCount();
    const here = player.world?.players.length ?? 0;
    player.variants.sendOnConsoleMessage("There are `w" + total + "`` players online, `w" + here + "`` in this world.");
  },
});
