import { Variant } from "./packets/variants";
import { getItem } from "./item/item-utils";
import { items } from "./item/item-info";
import type { Player } from "./player";
import type { World } from "./world/world";

export const SERVER_EVENTS = {
  summerfest: { label: "SummerFest", rewardNames: ["Summer Surprise", "Embers"], chance: 0.12 },
  harvest: {
    label: "Harvest Festival",
    rewardNames: ["Balance Mooncake", "Harmony Mooncake", "Longevity Mooncake", "Peace Mooncake", "Prosperity Mooncake", "Purity Mooncake", "Unity Mooncake"],
    chance: 0.04,
  },
  halloween: { label: "Halloween / Growganoth", rewardNames: [], chance: 0 },
  carnival: { label: "Carnival", rewardNames: [], chance: 0 },
  winterfest: { label: "WinterFest", rewardNames: [], chance: 0 },
} as const;

export type ServerEventId = keyof typeof SERVER_EVENTS;
const activeEvents = new Set<ServerEventId>();

/** Returns whether a manually controlled server event is active. */
export function isEventActive(event: ServerEventId): boolean {
  return activeEvents.has(event);
}

/** Enables or disables an event and announces the change to all connected players. */
export function setEventActive(event: ServerEventId, active: boolean): boolean {
  const changed = active ? !activeEvents.has(event) : activeEvents.has(event);
  if (!changed) return false;
  if (active) activeEvents.add(event);
  else activeEvents.delete(event);
  const label = SERVER_EVENTS[event].label;
  const message = active ? `\`2${label} is now active!\`\`` : `\`4${label} has ended.\`\``;
  void import("./server/server-manager").then(({ serverManager }) => {
    if (serverManager.players.size === 0) return;
    serverManager.broadcast(Variant.from("OnConsoleMessage", message).parsePacket());
  });
  return true;
}

/** Rolls and drops an event item for the gameplay actions associated with these events. */
export function tryDropEventReward(event: "summerfest" | "harvest", player: Player, world: World, chance = SERVER_EVENTS[event].chance): boolean {
  if (!isEventActive(event) || !Number.isFinite(chance) || chance <= 0 || Math.random() >= chance) return false;
  const itemMap = items?.meta.items;
  if (!itemMap) return false;
  const candidates = SERVER_EVENTS[event].rewardNames
    .map((name) => [...itemMap.values()].find((item) => item.name?.toLowerCase() === name.toLowerCase())?.id)
    .filter((id): id is number => typeof id === "number" && id > 0 && Boolean(getItem(id)));
  if (!candidates.length) return false;
  const rewardId = candidates[Math.floor(Math.random() * candidates.length)]!;
  world.drop(player, player.state.x + 8, player.state.y + 8, rewardId, 1, { tree: true, noSimilar: true });
  return true;
}
