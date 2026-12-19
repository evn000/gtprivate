import { sql } from "kysely";
import { db } from "../../database/db";
import { logger } from "../../utils/logger";
import type { Player } from "../player";

export type ModerationActionType = "mute" | "server_ban" | "warning";

export interface ModerationAction {
  id: number;
  target_id: number;
  actor_id: number | null;
  action: ModerationActionType;
  reason: string;
  created_at: number;
  expires_at: number | null;
  revoked_at: number | null;
  revoked_by: number | null;
}

function cleanReason(reason: string): string {
  return reason.replace(/[|`\r\n\x00-\x1f]/g, " ").trim().slice(0, 240) || "No reason specified";
}

/** Records an auditable warning, mute, or server-wide ban. */
export async function recordModerationAction(
  targetId: number,
  actorId: number,
  action: ModerationActionType,
  reason: string,
  expiresAt: number | null,
): Promise<void> {
  if (!Number.isSafeInteger(targetId) || targetId <= 0 || !Number.isSafeInteger(actorId) || actorId <= 0) {
    throw new Error("invalid moderation target or actor");
  }
  const clean = cleanReason(reason);
  await sql`
    INSERT INTO moderation_actions (target_id, actor_id, action, reason, created_at, expires_at)
    VALUES (${targetId}, ${actorId}, ${action}, ${clean}, ${Date.now()}, ${expiresAt})
  `.execute(db);
  logger.info({ targetId, actorId, action, expiresAt }, "moderation action recorded");
}

/** Returns the latest active mute or server ban for a player. */
export async function getActiveModerationAction(
  targetId: number,
  action: "mute" | "server_ban",
): Promise<ModerationAction | undefined> {
  const result = await sql<ModerationAction>`
    SELECT id, target_id, actor_id, action, reason, created_at, expires_at, revoked_at, revoked_by
    FROM moderation_actions
    WHERE target_id = ${targetId} AND action = ${action} AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > ${Date.now()})
    ORDER BY created_at DESC, id DESC LIMIT 1
  `.execute(db);
  return result.rows[0];
}

/** Revokes every active action of the chosen type and records who cleared it. */
export async function revokeModerationActions(targetId: number, actorId: number, action: "mute" | "server_ban"): Promise<number> {
  const result = await sql<{ id: number }>`
    UPDATE moderation_actions SET revoked_at = ${Date.now()}, revoked_by = ${actorId}
    WHERE target_id = ${targetId} AND action = ${action} AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at > ${Date.now()})
    RETURNING id
  `.execute(db);
  return result.rows.length;
}

/** Returns recent moderation history for authorized operator views. */
export async function getModerationHistory(targetId: number, limit = 10): Promise<ModerationAction[]> {
  const safeLimit = Math.min(25, Math.max(1, Math.floor(limit)));
  const result = await sql<ModerationAction>`
    SELECT id, target_id, actor_id, action, reason, created_at, expires_at, revoked_at, revoked_by
    FROM moderation_actions WHERE target_id = ${targetId}
    ORDER BY created_at DESC, id DESC LIMIT ${safeLimit}
  `.execute(db);
  return result.rows;
}

/** Applies persistent account sanctions before the player is admitted to a game server. */
export async function applyLoginSanctions(player: Player): Promise<boolean> {
  const ban = await getActiveModerationAction(player.playerId, "server_ban");
  if (ban) {
    const remaining = ban.expires_at === null ? "permanently" : `until ${new Date(ban.expires_at).toISOString()}`;
    player.variants.sendOnConsoleMessage(`\`4This account is banned ${remaining}. Reason: \`w${cleanReason(ban.reason)}\`4.\`\``);
    return true;
  }
  const mute = await getActiveModerationAction(player.playerId, "mute");
  if (mute) player.mute(mute.expires_at ?? Number.MAX_SAFE_INTEGER, cleanReason(mute.reason));
  return false;
}
