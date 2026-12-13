import { expect, test } from "bun:test";
import { PlayerDB } from "../src/database/services/player-db";
import { Player } from "../src/game/player";

test("overlapping saves for a player are written in order", async () => {
  const original = PlayerDB.updateById;
  const writes: Array<{ amount: number; finish: () => void }> = [];
  PlayerDB.updateById = async (_id, data) => {
    const inventory = JSON.parse(new TextDecoder().decode(data.inventory as Uint8Array));
    const amount = inventory.items.find(([id]: number[]) => id === 242)[1];
    await new Promise<void>((resolve) => writes.push({ amount, finish: resolve }));
  };
  try {
    const player = new Player({ id: 1 } as never, "test", 0);
    (player as unknown as { recordLoaded: boolean }).recordLoaded = true;
    player.playerId = 1;
    player.inventory.items.set(242, 10);
    expect(player.canCommitInventoryExchange).toBe(true);
    const first = player.saveToDatabase();
    expect(player.canCommitInventoryExchange).toBe(false);
    await Promise.resolve();
    expect(writes.map((write) => write.amount)).toEqual([10]);
    player.inventory.items.set(242, 5);
    const second = player.saveToDatabase();
    await Promise.resolve();
    expect(writes).toHaveLength(1);
    writes[0]!.finish();
    await first;
    await Promise.resolve();
    expect(writes.map((write) => write.amount)).toEqual([10, 5]);
    writes[1]!.finish();
    await second;
    expect(player.canCommitInventoryExchange).toBe(true);
  } finally {
    PlayerDB.updateById = original;
  }
});
