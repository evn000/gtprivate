import { sql, type Kysely } from "kysely";

/** Stores reciprocal friendships, one-way ignores and player reports. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS social_friends (player_id INTEGER NOT NULL, friend_id INTEGER NOT NULL, PRIMARY KEY (player_id, friend_id), CHECK (player_id < friend_id))`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS social_ignores (player_id INTEGER NOT NULL, ignored_id INTEGER NOT NULL, PRIMARY KEY (player_id, ignored_id), CHECK (player_id <> ignored_id))`.execute(db);
  await sql`CREATE TABLE IF NOT EXISTS social_reports (id INTEGER PRIMARY KEY AUTOINCREMENT, reporter_id INTEGER NOT NULL, target_id INTEGER NOT NULL, world TEXT NOT NULL, reason TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`.execute(db);
}

/** Removes the social tables. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS social_reports`.execute(db);
  await sql`DROP TABLE IF EXISTS social_ignores`.execute(db);
  await sql`DROP TABLE IF EXISTS social_friends`.execute(db);
}
