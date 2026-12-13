export const LEGENDARY_START_COST = 50_000;
export const LEGENDARY_SWITCH_COST = 10_000;

export type LegendaryMetric = "blocks" | "seeds" | "gems";
export type LegendaryRequirement = Partial<Record<LegendaryMetric, number>>;
export interface LegendaryPath {
  name: string;
  reward: number | null;
  quests: LegendaryRequirement[];
}
export interface LegendaryProgress {
  stage: number;
  blocks: number;
  seeds: number;
  gems: number;
  claimed: boolean;
  rewarded?: boolean;
}
export interface LegendaryState {
  active: number | null;
  paths: LegendaryProgress[];
}

/** Each quest starts with fresh counters; completed quests are not credited again. */
export const LEGENDARY_PATHS: LegendaryPath[] = [
  { name: "Legendbot-009", reward: 1780, quests: [
    { blocks: 5000 }, { seeds: 3500 }, { gems: 15000 }, { blocks: 12000 }, { seeds: 8000 },
    { gems: 35000 }, { blocks: 25000 }, { seeds: 18000 }, { gems: 75000 }, { blocks: 50000, seeds: 25000 },
  ] },
  { name: "Dragon of Legend", reward: 1782, quests: [
    { seeds: 4000 }, { blocks: 6000 }, { gems: 20000 }, { seeds: 10000 }, { blocks: 15000 },
    { gems: 40000 }, { seeds: 22000 }, { blocks: 30000 }, { gems: 85000 }, { seeds: 40000, gems: 100000 },
  ] },
  { name: "Legendary Wings", reward: 1784, quests: [
    { gems: 25000 }, { blocks: 7500 }, { seeds: 6000 }, { gems: 50000 }, { blocks: 18000 },
    { seeds: 14000 }, { gems: 90000 }, { blocks: 35000 }, { seeds: 28000 }, { gems: 150000, blocks: 40000 },
  ] },
  { name: "Legendary Katana", reward: 2592, quests: [
    { blocks: 8000 }, { gems: 20000 }, { seeds: 5000 }, { blocks: 20000 }, { gems: 45000 },
    { seeds: 12000 }, { blocks: 40000 }, { gems: 80000 }, { seeds: 25000 }, { blocks: 75000, gems: 100000 },
  ] },
  { name: "Legendary Dragon Knight's Wings", reward: 7734, quests: [
    { blocks: 10000, seeds: 5000 }, { gems: 35000 }, { blocks: 22000, seeds: 12000 }, { gems: 70000 },
    { blocks: 35000, seeds: 20000 }, { gems: 110000 }, { blocks: 50000, seeds: 30000 }, { gems: 160000 },
    { blocks: 70000, seeds: 45000 }, { gems: 250000, blocks: 80000, seeds: 50000 },
  ] },
  { name: "Legendary Title", reward: null, quests: [
    { gems: 30000 }, { blocks: 10000 }, { seeds: 8000 }, { gems: 65000 }, { blocks: 25000 },
    { seeds: 18000 }, { gems: 120000 }, { blocks: 45000 }, { seeds: 35000 }, { gems: 200000, blocks: 60000, seeds: 40000 },
  ] },
];

/** Creates independent progress for every legendary reward. */
export function newLegendaryState(): LegendaryState {
  return { active: null, paths: LEGENDARY_PATHS.map(() => ({ stage: 0, blocks: 0, seeds: 0, gems: 0, claimed: false })) };
}

/** Restores and validates saved progress without trusting malformed stored data. */
export function loadLegendaryState(raw: unknown): LegendaryState {
  const result = newLegendaryState();
  if (!raw || typeof raw !== "object") return result;
  const data = raw as Partial<LegendaryState>;
  if (Number.isInteger(data.active) && data.active! >= 0 && data.active! < LEGENDARY_PATHS.length) result.active = data.active!;
  if (!Array.isArray(data.paths)) return result;
  for (let i = 0; i < LEGENDARY_PATHS.length; i++) {
    const saved = data.paths[i];
    const progress = result.paths[i]!;
    if (!saved || typeof saved !== "object") continue;
    progress.stage = Number.isInteger(saved.stage) ? Math.max(0, Math.min(10, saved.stage)) : 0;
    progress.claimed = progress.stage === 10 && saved.claimed === true;
    if (saved.rewarded === true || progress.claimed) progress.rewarded = true;
    const requirement = LEGENDARY_PATHS[i]!.quests[progress.stage];
    for (const metric of ["blocks", "seeds", "gems"] as const) {
      const value = saved[metric];
      progress[metric] = Number.isSafeInteger(value) && value >= 0 ? Math.min(value, requirement?.[metric] ?? 0) : 0;
    }
  }
  return result;
}

/** Credits only the currently selected path and current quest. */
export function creditLegendary(state: LegendaryState, metric: LegendaryMetric, amount: number): number {
  if (!Number.isSafeInteger(amount) || amount <= 0 || state.active === null) return 0;
  const path = LEGENDARY_PATHS[state.active];
  const progress = state.paths[state.active];
  const requirement = path?.quests[progress?.stage ?? -1];
  if (!progress || !requirement) return 0;
  const accepted = Math.min(amount, Math.max(0, (requirement[metric] ?? 0) - progress[metric]));
  if (!accepted) return 0;
  progress[metric] += accepted;
  if ((["blocks", "seeds", "gems"] as const).every((key) => progress[key] >= (requirement[key] ?? 0))) {
    progress.stage++;
    progress.blocks = progress.seeds = progress.gems = 0;
  }
  return accepted;
}
