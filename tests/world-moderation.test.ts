import { afterEach, describe, expect, test } from "bun:test";
import { PLAYER_ROLE } from "../src/constants";
import { executeCommand } from "../src/game/commands";
import { dialogs } from "../src/game/network/dialog-handler";
import { otherProfileDialog } from "../src/game/network/profile-dialogs";
import type { Player } from "../src/game/player";
import { serverManager } from "../src/game/server/server-manager";
import { World } from "../src/game/world/world";
import { TextParser } from "../src/utils/text-parser";

function worldFixture() {
  const world = new World({ name: "TEST", width: 1, height: 1, blocks: [], dropped: { uid: 0, items: [] }, weather: { id: 0 } });
  world.markDirty = () => {};
  world.getOwnerPlayerId = () => 1;
  world.isWorldAdmin = (id) => id === 2;
  world.broadcastVariant = () => {};
  return world;
}

let sessionId = 0;
function makePlayer(id: number, world: World, role = PLAYER_ROLE.BASIC) {
  const messages: string[] = [];
  const dialogsSent: string[] = [];
  const positions: number[][] = [];
  const player = {
    id: `test-${id}-${++sessionId}`, playerId: id, netID: id, role, world,
    tankIDName: `player${id}`, displayName: `Player${id}`, formattedName: `Player${id}`,
    isModerator: role === PLAYER_ROLE.MODERATOR || role === PLAYER_ROLE.DEVELOPER || role === PLAYER_ROLE.OWNER,
    state: { x: id * 10, y: id * 20 },
    variants: {
      sendOnConsoleMessage: (message: string) => messages.push(message),
      sendOnDialogRequest: (dialog: string) => dialogsSent.push(dialog),
    },
    setPosition: (x: number, y: number) => positions.push([x, y]),
    leaveWorld: () => {},
    mute(until: number, reason: string) { this.muteUntil = until; this.muteReason = reason; },
    muteUntil: 0,
  } as unknown as Player;
  serverManager.players.set(player.id, player);
  return { player, messages, dialogsSent, positions };
}

afterEach(() => serverManager.players.clear());

describe("world moderation", () => {
  test("world bans survive serialization and expire after one hour", () => {
    const world = worldFixture();
    world.banPlayer(3, "player3", "reason", 1);
    const saved = JSON.parse(JSON.stringify(world.data));
    const reloaded = new World(saved);
    reloaded.markDirty = () => {};
    expect(reloaded.isPlayerBanned(3)).toBe(true);
    expect(reloaded.entryDenial({ playerId: 3, isModerator: false } as Player)).toContain("reason");
    expect(reloaded.entryDenial({ playerId: 3, isModerator: true, level: 1 } as Player)).toBeUndefined();
    saved.worldBans[0].expiresAt = Date.now() - 1;
    expect(reloaded.isPlayerBanned(3)).toBe(false);
  });

  test("owner and admin can pull, strangers and world admins cannot target staff or the owner", async () => {
    const world = worldFixture();
    const owner = makePlayer(1, world);
    const admin = makePlayer(2, world);
    const target = makePlayer(3, world);
    const stranger = makePlayer(4, world);
    const mod = makePlayer(5, world, PLAYER_ROLE.MODERATOR);
    await executeCommand(owner.player, "pull #3");
    expect(target.positions).toEqual([[10, 20]]);
    await executeCommand(admin.player, "pull #3");
    expect(target.positions).toEqual([[10, 20], [20, 40]]);
    await executeCommand(stranger.player, "pull #3");
    expect(target.positions).toHaveLength(2);
    await executeCommand(admin.player, "ban #1");
    await executeCommand(admin.player, "kick #5");
    expect(world.isPlayerBanned(1)).toBe(false);
    expect(mod.messages).toHaveLength(0);
  });

  test("forged wrench actions recheck permission and authorized buttons use the same command", async () => {
    const world = worldFixture();
    const admin = makePlayer(2, world);
    const target = makePlayer(3, world);
    const stranger = makePlayer(4, world);
    expect(otherProfileDialog(target.player, admin.player)).toContain("world_ban");
    expect(otherProfileDialog(target.player, stranger.player)).not.toContain("world_ban");
    const action = new TextParser("buttonClicked|world_ban\nnetID|3");
    await dialogs.get("popup")!(stranger.player, action);
    expect(world.isPlayerBanned(3)).toBe(false);
    await dialogs.get("popup")!(admin.player, action);
    expect(world.isPlayerBanned(3)).toBe(true);
    await executeCommand(admin.player, "unbanall");
    expect(world.isPlayerBanned(3)).toBe(false);
  });

  test("staff wrench and /gameban open a required reason and duration form", async () => {
    const world = worldFixture();
    const moderator = makePlayer(5, world, PLAYER_ROLE.MODERATOR);
    const target = makePlayer(3, world);
    const stranger = makePlayer(4, world);

    expect(otherProfileDialog(target.player, moderator.player)).toContain("staff_game_ban");
    expect(otherProfileDialog(target.player, stranger.player)).not.toContain("staff_game_ban");
    await dialogs.get("popup")!(moderator.player, new TextParser("buttonClicked|staff_game_ban\nnetID|3"));
    expect(moderator.dialogsSent[0]).toContain("gameban_form");
    expect(moderator.dialogsSent[0]).toContain("gameban_duration");
    expect(moderator.dialogsSent[0]).toContain("gameban_reason");
  });

  test("forged staff mute button cannot be used by a non-moderator", async () => {
    const world = worldFixture();
    const admin = makePlayer(2, world);
    const target = makePlayer(3, world);
    await dialogs.get("popup")!(admin.player, new TextParser("buttonClicked|staff_mute\nnetID|3"));
    expect(admin.messages.some((message) => message.includes("permission"))).toBe(true);
    expect(target.player.muteUntil).toBe(0);
  });

  test("staff wrench mute works for a lower role but not an equal role", async () => {
    const world = worldFixture();
    const mod = makePlayer(5, world, PLAYER_ROLE.MODERATOR);
    const target = makePlayer(3, world);
    await dialogs.get("popup")!(mod.player, new TextParser("buttonClicked|staff_mute\nnetID|3"));
    expect(target.player.muteUntil).toBeGreaterThan(Date.now());
    const otherMod = makePlayer(6, world, PLAYER_ROLE.MODERATOR);
    const secondMod = makePlayer(7, world, PLAYER_ROLE.MODERATOR);
    await executeCommand(secondMod.player, "mute #6 10m");
    expect(otherMod.player.muteUntil).toBe(0);
  });
});
