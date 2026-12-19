import { serverConfig } from "../../configs/server-config";
import { BlockFlags } from "../world/constants";
import { getItem } from "./item-utils";

const restrictedItems: ReadonlySet<number> = new Set([
  14440, 12334, 13034, 4958, 13808, 1138, 2488, 1398, 1468, 18,
  2142, 1228, 8016, 2140, 13788, 1024, 13358, 14728, 12142, 3308,
  1784, 3310, 13224, 5640, 13558, 4398, 3306, 11428, 13506, 1928,
  9698, 1926, 1922, 1924, 1930, 4396, 7626, 1466, 2138, 11408,
  32, 1932,
]);

/** Whether an item is untradeable under built-in, item.dat, or server config rules. */
export function isRestrictedItem(itemId: number): boolean {
  if (!Number.isSafeInteger(itemId) || itemId <= 0) return true;
  const configured = serverConfig.game.item_rules?.untradeable_item_ids ?? [];
  const itemFlags = getItem(itemId)?.flags ?? 0;
  return restrictedItems.has(itemId) || configured.includes(itemId) || (itemFlags & BlockFlags.UNTRADEABLE) !== 0;
}

/** Whether an item cannot be manually dropped by a player. */
export function isDropBlockedItem(itemId: number): boolean {
  return isRestrictedItem(itemId) || (serverConfig.game.item_rules?.undroppable_item_ids ?? []).includes(itemId);
}

/** Server-side item-stack limit for player trades. */
export function getMaxTradeAmount(): number {
  const configured = serverConfig.game.item_rules?.max_trade_amount;
  return Number.isSafeInteger(configured) ? Math.min(200, Math.max(1, configured!)) : 200;
}

/** Server-side vending price cap in world locks. */
export function getMaxVendingPrice(): number {
  const configured = serverConfig.game.item_rules?.max_vending_price;
  return Number.isSafeInteger(configured) ? Math.min(1_000_000, Math.max(1, configured!)) : 20_000;
}
