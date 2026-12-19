import { sql } from "kysely";
import { db } from "../../database/db";
import { PlayerDB } from "../../database/services/player-db";
import { getItem } from "../item/item-utils";
import { DialogBuilder } from "../../utils/dialog-builder";
import { logger } from "../../utils/logger";
import type { Player } from "../player";
import { serverManager } from "../server/server-manager";
import { registerCommand } from "../commands/registry";
import { registerDialog } from "./dialog-handler";
import { BlockFlags2 } from "../world/constants";

type GuildMember = {
  id: number;
  name: string;
  leader_id: number;
  points: number;
  foreground_id: number;
  background_id: number;
  rank: number;
  contribution: number;
};

type GuildRosterEntry = { player_id: number; name: string; rank: number; contribution: number };
type GuildInvite = { guild_id: number; guild_name: string; invited_by: number; inviter_name: string; expires_at: number };

const MAX_GUILD_MEMBERS = 10;
const GUILD_CREATE_COST = 100_000;
const GUILD_INVITE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_GUILD_DONATION = 10_000_000;
const GEMS_PER_GUILD_POINT = 100;

function safeText(value: string, maxLength = 48): string {
  return value.replace(/[|`<>\r\n\x00-\x1f]/g, "").trim().slice(0, maxLength);
}

function rankName(rank: number): string {
  switch (rank) {
    case 3: return "Leader";
    case 2: return "Co-Leader";
    case 1: return "Elder";
    default: return "Member";
  }
}

async function guildFor(playerId: number): Promise<GuildMember | undefined> {
  if (!Number.isSafeInteger(playerId) || playerId <= 0) return undefined;
  const result = await sql<GuildMember>`
    SELECT g.id, g.name, g.leader_id, g.points, g.foreground_id, g.background_id,
           gm.rank, gm.contribution
    FROM guild_members gm JOIN guilds g ON g.id = gm.guild_id
    WHERE gm.player_id = ${playerId} LIMIT 1
  `.execute(db);
  return result.rows[0];
}

async function removeGuild(guildId: number, leaderId: number): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const current = await sql<{ id: number }>`SELECT id FROM guilds WHERE id = ${guildId} AND leader_id = ${leaderId} LIMIT 1`.execute(trx);
    if (!current.rows.length) return false;
    await sql`DELETE FROM guild_invites WHERE guild_id = ${guildId}`.execute(trx);
    await sql`DELETE FROM guild_members WHERE guild_id = ${guildId}`.execute(trx);
    const removed = await sql<{ id: number }>`DELETE FROM guilds WHERE id = ${guildId} AND leader_id = ${leaderId} RETURNING id`.execute(trx);
    return removed.rows.length === 1;
  });
}

async function guildRoster(guildId: number): Promise<GuildRosterEntry[]> {
  const result = await sql<GuildRosterEntry>`
    SELECT gm.player_id, p.name, gm.rank, gm.contribution
    FROM guild_members gm JOIN players p ON p.id = gm.player_id
    WHERE gm.guild_id = ${guildId} AND p.deleted_at IS NULL
    ORDER BY gm.rank DESC, gm.joined_at ASC LIMIT ${MAX_GUILD_MEMBERS}
  `.execute(db);
  return result.rows;
}

function sendGuildMessage(guildId: number, message: string): void {
  void sql<{ player_id: number }>`SELECT player_id FROM guild_members WHERE guild_id = ${guildId}`.execute(db)
    .then(({ rows }) => {
      const ids = new Set(rows.map((row) => row.player_id));
      for (const member of serverManager.players.values()) {
        if (ids.has(member.playerId)) member.variants.sendOnConsoleMessage(message);
      }
    })
    .catch((err) => logger.error({ err, guildId }, "failed to send guild message"));
}

export async function openGuildCenter(player: Player): Promise<void> {
  const guild = await guildFor(player.playerId);
  const dialog = new DialogBuilder().defaultColor().addLabelWithIcon("Guild Center", 7340, "big").addSpacer("small");
  if (!guild) {
    dialog.addTextBox("You are not in a guild.")
      .addTextBox("Create one with /guild create <name>, or ask a guild member for an invitation.")
      .addTextBox(`Creating a guild costs ${GUILD_CREATE_COST.toLocaleString()} gems and requires a world you own.`);
  } else {
    const roster = await guildRoster(guild.id);
    dialog.addTextBox(`Guild: \`2${safeText(guild.name)}\`\``)
      .addTextBox(`Your rank: \`w${rankName(guild.rank)}\`\``)
      .addTextBox(`Guild points: \`w${guild.points.toLocaleString()}\`\``);
    if (guild.foreground_id > 0 && guild.background_id > 0) {
      dialog.raw(`add_dual_layer_icon_label|small|Guild Emblem|left|${guild.background_id}|${guild.foreground_id}|1.0|1|\n`);
    }
    dialog.addSpacer("small").addLabel(`Members (${roster.length}/${MAX_GUILD_MEMBERS})`, "small");
    for (const member of roster) {
      const online = serverManager.players.find((candidate) => candidate.playerId === member.player_id);
      dialog.addTextBox(`${safeText(member.name)} — ${rankName(member.rank)}${online ? " (online)" : ""} — ${member.contribution.toLocaleString()} points`);
    }
    dialog.addSpacer("small").addTextBox("Use /guild invite, /guild chat, /guild contribute, /guild promote, or /guild leave.");
    if (guild.rank === 3) dialog.addTextBox("Leader controls: /guild transfer <member> or /guild disband confirm.");
    dialog.addButton("guild_leave", "Leave Guild");
  }
  player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("guild_center", "Close", "").str());
}

