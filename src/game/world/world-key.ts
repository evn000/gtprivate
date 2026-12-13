import { Database } from "bun:sqlite";
import { PlayerInventory, type Player } from "../player";
import { ITEM_ID } from "./constants";
import { getItem } from "../item/item-utils";

const DATABASE_PATH = "data/local.db";

/** Returns the world represented by a player's single transferable World Key. */
export function getWorldKeyName(playerId: number): string | null {
  const database = new Database(DATABASE_PATH, { readwrite: true });
  try {
    database.run("PRAGMA busy_timeout = 1000");
    const row = database.query("SELECT world_name FROM world_keys WHERE holder_player_id = ?").get(playerId) as { world_name: string } | null;
    return row?.world_name ?? null;
  } finally {
    database.close();
  }
}

/** Grants one World Key and records the world it transfers in the same transaction. */
export function grantWorldKey(player: Player, worldName: string): { ok: boolean; message: string } {
  const database = new Database(DATABASE_PATH, { readwrite: true });
  try {
    database.run("PRAGMA busy_timeout = 1000");
    if (!getItem(ITEM_ID.WORLD_KEY)) return { ok: false, message: "World Key is not available in the current item data." };
    if (!player.canCommitInventoryExchange) return { ok: false, message: "Your backpack is still saving. Try again in a moment." };
    const inventory = new PlayerInventory();
    if (!inventory.load(player.inventory.toBuffer())) return { ok: false, message: "Your inventory could not be read." };
    if (inventory.getAmount(ITEM_ID.WORLD_KEY) > 0) return { ok: false, message: "You already have a World Key." };
    if (inventory.addItem(ITEM_ID.WORLD_KEY, 1) !== 1) return { ok: false, message: "Your backpack is full." };

    const result = database.transaction(() => {
      const existingWorldKey = database.query("SELECT holder_player_id FROM world_keys WHERE world_name = ?").get(worldName) as { holder_player_id: number } | null;
      if (existingWorldKey) throw new Error("This world already has an issued World Key.");
      const existingKey = database.query("SELECT world_name FROM world_keys WHERE holder_player_id = ?").get(player.playerId) as { world_name: string } | null;
      if (existingKey) throw new Error("You already have a World Key for another world. Trade it first.");

      const update = database.query("UPDATE players SET inventory = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL");
      if (update.run(inventory.toBuffer(), player.playerId).changes !== 1) throw new Error("Your player record could not be updated.");
      database.query("INSERT INTO world_keys (world_name, holder_player_id) VALUES (?, ?)").run(worldName, player.playerId);
      return true;
    }).immediate();

    if (!result) return { ok: false, message: "The World Key could not be issued." };
    player.inventory.load(inventory.toBuffer());
    player.sendInventory();
    return { ok: true, message: `World Key issued for ${worldName}. Trade that key to transfer world ownership.` };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The World Key could not be issued.";
    return { ok: false, message };
  } finally {
    database.close();
  }
}

/** Keeps a World Key attached to its world when the world is renamed. */
export function renameWorldKey(oldName: string, newName: string): void {
  const database = new Database(DATABASE_PATH, { readwrite: true });
  try {
    database.run("PRAGMA busy_timeout = 1000");
    const table = database.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'world_keys'").get();
    if (table) database.query("UPDATE world_keys SET world_name = ? WHERE world_name = ?").run(newName, oldName);
  } finally {
    database.close();
  }
}

/** Removes an issued key when its world lock is destroyed by its current owner. */
export function revokeWorldKey(player: Player, worldName: string): void {
  const database = new Database(DATABASE_PATH, { readwrite: true });
  try {
    database.run("PRAGMA busy_timeout = 1000");
    const row = database.query("SELECT holder_player_id FROM world_keys WHERE world_name = ?").get(worldName) as { holder_player_id: number } | null;
    if (!row || row.holder_player_id !== player.playerId) return;

    const inventory = new PlayerInventory();
    if (!inventory.load(player.inventory.toBuffer())) return;
    if (inventory.getAmount(ITEM_ID.WORLD_KEY) > 0) inventory.removeItem(ITEM_ID.WORLD_KEY, 1);

    database.transaction(() => {
      database.query("UPDATE players SET inventory = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND deleted_at IS NULL").run(inventory.toBuffer(), player.playerId);
      database.query("DELETE FROM world_keys WHERE world_name = ? AND holder_player_id = ?").run(worldName, player.playerId);
    }).immediate();

    player.inventory.load(inventory.toBuffer());
    player.sendInventory();
  } finally {
    database.close();
  }
}
