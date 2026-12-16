import { sql, type Kysely } from "kysely";

/** Tracks the owner of each transferable World Key. */
export async function up(db: Kysely<unknown>): Promise<void> {
  await sql`CREATE TABLE IF NOT EXISTS world_keys (world_name TEXT PRIMARY KEY NOT NULL, holder_player_id INTEGER NOT NULL UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)`.execute(db);
}

/** Removes World Key ownership tracking. */
export async function down(db: Kysely<unknown>): Promise<void> {
  await sql`DROP TABLE IF EXISTS world_keys`.execute(db);
}
