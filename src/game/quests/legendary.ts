export const LEGENDARY_START_COST = 50_000;
export const LEGENDARY_SWITCH_COST = 10_000;

export type QuestObjectiveKind =
  | "deliver"
  | "break_blocks"
  | "plant_rarity"
  | "growtokens"
  | "earn_xp"
  | "deliver_gems"
  | "earn_gems"
  | "break_rarity"
  | "surgeries"
  | "providers"
  | "harvest_rarity"
  | "villains"
  | "geiger"
  | "fish_training"
  | "fish_weight"
  | "star_voyages"
  | "star_tool_uses"
  | "build_blocks"
  | "build_rarity"
  | "plant_trees"
  | "harvest_trees"
  | "splice_trees"
  | "cook_count"
  | "cook_quality"
  | "splice_rarity"
  | "plant_trees_high_rarity"
  | "harvest_trees_high_rarity"
  | "build_specific"
  | "plant_specific"
  | "cook_specific"
  | "pay_gems";

export interface QuestObjective {
  kind: QuestObjectiveKind;
  target: number;
  itemName?: string;
  itemAliases?: string[];
  description: string;
}

export interface LegendaryPath {
  name: string;
  reward: number | null;
  rewardName: string;
  quests: QuestObjective[];
}

export interface LegendaryProgress {
  stage: number;
  value: number;
  claimed: boolean;
  rewarded?: boolean;
}

export interface LegendaryState {
  version: 2;
  active: number | null;
  paths: LegendaryProgress[];
}

const deliver = (itemName: string, target: number, itemAliases?: string[]): QuestObjective => ({ kind: "deliver", target, itemName, ...(itemAliases?.length ? { itemAliases } : {}), description: `Deliver ${target.toLocaleString()} ${itemName}` });
const task = (kind: QuestObjectiveKind, target: number, description: string): QuestObjective => ({ kind, target, description });
const blocks = (target: number) => task("break_blocks", target, `Break ${target.toLocaleString()} blocks`);
const plant = (target: number) => task("plant_rarity", target, `Plant seeds totaling ${target.toLocaleString()} rarity`);
const tokens = () => deliver("Growtokens", 10);
const xp = (target: number) => task("earn_xp", target, `Earn ${target.toLocaleString()} XP`);
const gems = (target: number) => task("deliver_gems", target, `Deliver ${target.toLocaleString()} Gems to the Wizard`);
const blockRarity = (target: number) => task("break_rarity", target, `Break blocks totaling ${target.toLocaleString()} rarity`);
const surgeries = (target: number) => task("surgeries", target, `Complete ${target.toLocaleString()} successful surgeries`);
const providers = (target: number) => task("providers", target, `Collect from ${target.toLocaleString()} providers`);
const fruit = (target: number) => task("harvest_rarity", target, `Collect ${target.toLocaleString()} rarity worth of fruit from trees`);
const villains = (target: number) => task("villains", target, `Defeat ${target.toLocaleString()} villains`);
const geiger = (target: number) => task("geiger", target, `Find ${target.toLocaleString()} radioactive items with a Geiger Counter`);
const trainFish = (target: number) => task("fish_training", target, `Train ${target.toLocaleString()} fish`);
const voyage = (target: number) => task("star_voyages", target, `Complete ${target.toLocaleString()} Star Voyages`);

