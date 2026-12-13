import { describe, expect, test } from "bun:test";
import { PlayerAuth } from "../src/game/player/auth";
import { AccountSessions } from "../src/game/server/account-sessions";
import { PlayerDB } from "../src/database/services/player-db";
import { Player } from "../src/game/player";

describe("account session safeguards", () => {
  test("allows one owner until the same owner releases it", () => {
    const accounts = new AccountSessions<object>();
    const first = {};
    const reconnect = {};
    expect(accounts.claim(1, first)).toBe(true);
    expect(accounts.claim(1, reconnect)).toBe(false);
    accounts.release(1, reconnect);
    expect(accounts.claim(1, reconnect)).toBe(false);
    accounts.release(1, first);
    expect(accounts.claim(1, reconnect)).toBe(true);
    expect(accounts.claim(0, {})).toBe(false);
  });

  test("rejects unauthenticated and forged transfers and accepts a valid token once", () => {
    const source = new PlayerAuth();
    source.metadata.tankIDName = "alice";
    const transfer = source.prepareTransfer({ playerId: 7, sourceServer: "a", targetServer: "b", sessionToken: "session" });
    const client = new PlayerAuth();
    client.metadata.tankIDName = "alice";
    expect(client.validateSubServerTransfer("0", "7", "b")).toBe(false);
    expect(client.validateSubServerTransfer(transfer.token, "8", "b")).toBe(false);
    expect(client.validateSubServerTransfer(transfer.token, "7", "a")).toBe(false);
    expect(client.validateSubServerTransfer(transfer.token, "7", "b")).toBe(true);
    expect(client.transferSession?.playerId).toBe(7);
    expect(new PlayerAuth().validateSubServerTransfer(transfer.token, "7", "b")).toBe(false);
  });

  test("propagates a failed save and permits an ordered retry", async () => {
    const original = PlayerDB.updateById;
    let calls = 0;
    PlayerDB.updateById = async () => {
      calls++;
      if (calls === 1) throw new Error("injected save failure");
    };
    try {
      const player = new Player({ id: 1 } as never, "test", 0);
      (player as unknown as { recordLoaded: boolean }).recordLoaded = true;
      player.playerId = 1;
      await expect(player.saveToDatabase()).rejects.toThrow("injected save failure");
      await expect(player.saveToDatabase()).resolves.toBeUndefined();
      expect(calls).toBe(2);
    } finally {
      PlayerDB.updateById = original;
    }
  });
});
