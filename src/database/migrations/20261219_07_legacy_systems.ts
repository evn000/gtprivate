import { sql, type Kysely } from "kysely";

/** Adds persistent guild membership and moderation history. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS guilds (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL COLLATE NOCASE UNIQUE,
    leader_id INTEGER NOT NULL,
    foreground_id INTEGER NOT NULL DEFAULT 0,
    background_id INTEGER NOT NULL DEFAULT 0,
    points INTEGER NOT NULL DEFAULT 0 CHECK (points >= 0),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`.execute(db);

  await sql`CREATE TABLE IF NOT EXISTS guild_members (
    guild_id INTEGER NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    player_id INTEGER NOT NULL UNIQUE REFERENCES players(id) ON DELETE CASCADE,
    rank INTEGER NOT NULL DEFAULT 0 CHECK (rank BETWEEN 0 AND 3),
    contribution INTEGER NOT NULL DEFAULT 0 CHECK (contribution >= 0),
    joined_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, player_id)
  )`.execute(db);

  await sql`CREATE TABLE IF NOT EXISTS guild_invites (
    guild_id INTEGER NOT NULL REFERENCES guilds(id) ON DELETE CASCADE,
    player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    invited_by INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (guild_id, player_id)
  )`.execute(db);

  await sql`CREATE INDEX IF NOT EXISTS guild_members_by_guild ON guild_members(guild_id, rank DESC, joined_at)`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS moderation_actions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    target_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
    actor_id INTEGER REFERENCES players(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN ('mute', 'server_ban', 'warning')),
    reason TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    revoked_at INTEGER,
    revoked_by INTEGER REFERENCES players(id) ON DELETE SET NULL
  )`.execute(db);
  await sql`CREATE INDEX IF NOT EXISTS moderation_active_by_target ON moderation_actions(target_id, action, revoked_at, expires_at)`.execute(db);
}

/** Removes the guild and moderation tables. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS moderation_actions`.execute(db);
  await sql`DROP TABLE IF EXISTS guild_invites`.execute(db);
  await sql`DROP TABLE IF EXISTS guild_members`.execute(db);
  await sql`DROP TABLE IF EXISTS guilds`.execute(db);
}