/** The nine Legendary Wizard journeys supplied for this server. */
export const LEGENDARY_PATHS: LegendaryPath[] = [
  { name: "Quest For Honor", rewardName: "Legendary Title", reward: null, quests: [
    deliver("Sand", 500), blocks(5000), deliver("Display Box", 100), plant(50000), tokens(), deliver("Diaper", 5), xp(10000), deliver("Tombstone", 200), gems(25000), blockRarity(100000), surgeries(100), providers(1000), deliver("Heart Crystal", 10, ["Golden Heart Crystal"]), fruit(100000), deliver("Trophy", 1, ["Ultra Trophy 3000", "Ultra Trophy 3001"]), deliver("Rainbow Wings", 2), deliver("Birth Certificate", 1),
  ] },
  { name: "Quest For Fire", rewardName: "Dragon of Legend", reward: 1782, quests: [
    deliver("Lava", 500), blocks(5000), deliver("Dragon Gate", 100), plant(50000), tokens(), deliver("Dragon Hand", 2), xp(10000), deliver("Dragon Tail", 200), gems(25000), blockRarity(100000), surgeries(100), providers(1000), deliver("Fiesta Dragon", 1), fruit(100000), deliver("Gold Trophy 3000", 1, ["Ultra Trophy 3000"] ), deliver("Ice Dragon Hand", 1), deliver("Rocket Thruster", 150), deliver("Devil Wings", 1),
  ] },
  { name: "Quest Of Steel", rewardName: "Legendbot-009", reward: 1780, quests: [
    deliver("Chemical G", 500), blocks(5000), deliver("Robot Wants Dubstep", 100), plant(50000), tokens(), deliver("Edison Zoomster", 1), xp(10000), deliver("High Tech Block", 200), gems(25000), blockRarity(100000), surgeries(100), providers(1000), deliver("Bride Of Reanimator Remote", 1), fruit(100000), deliver("Steam Tube", 100), deliver("Kerjigger", 1), deliver("Doohickey", 1), deliver("Thingamabob", 1),
  ] },
  { name: "Quest Of The Heavens", rewardName: "Legendary Wings", reward: 1784, quests: [
    deliver("Cloud", 250), blocks(5000), deliver("Fairy Wings", 100), plant(50000), tokens(), deliver("Bubble Wings", 1), xp(10000), deliver("Crimson Eagle Wings", 150), gems(25000), blockRarity(100000), surgeries(100), providers(1000), deliver("Rainbow Wings", 5), fruit(100000), deliver("Angel Wings", 5), deliver("Ripper Wings", 20), deliver("Angel Of Mercy Wings", 10), deliver("Parrot Wings", 10),
  ] },
  { name: "Quest For The Blade", rewardName: "Legendary Katana", reward: 2592, quests: [
    deliver("Iron Bar", 250), blocks(5000), deliver("Golden Sword", 100), plant(50000), tokens(), deliver("Heavenly Scythe", 1), xp(10000), deliver("Headsman's Axe", 150), gems(25000), blockRarity(100000), villains(100), geiger(100), deliver("Flamesaber", 5), fruit(100000), deliver("Apple", 50), deliver("Much-Too-Small Yellow Shirt", 2), deliver("Flame Scythe", 5), deliver("Crystal Glaive", 5),
  ] },
  { name: "Quest For Candour", rewardName: "Whip of Truth", reward: 6026, quests: [
    deliver("Secret Of Growtopia", 500), blocks(10000), deliver("Mind-Ghost-In-A-Jar", 200), plant(100000), tokens(), deliver("Super Squirt Gun Jetpack", 2), xp(20000), deliver("Soul Stone", 1), gems(35000), blockRarity(200000), villains(100), trainFish(20), deliver("Celestial Lance", 1), fruit(200000), deliver("Mini-You", 5), deliver("Golden Talaria", 1), deliver("Ancestral Totem of Wisdom", 1),
  ] },
  { name: "Quest For The Sky", rewardName: "Legendary Dragon Knight's Wings", reward: 7734, quests: [
    deliver("Obsidian", 500), blocks(10000), deliver("Knight Helmet", 200), plant(100000), tokens(), deliver("Blanket Cape", 2), xp(20000), deliver("Blazing Electro Wings", 150), gems(35000), blockRarity(200000), surgeries(100), trainFish(10), deliver("Autumn Wings", 2), fruit(200000), deliver("Dragon Statue", 10, ["Golden Dragon Statue", "Silver Dragon Statue", "Jade Dragon Statue"]), deliver("Chaos Dragon", 1), deliver("Dragon Wings", 2), deliver("Dragon Knight's Chestplate", 2),
  ] },
  { name: "Quest Of The Owl", rewardName: "Legendary Owl", reward: 11142, quests: [
    deliver("Clouds Wallpaper", 500), blocks(10000), deliver("Owl Mask", 10), plant(100000), tokens(), deliver("Alaskan King Crab Crown", 10), xp(20000), deliver("Sun Shooter Bow", 2), gems(25000), blockRarity(200000), villains(100), trainFish(10), deliver("Silk Scarf", 5), fruit(200000), deliver("Leopard Tail", 10), deliver("Ultraviolet Aura", 1), deliver("Shepherd's Crook", 5), deliver("Soul Aura", 1),
  ] },
  { name: "Quest Of The Mech", rewardName: "Legendary Destroyer", reward: 11140, quests: [
    deliver("Dwarven Background", 500), blocks(10000), deliver("Lost Startopian Helmet", 30), plant(100000), tokens(), deliver("Monster Truck", 3), xp(20000), deliver("Matrix Aura", 2), gems(25000), blockRarity(200000), voyage(100), providers(1000), deliver("Digger's Spade", 1), fruit(200000), deliver("Ambu-Lance", 2, ["Ambulance"]), deliver("Mining Mech", 1), deliver("Fireproof Suit", 10), deliver("Lava Cape", 1),
  ] },
];

