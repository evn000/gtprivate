const restrictedItems: ReadonlySet<number> = new Set([
  14440, 12334, 13034, 4958, 13808, 1138, 2488, 1398, 1468, 18,
  2142, 1228, 8016, 2140, 13788, 1024, 13358, 14728, 12142, 3308,
  1784, 3310, 13224, 5640, 13558, 4398, 3306, 11428, 13506, 1928,
  9698, 1926, 1922, 1924, 1930, 4396, 7626, 1466, 2138, 11408,
  32, 1932, 1424,
]);

/** Whether an item is bound to its current owner and cannot be traded or dropped. */
export function isRestrictedItem(itemId: number): boolean {
  return restrictedItems.has(itemId);
}