async function createGuild(player: Player, rawName: string): Promise<void> {
  const name = rawName.trim().toUpperCase();
  if (!/^[A-Z0-9_]{3,20}$/.test(name)) {
    player.variants.sendOnConsoleMessage("`4Guild names must be 3–20 letters, numbers, or underscores.``");
    return;
  }
  if (!player.world || player.world.getOwnerPlayerId() !== player.playerId) {
    player.variants.sendOnConsoleMessage("`4Create a guild while standing in a world you own.``");
    return;
  }
  if (player.gems < GUILD_CREATE_COST) {
    player.variants.sendOnConsoleMessage(`\`4Creating a guild costs ${GUILD_CREATE_COST.toLocaleString()} gems.\`\``);
    return;
  }

  await player.saveToDatabase();
  try {
    const guildId = await db.transaction().execute(async (trx) => {
      const existing = await sql<{ id: number }>`SELECT id FROM guild_members WHERE player_id = ${player.playerId} LIMIT 1`.execute(trx);
      if (existing.rows.length) throw new Error("already_in_guild");
      const debit = await sql<{ id: number }>`
        UPDATE players SET gems = gems - ${GUILD_CREATE_COST}, updated_at = CURRENT_TIMESTAMP
        WHERE id = ${player.playerId} AND gems >= ${GUILD_CREATE_COST} AND deleted_at IS NULL
        RETURNING id
      `.execute(trx);
      if (!debit.rows.length) throw new Error("insufficient_gems");
      const created = await sql<{ id: number }>`
        INSERT INTO guilds (name, leader_id) VALUES (${name}, ${player.playerId}) RETURNING id
      `.execute(trx);
      const id = created.rows[0]?.id;
      if (!id) throw new Error("guild_create_failed");
      await sql`INSERT INTO guild_members (guild_id, player_id, rank) VALUES (${id}, ${player.playerId}, 3)`.execute(trx);
      return id;
    });
    player.setGems(player.gems - GUILD_CREATE_COST);
    player.variants.sendOnConsoleMessage(`\`2Guild ${name} created. You are its leader.\`\``);
    logger.info({ guildId, playerId: player.playerId, name }, "guild created");
  } catch (err) {
    const reason = err instanceof Error ? err.message : "guild_create_failed";
    const message = reason === "already_in_guild" ? "You are already in a guild."
      : reason === "insufficient_gems" ? "You do not have enough gems to create a guild."
        : reason.includes("UNIQUE") ? "That guild name is already taken."
          : "The guild could not be created.";
    player.variants.sendOnConsoleMessage(`\`4${message}\`\``);
    logger.warn({ err, playerId: player.playerId, name }, "guild creation rejected");
  }
}

