import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { sql } from "kysely";
import { db } from "../src/database/db";
import { up } from "../src/database/migrations/20261212_06_social";
import { GameMessageMap } from "../src/game/network/game-message-handler";
import { dialogs } from "../src/game/network/dialog-handler";
import type { Player } from "../src/game/player";
import { serverManager } from "../src/game/server/server-manager";
import { TextParser } from "../src/utils/text-parser";

beforeAll(async () => {
  await up(db);
  await sql`CREATE TABLE IF NOT EXISTS players (id INTEGER PRIMARY KEY, name TEXT NOT NULL, deleted_at TEXT)`.execute(db);
  await sql`INSERT OR REPLACE INTO players (id, name, deleted_at) VALUES (9001, 'Alice', NULL), (9002, 'Bob', NULL), (9003, 'Carol', NULL)`.execute(db);
});
afterEach(async () => {
  serverManager.players.clear();
  await sql`DELETE FROM social_friends WHERE player_id >= 9001 OR friend_id >= 9001`.execute(db);
});

function fixture(id: number, world: { name: string } | null) {
  const dialogsShown: string[] = [];
  const player = {
    id: `friends-${id}`, playerId: id, tankIDName: `player${id}`, displayName: `player${id}`, world,
    variants: { sendOnDialogRequest: (text: string) => dialogsShown.push(text), sendOnConsoleMessage: () => {} },
  } as unknown as Player;
  serverManager.players.set(player.id, player);
  return { player, dialogsShown };
}

describe("friends button", () => {
  test("lists friends, shows online world and removes a selected friend", async () => {
    await sql`INSERT INTO social_friends (player_id, friend_id) VALUES (9001, 9002), (9001, 9003)`.execute(db);
    const { player, dialogsShown } = fixture(9001, { name: "HOME" });
    fixture(9002, { name: "BOBWORLD" });
    await GameMessageMap.friends!(player, new TextParser());
    expect(dialogsShown.at(-1)).toContain("Bob - Online");
    expect(dialogsShown.at(-1)).toContain("Carol - Offline");
    await dialogs.get("social_friends")!(player, new TextParser("buttonClicked|friend_9002"));
    expect(dialogsShown.at(-1)).toContain("In BOBWORLD");
    await dialogs.get("social_friend_details")!(player, new TextParser("buttonClicked|remove"));
    const rows = await sql`SELECT * FROM social_friends WHERE player_id = 9001 AND friend_id = 9002`.execute(db);
    expect(rows.rows).toHaveLength(0);
    expect(dialogsShown.at(-1)).toContain("Carol - Offline");
  });

  test("shows online friends in the world menu and does not reveal non-friends", async () => {
    await sql`INSERT INTO social_friends (player_id, friend_id) VALUES (9001, 9002)`.execute(db);
    const { player, dialogsShown } = fixture(9001, { name: "HOME" });
    fixture(9002, null);
    fixture(9003, { name: "SECRET" });
    await GameMessageMap.friends!(player, new TextParser());
    expect(dialogsShown.at(-1)).not.toContain("Carol");
    await dialogs.get("social_friends")!(player, new TextParser("buttonClicked|friend_9002"));
    expect(dialogsShown.at(-1)).toContain("Online - world menu");
  });

  test("rejects forged selections and removal without an authorized selection", async () => {
    await sql`INSERT INTO social_friends (player_id, friend_id) VALUES (9002, 9003)`.execute(db);
    const { player, dialogsShown } = fixture(9001, { name: "HOME" });
    await dialogs.get("social_friends")!(player, new TextParser("buttonClicked|friend_9002"));
    expect(dialogsShown).toHaveLength(0);
    await dialogs.get("social_friend_details")!(player, new TextParser("buttonClicked|remove"));
    const rows = await sql`SELECT * FROM social_friends WHERE player_id = 9002 AND friend_id = 9003`.execute(db);
    expect(rows.rows).toHaveLength(1);
  });
});
