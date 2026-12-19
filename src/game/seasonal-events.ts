import { PLAYER_ROLE } from "../constants";
import { serverConfig, type SeasonalEventId } from "../configs/server-config";
import type { Player } from "./player";
import { registerCommand } from "./commands/registry";

/** The event switches supported by the legacy server's event configuration. */
export const SEASONAL_EVENT_LABELS: Readonly<Record<SeasonalEventId, string>> = {
  harvest: "Harvest",
  farming: "Farming",
  growganoth: "Growganoth",
  valentine: "Valentine",
  summer: "Summer",
  carnival: "Carnival",
  winterfest: "Winterfest",
  cinco_de_mayo: "Cinco de Mayo",
  atlantis: "Atlantis",
  lunar: "Lunar New Year",
  super_pineapple: "Super Pineapple",
  surgery_day: "Surgery Day",
  geiger_day: "Geiger Day",
};

/** Whether a named seasonal event is enabled in `configs/server.toml`. */
export function isSeasonalEventActive(event: SeasonalEventId): boolean {
  return serverConfig.game.active_events?.includes(event) ?? false;
}

/** Active events in the stable legacy config order. */
export function getActiveSeasonalEvents(): SeasonalEventId[] {
  const active = new Set(serverConfig.game.active_events ?? []);
  return (Object.keys(SEASONAL_EVENT_LABELS) as SeasonalEventId[]).filter((event) => active.has(event));
}

/** Current multiplier for the supported seasonal reward hooks. */
export function getSeasonalRewardMultiplier(category: "harvest" | "geiger" | "surgery"): number {
  if (category === "harvest" && (isSeasonalEventActive("harvest") || isSeasonalEventActive("farming"))) return 2;
  if (category === "geiger" && isSeasonalEventActive("geiger_day")) return 2;
  if (category === "surgery" && isSeasonalEventActive("surgery_day")) return 2;
  return 1;
}

registerCommand({
  name: "events",
  description: "List or toggle legacy seasonal events for this server run.",
  usage: "/events [set <event> on|off]",
  role: PLAYER_ROLE.DEVELOPER,
  cooldown: 2,
  execute(player: Player, args) {
    const [subcommand, rawEvent, rawState] = args;
    if (!subcommand) {
      const active = getActiveSeasonalEvents();
      const labels = active.length ? active.map((event) => SEASONAL_EVENT_LABELS[event]).join(", ") : "none";
      player.variants.sendOnConsoleMessage(`Active seasonal events: ${labels}. Use /events set <event> on|off.`);
      return;
    }
    if (subcommand.toLowerCase() !== "set" || !rawEvent || !rawState) {
      player.variants.sendOnConsoleMessage("`4Usage: /events set <event> on|off``");
      return;
    }
    const event = rawEvent.toLowerCase() as SeasonalEventId;
    if (!Object.prototype.hasOwnProperty.call(SEASONAL_EVENT_LABELS, event)) {
      player.variants.sendOnConsoleMessage("`4Unknown event. Use /events to list active events and configure IDs in server.toml.``");
      return;
    }
    const state = rawState.toLowerCase();
    if (state !== "on" && state !== "off") {
      player.variants.sendOnConsoleMessage("`4State must be on or off.``");
      return;
    }
    const active = new Set(serverConfig.game.active_events ?? []);
    if (state === "on") active.add(event);
    else active.delete(event);
    serverConfig.game.active_events = [...active];
    player.variants.sendOnConsoleMessage(`\`2${SEASONAL_EVENT_LABELS[event]} ${state}. This change lasts until restart; set active_events in configs/server.toml to keep it.\`\``);
  },
});