/** Creates independent progress for every legendary reward. */
export function newLegendaryState(): LegendaryState {
  return { version: 2, active: null, paths: LEGENDARY_PATHS.map(() => ({ stage: 0, value: 0, claimed: false })) };
}

/** Restores the new quest structure while retaining old claimed rewards safely. */
export function loadLegendaryState(raw: unknown): LegendaryState {
  const result = newLegendaryState();
  if (!raw || typeof raw !== "object") return result;
  const data = raw as Partial<LegendaryState> & { paths?: Array<Partial<LegendaryProgress> & { blocks?: number; seeds?: number; gems?: number }> };
  const oldToNew = [2, 1, 3, 4, 6, 0];
  const hasCurrentVersion = data.version === 2;
  const legacyHasNinePaths = Array.isArray(data.paths) && data.paths.length === LEGENDARY_PATHS.length;
  if (Array.isArray(data.paths)) {
    data.paths.forEach((saved, oldIndex) => {
      if (!saved) return;
      const index = hasCurrentVersion || legacyHasNinePaths ? oldIndex : oldToNew[oldIndex];
      if (index === undefined) return;
      const progress = result.paths[index];
      if (!progress) return;
      progress.claimed = saved.claimed === true;
      if (saved.rewarded === true || progress.claimed) progress.rewarded = true;
      if (hasCurrentVersion) {
        const length = LEGENDARY_PATHS[index]!.quests.length;
        progress.stage = Number.isInteger(saved.stage) ? Math.max(0, Math.min(length, saved.stage!)) : 0;
        const target = LEGENDARY_PATHS[index]!.quests[progress.stage]?.target ?? 0;
        progress.value = Number.isSafeInteger(saved.value) && saved.value! >= 0 ? Math.min(saved.value!, target) : 0;
      }
    });
  }
  const active = data.active;
  if (Number.isInteger(active) && active! >= 0) {
    const mapped = hasCurrentVersion || legacyHasNinePaths ? active! : oldToNew[active!];
    if (mapped !== undefined && mapped < LEGENDARY_PATHS.length) result.active = mapped;
  }
  return result;
}

/** Credits one objective on the active Legendary path and advances completed steps. */
function normalizeItemName(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/es$/, "").replace(/s$/, "");
}

export function matchesQuestItemName(objective: QuestObjective, actualName: string): boolean {
  const acceptedNames = [objective.itemName, ...(objective.itemAliases ?? [])].filter((name): name is string => Boolean(name));
  return acceptedNames.some((name) => normalizeItemName(name) === normalizeItemName(actualName));
}

export function creditLegendary(state: LegendaryState, kind: QuestObjectiveKind, amount: number, itemName?: string): number {
  if (!Number.isSafeInteger(amount) || amount <= 0 || state.active === null) return 0;
  const progress = state.paths[state.active];
  const objective = LEGENDARY_PATHS[state.active]?.quests[progress?.stage ?? -1];
  if (!progress || !objective || objective.kind !== kind) return 0;
  if (objective.itemName && (!itemName || !matchesQuestItemName(objective, itemName))) return 0;
  const accepted = Math.min(amount, Math.max(0, objective.target - progress.value));
  if (!accepted) return 0;
  progress.value += accepted;
  if (progress.value >= objective.target) {
    progress.stage++;
    progress.value = 0;
  }
  return accepted;
}
