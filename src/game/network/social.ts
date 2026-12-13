import { sql } from "kysely";
import { db } from "../../database/db";
import { DialogBuilder } from "../../utils/dialog-builder";
import type { Player } from "../player";
import { serverManager } from "../server/server-manager";
import { registerDialog } from "./dialog-handler";
import { registerCommand } from "../commands/registry";

const friendRequests = new WeakMap<Player, { from: Player; expires: number }>();
const reportTargets = new WeakMap<Player, { target: Player; expires: number }>();
const selectedFriends = new WeakMap<Player, number>();

type FriendRow = { id: number; name: string };

async function findFriend(playerId: number, friendId: number): Promise<FriendRow | undefined> {
  const result = await sql<FriendRow>`SELECT p.id, p.name FROM social_friends f JOIN players p ON p.id = CASE WHEN f.player_id = ${playerId} THEN f.friend_id ELSE f.player_id END WHERE (f.player_id = ${playerId} OR f.friend_id = ${playerId}) AND p.id = ${friendId} AND p.deleted_at IS NULL LIMIT 1`.execute(db);
  return result.rows[0];
}

function safeLabel(value: string): string {
  return value.replace(/[`|\r\n\x00-\x1f]/g, "").slice(0, 40);
}

/** Opens the saved friends list from the native friends button or /friends. */
export async function openFriends(player: Player): Promise<void> {
  if (!Number.isSafeInteger(player.playerId) || player.playerId <= 0) return;
  selectedFriends.delete(player);
  const result = await sql<FriendRow>`SELECT p.id, p.name FROM social_friends f JOIN players p ON p.id = CASE WHEN f.player_id = ${player.playerId} THEN f.friend_id ELSE f.player_id END WHERE (f.player_id = ${player.playerId} OR f.friend_id = ${player.playerId}) AND p.deleted_at IS NULL ORDER BY p.name LIMIT 200`.execute(db);
  const dialog = new DialogBuilder().defaultColor().addLabel("Friends", "big").addSpacer("small");
  if (!result.rows.length) dialog.addTextBox("You have no friends added yet.");
  for (const friend of result.rows) {
    const online = serverManager.players.find((other) => other.playerId === friend.id);
    dialog.addButton(`friend_${friend.id}`, `${safeLabel(friend.name)} - ${online ? "Online" : "Offline"}`);
  }
  player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("social_friends", "Close", "").str());
}

registerCommand({
  name: "friends",
  description: "Show your saved friends.",
  execute: openFriends,
});

registerDialog("social_friends", async (player, action) => {
  const match = /^friend_([1-9][0-9]*)$/.exec(action.get("buttonClicked"));
  if (!match || !Number.isSafeInteger(player.playerId) || player.playerId <= 0) return;
  const friendId = Number(match[1]);
  if (!Number.isSafeInteger(friendId)) return;
  const friend = await findFriend(player.playerId, friendId);
  if (!friend) return;
  selectedFriends.set(player, friendId);
  const online = serverManager.players.find((other) => other.playerId === friendId);
  const location = !online ? "Offline" : online.world ? `In ${safeLabel(online.world.name)}` : "Online - world menu";
  const dialog = new DialogBuilder().defaultColor().addLabel(safeLabel(friend.name), "big")
    .addTextBox(location).addSpacer("small").addButton("remove", "Remove friend")
    .addButton("back", "Back to friends").endDialog("social_friend_details", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
});

registerDialog("social_friend_details", async (player, action) => {
  const friendId = selectedFriends.get(player);
  const button = action.get("buttonClicked");
  selectedFriends.delete(player);
  if (button === "back") return openFriends(player);
  if (button !== "remove" || !friendId || !Number.isSafeInteger(player.playerId) || player.playerId <= 0) return;
  const low = Math.min(player.playerId, friendId), high = Math.max(player.playerId, friendId);
  await sql`DELETE FROM social_friends WHERE player_id = ${low} AND friend_id = ${high}`.execute(db);
  player.variants.sendOnConsoleMessage("`2Friend removed.``");
  await openFriends(player);
});

function validPair(a: Player, b: Player): boolean {
  return a !== b && a.playerId > 0 && b.playerId > 0 && a.playerId !== b.playerId && !!a.world && a.world === b.world && serverManager.players.get(a.id) === a && serverManager.players.get(b.id) === b;
}

/** Checks a recipient's persistent ignore list. */
export async function isIgnored(recipientId: number, senderId: number): Promise<boolean> {
  const result = await sql<{ ignored_id: number }>`SELECT ignored_id FROM social_ignores WHERE player_id = ${recipientId} AND ignored_id = ${senderId} LIMIT 1`.execute(db);
  return result.rows.length > 0;
}

/** Sends an online player a friend request, requiring their explicit consent. */
export async function requestFriend(player: Player, target: Player): Promise<void> {
  if (!validPair(player, target)) return;
  if (await isIgnored(target.playerId, player.playerId)) return player.variants.sendOnConsoleMessage("`4Unable to send that request.``");
  const low = Math.min(player.playerId, target.playerId), high = Math.max(player.playerId, target.playerId);
  const existing = await sql`SELECT player_id FROM social_friends WHERE player_id = ${low} AND friend_id = ${high}`.execute(db);
  if (existing.rows.length) return player.variants.sendOnConsoleMessage("`2You are already friends.``");
  if (!validPair(player, target)) return;
  friendRequests.set(target, { from: player, expires: Date.now() + 60_000 });
  target.variants.sendOnDialogRequest(new DialogBuilder().defaultColor().addLabel("Friend request", "big").addTextBox(`${player.tankIDName} wants to be your friend.`).addButton("accept", "Accept").addButton("decline", "Decline").endDialog("social_friend_request", "Close", "").str());
  player.variants.sendOnConsoleMessage("`2Friend request sent.``");
}

registerDialog("social_friend_request", async (player, action) => {
  const request = friendRequests.get(player);
  const button = action.get("buttonClicked");
  if (!request || !["accept", "decline"].includes(button)) return;
  friendRequests.delete(player);
  if (button !== "accept") return;
  const sender = request.from;
  if (request.expires < Date.now() || !validPair(player, sender) || await isIgnored(player.playerId, sender.playerId) || await isIgnored(sender.playerId, player.playerId)) return;
  if (!validPair(player, sender)) return;
  const low = Math.min(player.playerId, sender.playerId), high = Math.max(player.playerId, sender.playerId);
  await sql`INSERT OR IGNORE INTO social_friends (player_id, friend_id) VALUES (${low}, ${high})`.execute(db);
  player.variants.sendOnConsoleMessage(`\`2You and ${sender.tankIDName} are now friends.\`\``);
  sender.variants.sendOnConsoleMessage(`\`2You and ${player.tankIDName} are now friends.\`\``);
});

/** Toggles a player's persistent ignore entry. */
export async function toggleIgnore(player: Player, target: Player): Promise<void> {
  if (!validPair(player, target)) return;
  const ignored = await isIgnored(player.playerId, target.playerId);
  if (!validPair(player, target)) return;
  if (ignored) {
    await sql`DELETE FROM social_ignores WHERE player_id = ${player.playerId} AND ignored_id = ${target.playerId}`.execute(db);
  } else {
    await sql`INSERT OR IGNORE INTO social_ignores (player_id, ignored_id) VALUES (${player.playerId}, ${target.playerId})`.execute(db);
  }
  player.variants.sendOnConsoleMessage(ignored ? `\`2Stopped ignoring ${target.tankIDName}.\`\`` : `\`2Ignoring ${target.tankIDName}. Use the same button to undo.\`\``);
}

/** Opens a report form tied to a server-side target, not a client-provided id. */
export function openReport(player: Player, target: Player): void {
  if (!validPair(player, target)) return;
  reportTargets.set(player, { target, expires: Date.now() + 60_000 });
  player.variants.sendOnDialogRequest(new DialogBuilder().defaultColor().addLabel("Report player", "big").addTextBox(`Reporting ${target.tankIDName}`).addInputBox("reason", "Reason:", "", 120).addButton("submit", "Submit report").endDialog("social_report", "Cancel", "").str());
}

registerDialog("social_report", async (player, action) => {
  const pending = reportTargets.get(player);
  if (!pending || action.get("buttonClicked") !== "submit") return;
  reportTargets.delete(player);
  if (pending.expires < Date.now() || !validPair(player, pending.target)) return;
  const reason = action.get("reason").replace(/[`|\r\n\x00-\x1f]/g, "").trim();
  if (!reason || reason.length > 120) return player.variants.sendOnConsoleMessage("`4Enter a reason of up to 120 characters.``");
  await sql`INSERT INTO social_reports (reporter_id, target_id, world, reason) VALUES (${player.playerId}, ${pending.target.playerId}, ${player.world!.name}, ${reason})`.execute(db);
  player.variants.sendOnConsoleMessage("`2Your report was recorded for staff review.``");
});
