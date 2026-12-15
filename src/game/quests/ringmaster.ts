import type { QuestObjective, QuestObjectiveKind } from "./legendary";

export const RINGMASTER_ITEM_ID = 1900;
export const GOLDEN_TICKET_ID = 1898;
export const RINGMASTER_START_TICKETS = 10;
export const RINGMASTER_QUEST_COUNT = 10;

export interface RingmasterState {
  active: boolean;
  stage: number;
  value: number;
  tasks: QuestObjective[];
  rewarded: boolean;
  rewardId: number | null;
}

const objective = (kind: QuestObjectiveKind, target: number, description: string): QuestObjective => ({ kind, target, description });

const TASK_TEMPLATES: readonly (() => QuestObjective)[] = [
  () => objective("harvest_rarity", 5_000 + Math.floor(Math.random() * 15_001), "Harvest trees totaling a set amount of rarity"),
  () => objective("break_rarity", 5_000 + Math.floor(Math.random() * 15_001), "Break blocks totaling a set amount of rarity"),
  () => objective("break_blocks", 500 + Math.floor(Math.random() * 4_501), "Break a set number of blocks"),
  () => objective("earn_gems", 5_000 + Math.floor(Math.random() * 45_001), "Earn a target number of Gems"),
  () => objective("pay_gems", 2_000 + Math.floor(Math.random() * 23_001), "Pay the Ringmaster a requested amount of Gems"),
  () => objective("earn_xp", 5_000 + Math.floor(Math.random() * 20_001), "Gain a set amount of XP"),
  () => objective("surgeries", 3 + Math.floor(Math.random() * 8), "Complete a target number of successful surgeries"),
  () => objective("providers", 50 + Math.floor(Math.random() * 201), "Collect from a set number of providers"),
  () => objective("growtokens", 5 + Math.floor(Math.random() * 26), "Earn a set number of Growtokens"),
  () => objective("geiger", 10 + Math.floor(Math.random() * 41), "Find radioactive items using a Geiger Counter"),
  () => objective("fish_weight", 100 + Math.floor(Math.random() * 901), "Catch fish totaling the requested weight in LBS"),
];

export const RING_REWARD_IDS: readonly number[] = [1874, 1876, 1904, 1986, 1996, 2970, 3174, 6028, 6846, 8962, 11094];

export function newRingmasterState(): RingmasterState {
  return { active: false, stage: 0, value: 0, tasks: [], rewarded: false, rewardId: null };
}

export function createRingmasterState(random: () => number = Math.random): RingmasterState {
  const tasks = Array.from({ length: RINGMASTER_QUEST_COUNT }, () => {
    const task = TASK_TEMPLATES[Math.floor(random() * TASK_TEMPLATES.length)]!();
    return { ...task };
  });
  return { active: true, stage: 0, value: 0, tasks, rewarded: false, rewardId: null };
}

export function loadRingmasterState(raw: unknown): RingmasterState {
  const state = newRingmasterState();
  if (!raw || typeof raw !== "object") return state;
  const saved = raw as Partial<RingmasterState>;
  if (saved.active !== true || !Array.isArray(saved.tasks) || saved.tasks.length !== RINGMASTER_QUEST_COUNT) return state;
  const allowed = new Set<QuestObjectiveKind>(["harvest_rarity", "break_rarity", "break_blocks", "earn_gems", "pay_gems", "earn_xp", "surgeries", "providers", "growtokens", "geiger", "fish_weight"]);
  const tasks = saved.tasks.filter((task): task is QuestObjective => Boolean(task && allowed.has(task.kind) && Number.isSafeInteger(task.target) && task.target > 0 && typeof task.description === "string"));
  if (tasks.length !== RINGMASTER_QUEST_COUNT) return state;
  state.active = true;
  state.tasks = tasks;
  state.stage = Number.isInteger(saved.stage) ? Math.max(0, Math.min(RINGMASTER_QUEST_COUNT, saved.stage!)) : 0;
  const target = state.tasks[state.stage]?.target ?? 0;
  state.value = Number.isSafeInteger(saved.value) && saved.value! >= 0 ? Math.min(saved.value!, target) : 0;
  state.rewarded = saved.rewarded === true;
  state.rewardId = Number.isInteger(saved.rewardId) && saved.rewardId! > 0 ? saved.rewardId! : null;
  return state;
}

export function creditRingmaster(state: RingmasterState, kind: QuestObjectiveKind, amount: number): number {
  if (!state.active || !Number.isSafeInteger(amount) || amount <= 0) return 0;
  const current = state.tasks[state.stage];
  if (!current || current.kind !== kind) return 0;
  const accepted = Math.min(amount, Math.max(0, current.target - state.value));
  state.value += accepted;
  return accepted;
}
