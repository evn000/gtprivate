import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { sql } from "kysely";
import { PLAYER_ROLE } from "../src/constants";
import { db } from "../src/database/db";
import { up } from "../src/database/migrations/20261212_06_social";
import { executeCommand } from "../src/game/commands";
import { dialogs } from "../src/game/network/dialog-handler";
import { isIgnored, openReport, requestFriend, toggleIgnore } from "../src/game/network/social";
import { PlayerInventory } from "../src/game/player/inventory";
import type { Player } from "../src/game/player";
import { serverManager } from "../src/game/server/server-manager";
import { TextParser } from "../src/utils/text-parser";

beforeAll(async () => { await up(db); });
afterEach(() => serverManager.players.clear());

function fixture(id: number, world: object) {
  const messages: string[] = [];
  const inventory = new PlayerInventory();
  const player = {
    id: `social-test-${id}`, playerId: id, netID: id, world, role: PLAYER_ROLE.DEVELOPER,
    tankIDName: `player${id}`, displayName: `player${id}`, formattedName: `player${id}`,
    isDeveloper: true, isModerator: true, isCurrentlyMuted: false, gems: 200,
    inventory, currentWorld: "TEST",
    variants: { sendOnConsoleMessage: (s: string) => messages.push(s), sendOnDialogRequest: (s: string) => messages.push(s), sendVariant: () => {} },
    removeItemInven: (item: number, amount: number) => inventory.removeItem(item, amount),
    sendInventory: () => {}, scheduleInventorySave: () => {}, sendSfx: () => {},
    setGems(amount: number) { this.gems = amount; },
  } as unknown as Player;
  serverManager.players.set(player.id, player);
  return { player, messages };
}

describe("social actions and commands", () => {
  test("clearinv removes stored stacks but preserves protected tools", async () => {
    const { player } = fixture(101, {});
    player.inventory.items.set(18, 1); player.inventory.items.set(32, 1); player.inventory.items.set(100, 5);
    await executeCommand(player, "clearinv");
    expect(player.inventory.items.get(18)).toBe(1);
    expect(player.inventory.items.get(32)).toBe(1);
    expect(player.inventory.items.has(100)).toBe(false);
  });

  test("broadcast checks and deducts 150 gems", async () => {
    const { player } = fixture(102, {});
    await executeCommand(player, "sb hello");
    expect(player.gems).toBe(50);
    const second = fixture(103, {});
    second.player.gems = 149;
    await executeCommand(second.player, "sb hello");
    expect(second.player.gems).toBe(149);
  });

  test("friendship requires a pending request and recipient consent", async () => {
    const world = {};
    const a = fixture(104, world).player, b = fixture(105, world).player;
    await dialogs.get("social_friend_request")!(b, new TextParser("buttonClicked|accept"));
    expect((await sql`SELECT * FROM social_friends`.execute(db)).rows).toHaveLength(0);
    await requestFriend(a, b);
    await dialogs.get("social_friend_request")!(b, new TextParser("buttonClicked|accept"));
    expect((await sql`SELECT * FROM social_friends WHERE player_id = 104 AND friend_id = 105`.execute(db)).rows).toHaveLength(1);
  });

  test("ignore toggles and report targets cannot be forged", async () => {
    const world = { name: "TEST" };
    const a = fixture(106, world).player, b = fixture(107, world).player;
    await toggleIgnore(a, b);
    expect(await isIgnored(106, 107)).toBe(true);
    await toggleIgnore(a, b);
    expect(await isIgnored(106, 107)).toBe(false);
    await dialogs.get("social_report")!(a, new TextParser("buttonClicked|submit\nreason|test"));
    expect((await sql`SELECT * FROM social_reports`.execute(db)).rows).toHaveLength(0);
    openReport(a, b);
    await dialogs.get("social_report")!(a, new TextParser("buttonClicked|submit\nreason|test"));
    expect((await sql`SELECT * FROM social_reports WHERE reporter_id = 106 AND target_id = 107`.execute(db)).rows).toHaveLength(1);
  });
});