async function sendInvite(player: Player, rawTarget: string): Promise<void> {
  const guild = await guildFor(player.playerId);
  if (!guild || guild.rank < 1) return player.variants.sendOnConsoleMessage("`4Only guild elders and above can invite members.``");
  const world = player.world;
  const targetName = rawTarget.replace(/^\//, "").trim();
  const target = serverManager.getPlayerByName(targetName);
  if (!target || !world || target.world !== world || target.playerId <= 0) {
    return player.variants.sendOnConsoleMessage("`4The player must be online in your current world.``");
  }
  if (target.playerId === player.playerId || await guildFor(target.playerId)) {
    return player.variants.sendOnConsoleMessage("`4That player cannot join this guild.``");
  }
  const members = await sql<{ count: number }>`SELECT COUNT(*) AS count FROM guild_members WHERE guild_id = ${guild.id}`.execute(db);
  if ((members.rows[0]?.count ?? MAX_GUILD_MEMBERS) >= MAX_GUILD_MEMBERS) {
    return player.variants.sendOnConsoleMessage("`4This guild has reached its 10-member limit.``");
  }
  const expiresAt = Date.now() + GUILD_INVITE_TTL_MS;
  await sql`
    INSERT INTO guild_invites (guild_id, player_id, invited_by, expires_at)
    VALUES (${guild.id}, ${target.playerId}, ${player.playerId}, ${expiresAt})
    ON CONFLICT (guild_id, player_id) DO UPDATE SET invited_by = excluded.invited_by, expires_at = excluded.expires_at
  `.execute(db);
  target.variants.sendOnDialogRequest(new DialogBuilder().defaultColor().addLabel("Guild Invitation", "big")
    .addTextBox(`${safeText(player.tankIDName)} invited you to join ${safeText(guild.name)}.`)
    .addTextBox("This invitation expires in 24 hours.")
    .embed("guild_id", guild.id).addButton("guild_join", "Join Guild").addButton("guild_decline", "Decline")
    .endDialog("guild_invite", "Close", "").str());
  player.variants.sendOnConsoleMessage(`\`2Guild invitation sent to ${safeText(target.tankIDName)}.\`\``);
}

async function acceptInvite(player: Player, guildId: number): Promise<void> {
  if (!Number.isSafeInteger(guildId) || guildId <= 0 || player.playerId <= 0) return;
  try {
    const guild = await db.transaction().execute(async (trx) => {
      const invite = await sql<GuildInvite>`
        SELECT gi.guild_id, g.name AS guild_name, gi.invited_by, p.name AS inviter_name, gi.expires_at
        FROM guild_invites gi JOIN guilds g ON g.id = gi.guild_id
        JOIN players p ON p.id = gi.invited_by
        WHERE gi.guild_id = ${guildId} AND gi.player_id = ${player.playerId} LIMIT 1
      `.execute(trx);
      const row = invite.rows[0];
      if (!row || row.expires_at <= Date.now()) throw new Error("invite_expired");
      const existing = await sql<{ player_id: number }>`SELECT player_id FROM guild_members WHERE player_id = ${player.playerId} LIMIT 1`.execute(trx);
      if (existing.rows.length) throw new Error("already_in_guild");
      const count = await sql<{ count: number }>`SELECT COUNT(*) AS count FROM guild_members WHERE guild_id = ${guildId}`.execute(trx);
      if ((count.rows[0]?.count ?? MAX_GUILD_MEMBERS) >= MAX_GUILD_MEMBERS) throw new Error("guild_full");
      await sql`INSERT INTO guild_members (guild_id, player_id, rank) VALUES (${guildId}, ${player.playerId}, 0)`.execute(trx);
      await sql`DELETE FROM guild_invites WHERE guild_id = ${guildId} AND player_id = ${player.playerId}`.execute(trx);
      return row;
    });
    player.variants.sendOnConsoleMessage(`\`2You joined ${safeText(guild.guild_name)}.\`\``);
    sendGuildMessage(guildId, `\`5[GUILD] \`2${safeText(player.tankIDName)} joined the guild.\`\``);
    logger.info({ guildId, playerId: player.playerId }, "player joined guild");
  } catch (err) {
    const reason = err instanceof Error ? err.message : "guild_join_failed";
    const message = reason === "invite_expired" ? "That guild invitation is missing or expired."
      : reason === "already_in_guild" ? "You are already in a guild."
        : reason === "guild_full" ? "That guild is full."
          : "The guild invitation could not be accepted.";
    player.variants.sendOnConsoleMessage(`\`4${message}\`\``);
  }
}

async function leaveGuild(player: Player): Promise<void> {
  const guild = await guildFor(player.playerId);
  if (!guild) return player.variants.sendOnConsoleMessage("`4You are not in a guild.``");
  if (guild.rank === 3) {
    const count = await sql<{ count: number }>`SELECT COUNT(*) AS count FROM guild_members WHERE guild_id = ${guild.id}`.execute(db);
    if ((count.rows[0]?.count ?? 0) > 1) return player.variants.sendOnConsoleMessage("`4Transfer leadership or disband the guild before leaving.``");
    if (!(await removeGuild(guild.id, player.playerId))) return player.variants.sendOnConsoleMessage("`4Guild leadership changed; reload and try again.``");
  } else {
    await sql`DELETE FROM guild_members WHERE guild_id = ${guild.id} AND player_id = ${player.playerId}`.execute(db);
  }
  await sql`DELETE FROM guild_invites WHERE player_id = ${player.playerId}`.execute(db);
  player.variants.sendOnConsoleMessage(`\`2You left ${safeText(guild.name)}.\`\``);
  sendGuildMessage(guild.id, `\`5[GUILD] \`2${safeText(player.tankIDName)} left the guild.\`\``);
}

async function changeMemberRank(player: Player, rawTarget: string, direction: 1 | -1): Promise<void> {
  const guild = await guildFor(player.playerId);
  if (!guild || guild.rank !== 3) return player.variants.sendOnConsoleMessage("`4Only the guild leader can change member ranks.``");
  const record = await PlayerDB.getByName(rawTarget.replace(/^\//, ""));
  if (!record || record.id === player.playerId) return player.variants.sendOnConsoleMessage("`4Choose another guild member.``");
  const member = await sql<{ rank: number }>`SELECT rank FROM guild_members WHERE guild_id = ${guild.id} AND player_id = ${record.id} LIMIT 1`.execute(db);
  const rank = member.rows[0]?.rank;
  if (rank === undefined || rank === 3) return player.variants.sendOnConsoleMessage("`4That player is not a rankable guild member.``");
  const nextRank = direction > 0 ? Math.min(rank + 1, 2) : Math.max(rank - 1, 0);
  if (nextRank === rank) return player.variants.sendOnConsoleMessage("`4That member is already at the rank limit.``");
  await sql`UPDATE guild_members SET rank = ${nextRank} WHERE guild_id = ${guild.id} AND player_id = ${record.id}`.execute(db);
  player.variants.sendOnConsoleMessage(`\`2${safeText(record.name)} is now ${rankName(nextRank)}.\`\``);
  sendGuildMessage(guild.id, `\`5[GUILD] \`2${safeText(record.name)} is now ${rankName(nextRank)}.\`\``);
}

async function kickMember(player: Player, rawTarget: string): Promise<void> {
  const guild = await guildFor(player.playerId);
  if (!guild || guild.rank < 2) return player.variants.sendOnConsoleMessage("`4Only the leader and co-leader can remove members.``");
  const record = await PlayerDB.getByName(rawTarget.replace(/^\//, ""));
  if (!record || record.id === player.playerId) return player.variants.sendOnConsoleMessage("`4Choose another guild member.``");
  const member = await sql<{ rank: number }>`SELECT rank FROM guild_members WHERE guild_id = ${guild.id} AND player_id = ${record.id} LIMIT 1`.execute(db);
  if (member.rows[0] === undefined || member.rows[0].rank >= guild.rank) {
    return player.variants.sendOnConsoleMessage("`4You cannot remove a member at your rank or above.``");
  }
  await sql`DELETE FROM guild_members WHERE guild_id = ${guild.id} AND player_id = ${record.id}`.execute(db);
  await sql`DELETE FROM guild_invites WHERE player_id = ${record.id}`.execute(db);
  serverManager.players.find((candidate) => candidate.playerId === record.id)?.variants.sendOnConsoleMessage(`\`4You were removed from ${safeText(guild.name)}.\`\``);
  player.variants.sendOnConsoleMessage(`\`2Removed ${safeText(record.name)} from the guild.\`\``);
  sendGuildMessage(guild.id, `\`5[GUILD] \`2${safeText(record.name)} was removed from the guild.\`\``);
}

async function setGuildEmblem(player: Player, rawForeground: string, rawBackground: string): Promise<void> {
  const guild = await guildFor(player.playerId);
  if (!guild || guild.rank !== 3) return player.variants.sendOnConsoleMessage("`4Only the guild leader can change the emblem.``");
  if (!/^\d{1,5}$/.test(rawForeground) || !/^\d{1,5}$/.test(rawBackground)) {
    return player.variants.sendOnConsoleMessage("`4Usage: /guild icon <guild item id|0> <guild flag id|0>``");
  }
  const foregroundId = Number(rawForeground);
  const backgroundId = Number(rawBackground);
  if ((foregroundId === 0) !== (backgroundId === 0)) {
    return player.variants.sendOnConsoleMessage("`4Set both emblem items or use 0 0 to clear the emblem.``");
  }
  const foreground = foregroundId > 0 ? getItem(foregroundId) : undefined;
  const background = backgroundId > 0 ? getItem(backgroundId) : undefined;
  if (foregroundId > 0 && (!foreground || !((foreground.flags2 ?? 0) & BlockFlags2.GUILD_ITEM))) {
    return player.variants.sendOnConsoleMessage("`4The foreground item is not a guild item.``");
  }
  if (backgroundId > 0 && (!background || !((background.flags2 ?? 0) & BlockFlags2.GUILD_FLAG))) {
    return player.variants.sendOnConsoleMessage("`4The background item is not a guild flag.``");
  }
  await sql`UPDATE guilds SET foreground_id = ${foregroundId}, background_id = ${backgroundId}, updated_at = CURRENT_TIMESTAMP WHERE id = ${guild.id} AND leader_id = ${player.playerId}`.execute(db);
  player.variants.sendOnConsoleMessage("`2Guild emblem updated.``");
  sendGuildMessage(guild.id, "`5[GUILD] `2The guild emblem was updated by its leader.``");
}

async function transferLeadership(player: Player, rawTarget: string): Promise<void> {
  const guild = await guildFor(player.playerId);
  if (!guild || guild.rank !== 3) return player.variants.sendOnConsoleMessage("`4Only the guild leader can transfer leadership.``");
  const target = await PlayerDB.getByName(rawTarget.replace(/^\//, ""));
  if (!target || target.id === player.playerId) return player.variants.sendOnConsoleMessage("`4Choose another guild member.``");
  const member = await sql<{ player_id: number }>`SELECT player_id FROM guild_members WHERE guild_id = ${guild.id} AND player_id = ${target.id} LIMIT 1`.execute(db);
  if (!member.rows.length) return player.variants.sendOnConsoleMessage("`4The new leader must already be in your guild.``");

  try {
    await db.transaction().execute(async (trx) => {
      const updatedGuild = await sql<{ id: number }>`UPDATE guilds SET leader_id = ${target.id}, updated_at = CURRENT_TIMESTAMP WHERE id = ${guild.id} AND leader_id = ${player.playerId} RETURNING id`.execute(trx);
      if (!updatedGuild.rows.length) throw new Error("leadership_changed");
      const demoted = await sql<{ player_id: number }>`UPDATE guild_members SET rank = 2 WHERE guild_id = ${guild.id} AND player_id = ${player.playerId} RETURNING player_id`.execute(trx);
      const promoted = await sql<{ player_id: number }>`UPDATE guild_members SET rank = 3 WHERE guild_id = ${guild.id} AND player_id = ${target.id} RETURNING player_id`.execute(trx);
      if (!demoted.rows.length || !promoted.rows.length) throw new Error("membership_changed");
    });
    player.variants.sendOnConsoleMessage(`\`2You transferred guild leadership to ${safeText(target.name)}.\`\``);
    sendGuildMessage(guild.id, `\`5[GUILD] \`2${safeText(target.name)} is the new guild leader.\`\``);
  } catch (err) {
    logger.error({ err, guildId: guild.id }, "guild leadership transfer failed");
    player.variants.sendOnConsoleMessage("`4Leadership could not be transferred.``");
  }
}

async function disbandGuild(player: Player): Promise<void> {
  const guild = await guildFor(player.playerId);
  if (!guild || guild.rank !== 3) return player.variants.sendOnConsoleMessage("`4Only the guild leader can disband the guild.``");
  const roster = await guildRoster(guild.id);
  const removed = await removeGuild(guild.id, player.playerId);
  if (!removed) return player.variants.sendOnConsoleMessage("`4Guild leadership changed; reload the guild and try again.``");
  for (const member of roster) {
    const online = serverManager.players.find((candidate) => candidate.playerId === member.player_id);
    online?.variants.sendOnConsoleMessage(`\`4Guild ${safeText(guild.name)} was disbanded by its leader.\`\``);
  }
  logger.info({ guildId: guild.id, playerId: player.playerId }, "guild disbanded");
}

async function contribute(player: Player, rawAmount: string): Promise<void> {
  const guild = await guildFor(player.playerId);
  const amount = Number(rawAmount);
  if (!guild) return player.variants.sendOnConsoleMessage("`4Join a guild before contributing.``");
  if (!/^\d{1,8}$/.test(rawAmount) || !Number.isSafeInteger(amount) || amount < GEMS_PER_GUILD_POINT || amount > MAX_GUILD_DONATION || amount % GEMS_PER_GUILD_POINT !== 0) {
    return player.variants.sendOnConsoleMessage(`\`4Enter a multiple of ${GEMS_PER_GUILD_POINT} gems, up to ${MAX_GUILD_DONATION.toLocaleString()}.\`\``);
  }
  if (player.gems < amount) return player.variants.sendOnConsoleMessage("`4You do not have enough gems.``");
  await player.saveToDatabase();
  const points = amount / GEMS_PER_GUILD_POINT;
  try {
    await db.transaction().execute(async (trx) => {
      const debit = await sql<{ id: number }>`UPDATE players SET gems = gems - ${amount}, updated_at = CURRENT_TIMESTAMP WHERE id = ${player.playerId} AND gems >= ${amount} AND deleted_at IS NULL RETURNING id`.execute(trx);
      if (!debit.rows.length) throw new Error("insufficient_gems");
      const contribution = await sql<{ player_id: number }>`UPDATE guild_members SET contribution = contribution + ${points} WHERE guild_id = ${guild.id} AND player_id = ${player.playerId} RETURNING player_id`.execute(trx);
      if (!contribution.rows.length) throw new Error("membership_changed");
      await sql`UPDATE guilds SET points = points + ${points}, updated_at = CURRENT_TIMESTAMP WHERE id = ${guild.id}`.execute(trx);
    });
    player.setGems(player.gems - amount);
    player.variants.sendOnConsoleMessage(`\`2Contributed ${amount.toLocaleString()} gems for ${points.toLocaleString()} guild points.\`\``);
    sendGuildMessage(guild.id, `\`5[GUILD] \`2${safeText(player.tankIDName)} contributed ${points.toLocaleString()} points.\`\``);
  } catch (err) {
    logger.error({ err, playerId: player.playerId, guildId: guild.id }, "guild contribution failed");
    player.variants.sendOnConsoleMessage("`4Your contribution could not be completed. No points were awarded.``");
  }
}

async function guildChat(player: Player, message: string): Promise<void> {
  if (player.isCurrentlyMuted) return player.variants.sendOnConsoleMessage("`4You cannot use guild chat while muted.``");
  const guild = await guildFor(player.playerId);
  const clean = safeText(message, 180);
  if (!guild) return player.variants.sendOnConsoleMessage("`4Join a guild before using guild chat.``");
  if (!clean) return player.variants.sendOnConsoleMessage("`4Enter a message.``");
  const members = await sql<{ player_id: number }>`SELECT player_id FROM guild_members WHERE guild_id = ${guild.id}`.execute(db);
  const memberIds = new Set(members.rows.map((row) => row.player_id));
  for (const recipient of serverManager.players.values()) {
    if (memberIds.has(recipient.playerId)) {
      recipient.variants.sendOnConsoleMessage(`\`5[GUILD] ${safeText(player.tankIDName)}: \`o${clean}`);
    }
  }
}

async function handleGuildCommand(player: Player, args: string[]): Promise<void> {
  const [subcommand, ...rest] = args;
  const command = (subcommand ?? "").toLowerCase();
  if (!command || command === "info" || command === "members") return openGuildCenter(player);
  if (command === "create") {
    if (!rest[0]) return player.variants.sendOnConsoleMessage("`4Usage: /guild create <name>``");
    return createGuild(player, rest[0]);
  }
  if (command === "invite") {
    if (!rest[0]) return player.variants.sendOnConsoleMessage("`4Usage: /guild invite <player>``");
    return sendInvite(player, rest[0]);
  }
  if (command === "icon") {
    if (!rest[0] || !rest[1]) return player.variants.sendOnConsoleMessage("`4Usage: /guild icon <guild item id|0> <guild flag id|0>``");
    return setGuildEmblem(player, rest[0], rest[1]);
  }
  if (command === "leave") return leaveGuild(player);
  if (command === "promote" || command === "demote") {
    if (!rest[0]) return player.variants.sendOnConsoleMessage(`\`4Usage: /guild ${command} <player>\`\``);
    return changeMemberRank(player, rest[0], command === "promote" ? 1 : -1);
  }
  if (command === "kick") {
    if (!rest[0]) return player.variants.sendOnConsoleMessage("`4Usage: /guild kick <player>``");
    return kickMember(player, rest[0]);
  }
  if (command === "transfer") {
    if (!rest[0]) return player.variants.sendOnConsoleMessage("`4Usage: /guild transfer <member>``");
    return transferLeadership(player, rest[0]);
  }
  if (command === "disband") {
    if (rest[0] !== "confirm") return player.variants.sendOnConsoleMessage("`4This permanently removes the guild. Type /guild disband confirm to proceed.``");
    return disbandGuild(player);
  }
  if (command === "contribute") {
    if (!rest[0]) return player.variants.sendOnConsoleMessage("`4Usage: /guild contribute <gems>``");
    return contribute(player, rest[0]);
  }
  if (command === "chat") return guildChat(player, rest.join(" "));
  if (command === "help") {
    return player.variants.sendOnConsoleMessage("Guild commands: /guild create, invite, icon, leave, promote, demote, kick, transfer, disband confirm, contribute, chat.");
  }
  player.variants.sendOnConsoleMessage("`4Unknown guild command. Use /guild help.``");
}

registerCommand({ name: "guild", description: "Open guild information or manage your guild.", usage: "/guild [create|invite|icon|leave|promote|demote|kick|transfer|disband|contribute|chat]", cooldown: 2, execute: handleGuildCommand });

registerDialog("guild_center", async (player, action) => {
  if (action.get("buttonClicked") === "guild_leave") await leaveGuild(player);
});

registerDialog("guild_invite", async (player, action) => {
  const guildId = action.getInt("guild_id", 0, 0);
  const button = action.get("buttonClicked");
  if (button === "guild_decline") {
    await sql`DELETE FROM guild_invites WHERE guild_id = ${guildId} AND player_id = ${player.playerId}`.execute(db);
    return;
  }
  if (button === "guild_join") await acceptInvite(player, guildId);
});
