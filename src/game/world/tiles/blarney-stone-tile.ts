import { getItem } from "../../item/item-utils";
import type { Player } from "../../player";
import { Variant } from "../../packets/variants";
import { BlockFlags, LockPermission } from "../constants";
import { Tile } from "../tile";

const BLARNEY_REWARDS: readonly number[] = [
  540, 1514, 1544, 260, 1546, 2400, 2404, 2406, 2414, 2416, 2464, 3428,
  3426, 4532, 4528, 4526, 4520, 5740, 5734, 7982, 7992, 7994, 7980,
  7998, 7984, 7988, 9416, 9424, 10704, 10680, 10670, 10676, 542,
];

/** Legacy Blarney Stone: one account-bound reward bundle every two days. */
export class BlarneyStoneTile extends Tile {
  public override async onPunch(player: Player): Promise<boolean> {
    const item = this.item;
    if (!item) return false;
    const allowed = player.isDeveloper
      || (await this.world.hasTilePermission(player, this.data, LockPermission.BREAK))
      || ((item.flags ?? 0) & BlockFlags.PUBLIC) !== 0;
    if (!allowed) {
      await this.onPunchFail(player);
      return false;
    }

    if (player.quests.blarneyNextAt > Date.now()) {
      const days = Math.ceil((player.quests.blarneyNextAt - Date.now()) / 86_400_000);
      player.sendTextBubble(`The Blarney Stone has already blessed you. Return in ${days} day${days === 1 ? "" : "s"}.`, true);
      return false;
    }

    const eligibleRewards = BLARNEY_REWARDS.filter((id) => getItem(id));
    const prizeId = eligibleRewards[Math.floor(Math.random() * eligibleRewards.length)] ?? 1510;
    if (!player.quests.claimBlarneyStone()) return false;

    for (const id of [1510, prizeId]) {
      const added = player.addItemInven(id, 1);
      if (added < 1) this.world.drop(player, this.data.x * 32 + 16, this.data.y * 32 + 16, id, 1 - added, { tree: true });
    }

    const prizeName = getItem(prizeId)?.name ?? `item ${prizeId}`;
    const message = `\`5${player.formattedName} kissed the Blarney Stone and received ${getItem(1510)?.name ?? "a lucky charm"} and ${prizeName}.\``;
    player.sendTextBubble(message, true);
    this.world.broadcastVariant(Variant.from("OnConsoleMessage", message), player.id);
    player.variants.sendOnConsoleMessage(message);
    return true;
  }
}
