import { Variant } from "../packets/variants";
import { creditLegendary, LEGENDARY_START_COST, LEGENDARY_SWITCH_COST, loadLegendaryState, newLegendaryState, type QuestObjectiveKind, type LegendaryState } from "./legendary";
import { createRingmasterState, creditRingmaster, GOLDEN_TICKET_ID, loadRingmasterState, newRingmasterState, RINGMASTER_START_TICKETS, RING_REWARD_IDS, type RingmasterState } from "./ringmaster";
import { getItem } from "../item/item-utils";
import type { Player } from "../player";
import { MALADY_MOD_FORCING, ROLE_IDS, ROLE_ORDER, ROLES, roleXpRequirement, type RoleId } from "./constants";

/** Persisted role quest state: xp, level and claimed milestone levels. */
export interface RoleState {
  xp: number;
  lvl: number;
  /** Role levels whose reward was already claimed. */
  claimed: number[];
}

/** The whole persisted quest blob stored in `players.quest_data`. */
export interface Stuff4ToysProgress {
  donatedRarity: number;
  claimedMilestones: number[];
}

export interface ActiveRoleQuest {
  role: RoleId;
  kind: string;
  target: number;
  progress: number;
  description: string;
  itemId?: number;
  itemName?: string;
}

export interface RoleQuestState {
  day: number;
  startedToday: number;
  completedToday: number;
  active: ActiveRoleQuest | null;
}

export interface QuestState {
  v: number;
  stuff4toys: Stuff4ToysProgress;
  /** Day (yyyymmdd) the Crazy Jim delivery was last completed. */
  dd: number;
  /** Per-role points, level and claimed milestone rewards. */
  roles: Record<RoleId, RoleState>;
  /** One active Role Up quest and the player's daily free/paid quest counts. */
  roleQuest: RoleQuestState;
  /** Surgery skill 0..100, raises the tool roll chance. */
  surgerySkill: number;
  /** Successful surgeries on real patients. */
  surgeryDone: number;
  /** Successful non-Train-E surgeries completed since the Angel of Mercy challenge began. */
  postUpdateSurgeryDone: number;
  /** Successful Angelic Healings while wearing Angel of Mercy's Wings. */
  angelicHealings: number;
  angelWingsAwarded: boolean;
  /** null preserves legacy title behavior until the player edits Titles. */
  activeTitles: string[] | null;
  /** Persistent global game ban, stored in the existing quest JSON blob. */
  gameBan?: { reason: string; expiresAt: number; bannedBy: string };
  legendary: LegendaryState;
  ringmaster: RingmasterState;
}

/** Transient state of a patient lying in a hospital bed. */
export interface PatientState {
  /** Whether the player is currently lying in a hospital bed. */
  lying: boolean;
  /** Malady rolled for them, -1 when not assigned yet. */
  malady: number;
  /** Bed tile they are lying in. */
  bedX: number;
  bedY: number;
}

/** Transient surgery session of the surgeon (all vitals live here). */
export interface SurgerySession {
  /** Malady id (0-30) being treated. */
  malady: number;
  /** Database player id of the patient, 0 for robot surgery. */
  patientId: number;
  /** Patient name for messages. */
  patientName: string;
  /** Colored patient name for dialogs. */
  patientDisplay: string;
  /** World the surgery started in. */
  worldName: string;
  /** Diagnosis state. */
  sounded: boolean;
  labworked: boolean;
  fixed: boolean;
  fixable: boolean;
  flu: boolean;
  /** Vitals. */
  pulse: number;
  site: number;
  sleep: number;
  dirt: number;
  broken: number;
  shattered: number;
  incisions: number;
  bleeding: number;
  incneeded: number;
  heart: number;
  temp: number;
  fever: number;
  /** Malady texts. */
  pretext: string;
  fixtext: string;
  postext: string;
  scantext: string;
  surgeryName: string;
  /** Last tool result line, may contain a raw dialog fragment (reference quirk). */
  tooltext: string;
  /** "" while ongoing, "success" when cured, failure text otherwise. */
  endtext: string;
  /** Result of the last skill roll. */
  s: boolean;
  /** Whether antibiotics were applied while the fever was negative. */
  antibs: boolean;
}

const STUFF4TOYS_MILESTONES = [[100_000, 4292], [250_000, 4286], [500_000, 4288], [1_000_000, 10500]] as const;

function defaultRole(): RoleState {
  return { xp: 0, lvl: 0, claimed: [] };
}

function defaultState(): QuestState {
  const roles = {} as Record<RoleId, RoleState>;
  for (const id of ROLE_IDS) roles[id] = defaultRole();
  return { v: 5, dd: 0, roles, roleQuest: { day: 0, startedToday: 0, completedToday: 0, active: null }, surgerySkill: 0, surgeryDone: 0, postUpdateSurgeryDone: 0, angelicHealings: 0, angelWingsAwarded: false, activeTitles: null, stuff4toys: { donatedRarity: 0, claimedMilestones: [] }, legendary: newLegendaryState(), ringmaster: newRingmasterState() };
}

/** Today as a yyyymmdd integer, the identity of a "daily" quest. */
export function todayNumber(): number {
  const now = new Date();
  return now.getFullYear() * 10000 + (now.getMonth() + 1) * 100 + now.getDate();
}

/** Whether today is Sunday (reduced malpractice, rarer surgery loot). */
export function isSunday(): boolean {
  return new Date().getDay() === 0;
}

/**
 * Quest state of one player: the persisted blob (daily delivery, role
 * levels, surgery skill). Transient patient and surgery sessions live
 * directly on the Player class.
 */
export class QuestController {
  private state: QuestState = defaultState();

  constructor(private player: Player) {}

  /** Restores the persisted blob; invalid data keeps the defaults. */
  public load(raw: string | null | undefined): void {
    this.state = defaultState();
    if (!raw) return;
    try {
      const parsed = JSON.parse(raw) as Partial<QuestState>;
      if (parsed.stuff4toys && typeof parsed.stuff4toys === "object") {
        const donatedRarity = parsed.stuff4toys.donatedRarity;
        this.state.stuff4toys.donatedRarity = Number.isSafeInteger(donatedRarity) && donatedRarity! >= 0 ? donatedRarity! : 0;
        this.state.stuff4toys.claimedMilestones = Array.isArray(parsed.stuff4toys.claimedMilestones)
          ? parsed.stuff4toys.claimedMilestones.filter((milestone) => [100_000, 250_000, 500_000, 1_000_000].includes(milestone))
          : [];
      }
      this.state.legendary = loadLegendaryState(parsed.legendary);
      this.state.ringmaster = loadRingmasterState(parsed.ringmaster);
      if (typeof parsed.dd === "number") this.state.dd = parsed.dd;
      if (parsed.roleQuest && typeof parsed.roleQuest === "object") {
        const savedQuest = parsed.roleQuest as Partial<RoleQuestState>;
        this.state.roleQuest.day = Number.isSafeInteger(savedQuest.day) && savedQuest.day! >= 0 ? savedQuest.day! : 0;
        this.state.roleQuest.startedToday = Number.isSafeInteger(savedQuest.startedToday) && savedQuest.startedToday! >= 0 ? savedQuest.startedToday! : 0;
        this.state.roleQuest.completedToday = Number.isSafeInteger(savedQuest.completedToday) && savedQuest.completedToday! >= 0 ? savedQuest.completedToday! : 0;
        const active = savedQuest.active;
        if (active && ROLE_IDS.includes(active.role) && typeof active.kind === "string" && Number.isSafeInteger(active.target) && active.target > 0 && Number.isSafeInteger(active.progress) && active.progress >= 0 && typeof active.description === "string") {
          this.state.roleQuest.active = {
            role: active.role,
            kind: active.kind,
            target: active.target,
            progress: Math.min(active.progress, active.target),
            description: active.description.slice(0, 200),
            ...(Number.isSafeInteger(active.itemId) && active.itemId! > 0 ? { itemId: active.itemId } : {}),
            ...(typeof active.itemName === "string" ? { itemName: active.itemName.slice(0, 100) } : {}),
          };
        }
      }
      if (typeof parsed.surgerySkill === "number") this.state.surgerySkill = Math.min(Math.max(0, Math.floor(parsed.surgerySkill)), 100);
      if (typeof parsed.surgeryDone === "number") this.state.surgeryDone = Math.max(0, Math.floor(parsed.surgeryDone));
      if (typeof parsed.postUpdateSurgeryDone === "number") this.state.postUpdateSurgeryDone = Math.max(0, Math.floor(parsed.postUpdateSurgeryDone));
      if (typeof parsed.angelicHealings === "number") this.state.angelicHealings = Math.max(0, Math.floor(parsed.angelicHealings));
      this.state.angelWingsAwarded = parsed.angelWingsAwarded === true;
      if (Array.isArray(parsed.activeTitles)) this.state.activeTitles = [...new Set(parsed.activeTitles.filter((title) => title === "doctor" || title === "legend"))];
      if (parsed.gameBan && Number.isSafeInteger(parsed.gameBan.expiresAt) && typeof parsed.gameBan.reason === "string" && typeof parsed.gameBan.bannedBy === "string") {
        this.state.gameBan = { reason: parsed.gameBan.reason.slice(0, 200), expiresAt: parsed.gameBan.expiresAt, bannedBy: parsed.gameBan.bannedBy.slice(0, 24) };
      }
      if (parsed.roles && typeof parsed.roles === "object") {
        for (const id of ROLE_IDS) {
          const role = parsed.roles[id];
          if (!role || typeof role !== "object") continue;
          const current = this.state.roles[id];
          if (typeof role.xp === "number") current.xp = Math.max(0, Math.floor(role.xp));
          if (typeof role.lvl === "number") current.lvl = Math.min(10, Math.max(0, Math.floor(role.lvl) - (parsed.v === 5 ? 0 : 1)));
          if (Array.isArray(role.claimed)) current.claimed = role.claimed.filter((level) => Number.isInteger(level) && level > 0 && level <= 10);
        }
      }
    } catch {
      // a broken blob only loses the quest progress
    }
  }

  /** The persisted blob, null when everything is still default. */
  public serialize(): string | null {
    const fresh = defaultState();
    if (JSON.stringify(this.state) === JSON.stringify(fresh)) return null;
    return JSON.stringify(this.state);
  }

  public get legendary(): LegendaryState {
    return this.state.legendary;
  }

  public selectLegendary(index: number): "selected" | "current" | "insufficient" | "invalid" {
    if (!Number.isInteger(index) || index < 0 || index >= this.state.legendary.paths.length) return "invalid";
    if (this.state.legendary.active === index) return "current";
    const cost = this.state.legendary.active === null ? LEGENDARY_START_COST : LEGENDARY_SWITCH_COST;
    if (!Number.isSafeInteger(this.player.gems) || this.player.gems < cost) return "insufficient";
    const reset = (pathIndex: number) => {
      const progress = this.state.legendary.paths[pathIndex]!;
      const rewarded = progress.claimed || progress.rewarded === true;
      this.state.legendary.paths[pathIndex] = { stage: 0, value: 0, claimed: false, ...(rewarded ? { rewarded: true } : {}) };
    };
    if (this.state.legendary.active !== null) reset(this.state.legendary.active);
    reset(index);
    this.state.legendary.active = index;
    this.player.setGems(this.player.gems - cost);
    return "selected";
  }

  public recordProgress(kind: QuestObjectiveKind, amount = 1, itemId?: number): number {
    const legendary = creditLegendary(this.state.legendary, kind, amount);
    const ringmaster = creditRingmaster(this.state.ringmaster, kind, amount);
    const roleQuest = this.recordActiveRoleQuestProgress(kind, amount, itemId);
    if (legendary || ringmaster || roleQuest) this.player.scheduleInventorySave();
    return legendary + ringmaster;
  }

  private ensureRoleQuestDay(): void {
    const today = todayNumber();
    if (this.state.roleQuest.day === today) return;
    this.state.roleQuest.day = today;
    this.state.roleQuest.startedToday = 0;
    this.state.roleQuest.completedToday = 0;
    this.player.scheduleInventorySave();
  }

  public get roleQuestState(): RoleQuestState {
    this.ensureRoleQuestDay();
    return {
      ...this.state.roleQuest,
      active: this.state.roleQuest.active ? { ...this.state.roleQuest.active } : null,
    };
  }

  public get roleQuestStartCost(): number {
    this.ensureRoleQuestDay();
    const ordinal = Math.max(this.state.roleQuest.startedToday, this.state.roleQuest.completedToday);
    return ordinal === 0 ? 0 : 3_000 * ordinal * ordinal;
  }

  public startRoleQuest(role: RoleId, objective: Omit<ActiveRoleQuest, "role" | "progress">): "started" | "active" | "insufficient" | "invalid" {
    this.ensureRoleQuestDay();
    if (this.state.roleQuest.active) return "active";
    if (!ROLE_ORDER.includes(role) || !Number.isSafeInteger(objective.target) || objective.target <= 0 || !objective.kind || !objective.description) return "invalid";
    const cost = this.roleQuestStartCost;
    if (!Number.isSafeInteger(cost) || this.player.gems < cost) return "insufficient";
    if (cost > 0) this.player.setGems(this.player.gems - cost);
    this.state.roleQuest.startedToday++;
    this.state.roleQuest.active = { ...objective, role, progress: 0 };
    this.player.scheduleInventorySave();
    return "started";
  }

  private recordActiveRoleQuestProgress(kind: string, amount: number, itemId?: number): number {
    const active = this.state.roleQuest.active;
    if (!active || active.kind !== kind || !Number.isSafeInteger(amount) || amount <= 0) return 0;
    if (active.itemId !== undefined && active.itemId !== itemId) return 0;
    const credited = Math.min(amount, Math.max(0, active.target - active.progress));
    if (credited > 0) active.progress += credited;
    return credited;
  }

  public submitRoleQuestItem(itemId: number, amount: number): number {
    const credited = this.recordActiveRoleQuestProgress("submit_item", amount, itemId);
    if (credited) this.player.scheduleInventorySave();
    return credited;
  }

  public claimRoleQuest(featuredRole: RoleId): (ActiveRoleQuest & { featuredFirst: boolean }) | null {
    this.ensureRoleQuestDay();
    const active = this.state.roleQuest.active;
    if (!active || active.progress < active.target) return null;
    const result = { ...active, featuredFirst: this.state.roleQuest.completedToday === 0 && active.role === featuredRole };
    this.state.roleQuest.active = null;
    this.state.roleQuest.completedToday++;
    this.player.scheduleInventorySave();
    return result;
  }

  public recordLegendary(kind: QuestObjectiveKind, amount = 1, itemName?: string): number {
    const credited = creditLegendary(this.state.legendary, kind, amount, itemName);
    if (credited) this.player.scheduleInventorySave();
    return credited;
  }

  public recordLegendaryPayment(amount: number): number {
    const credited = creditLegendary(this.state.legendary, "deliver_gems", amount);
    if (credited) this.player.scheduleInventorySave();
    return credited;
  }

  public recordRingmasterPayment(amount: number): number {
    const credited = creditRingmaster(this.state.ringmaster, "pay_gems", amount);
    if (credited) this.player.scheduleInventorySave();
    return credited;
  }

  public get stuff4toysProgress(): Stuff4ToysProgress {
    return { donatedRarity: this.state.stuff4toys.donatedRarity, claimedMilestones: [...this.state.stuff4toys.claimedMilestones] };
  }

  public recordStuff4ToysDonation(rarity: number): number[] {
    const progress = this.state.stuff4toys;
    if (!Number.isSafeInteger(rarity) || rarity <= 0 || !Number.isSafeInteger(progress.donatedRarity + rarity)) return [];
    progress.donatedRarity += rarity;
    const rewards: number[] = [];
    for (const [milestone, rewardId] of STUFF4TOYS_MILESTONES) {
      if (progress.donatedRarity >= milestone && !progress.claimedMilestones.includes(milestone)) {
        progress.claimedMilestones.push(milestone);
        rewards.push(rewardId);
      }
    }
    this.player.scheduleInventorySave();
    return rewards;
  }

  public get ringmaster(): RingmasterState {
    return this.state.ringmaster;
  }

  public startRingmaster(random: () => number = Math.random): "started" | "active" | "insufficient" | "level_required" {
    if (this.state.ringmaster.active) return "active";
    if (!Number.isFinite(this.player.level) || this.player.level < 20) return "level_required";
    if (this.player.inventory.getAmount(GOLDEN_TICKET_ID) < RINGMASTER_START_TICKETS) return "insufficient";
    if (this.player.removeItemInven(GOLDEN_TICKET_ID, RINGMASTER_START_TICKETS) !== RINGMASTER_START_TICKETS) return "insufficient";
    this.state.ringmaster = createRingmasterState(random);
    this.player.scheduleInventorySave();
    return "started";
  }

  public advanceRingmaster(): "incomplete" | "advanced" | "full" | "reward_missing" | "rewarded" {
    const state = this.state.ringmaster;
    if (!state.active) return "incomplete";
    const current = state.tasks[state.stage];
    if (current && state.value < current.target) return "incomplete";
    if (state.stage < state.tasks.length) {
      state.stage++;
      state.value = 0;
    }
    if (state.stage >= state.tasks.length) {
      if (!state.rewardId) {
        const available = RING_REWARD_IDS.filter((id) => Boolean(getItem(id)));
        if (!available.length) return "reward_missing";
        state.rewardId = available[Math.floor(Math.random() * available.length)]!;
      }
      if (!this.player.inventory.canAddItem(state.rewardId)) return "full";
      if (this.player.addItemInven(state.rewardId, 1) !== 1) return "full";
      state.rewarded = true;
      state.active = false;
      this.player.scheduleInventorySave();
      return "rewarded";
    }
    this.player.scheduleInventorySave();
    return "advanced";
  }

  public abandonRingmaster(): boolean {
    if (!this.state.ringmaster.active) return false;
    this.state.ringmaster = newRingmasterState();
    this.player.scheduleInventorySave();
    return true;
  }

  /** Day (yyyymmdd) the Crazy Jim delivery was last completed. */
  public get lastDeliveryDay(): number {
    return this.state.dd;
  }

  /** Marks the Crazy Jim delivery as completed today. */
  public markDailyDelivered(): void {
    this.state.dd = todayNumber();
    this.player.scheduleInventorySave();
  }

  /** Surgeon skill 0..100, part of the surgery tool roll. */
  public get surgerySkill(): number {
    return this.state.surgerySkill;
  }

  public set surgerySkill(value: number) {
    this.state.surgerySkill = Math.min(100, Math.max(0, Math.floor(value)));
    this.player.scheduleInventorySave();
  }

  /** Completed surgeries on real patients. */
  public get surgeryDone(): number {
    return this.state.surgeryDone;
  }

  public get postUpdateSurgeryDone(): number {
    return this.state.postUpdateSurgeryDone;
  }

  public get angelicHealings(): number {
    return this.state.angelicHealings;
  }

  public get angelWingsAwarded(): boolean {
    return this.state.angelWingsAwarded;
  }

  public incrementSurgeryDone(): void {
    this.state.surgeryDone++;
    this.recordProgress("surgeries", 1);
    this.player.scheduleInventorySave();
  }

  /** Credits a successful surgery toward the Angel of Mercy and Dr. milestones. */
  public recordSurgeryMilestones(options: { viciousMalady: boolean; doctorSet: boolean; angelWings: boolean; excludedRobot: boolean }): { angelWingsAwarded: boolean; doctorTitleUnlocked: boolean } {
    let angelWingsAwarded = false;
    if (!options.excludedRobot) {
      this.state.postUpdateSurgeryDone++;
      if (this.player.inventory.hasItem(8552)) this.state.angelWingsAwarded = true;
      if (this.state.postUpdateSurgeryDone >= 2_000 && options.viciousMalady && options.doctorSet && !this.state.angelWingsAwarded) {
        if (this.player.addItemInven(8552, 1) === 1) {
          this.state.angelWingsAwarded = true;
          angelWingsAwarded = true;
        }
      }
    }

    if (options.angelWings) this.state.angelicHealings++;
    const doctorTitleUnlocked = this.state.angelicHealings >= 3_000;
    if (doctorTitleUnlocked && this.state.activeTitles === null) {
      this.state.activeTitles = this.isTitleUnlocked("legend") ? ["legend"] : [];
      this.state.activeTitles.push("doctor");
    }
    this.player.scheduleInventorySave();
    return { angelWingsAwarded, doctorTitleUnlocked };
  }

  /** Active global ban, or undefined once its expiry time passes. */
  public get gameBan(): QuestState["gameBan"] {
    if (!this.state.gameBan) return undefined;
    if (this.state.gameBan.expiresAt <= Date.now()) {
      delete this.state.gameBan;
      this.player.scheduleInventorySave();
      return undefined;
    }
    return { ...this.state.gameBan };
  }

  /** Replaces the stored global ban with a validated server-side decision. */
  public setGameBan(ban: NonNullable<QuestState["gameBan"]>): void {
    this.state.gameBan = { reason: ban.reason.slice(0, 200), expiresAt: ban.expiresAt, bannedBy: ban.bannedBy.slice(0, 24) };
    this.player.scheduleInventorySave();
  }

  /** Whether the account has earned a supported title. */
  public isTitleUnlocked(title: string): boolean {
    if (title === "doctor") return this.state.angelicHealings >= 3_000;
    if (title === "legend") {
      const path = this.state.legendary.paths[0];
      return path?.claimed === true || path?.rewarded === true;
    }
    return false;
  }

  /** Whether a title is currently displayed, preserving the old legendary title by default. */
  public isTitleEnabled(title: string): boolean {
    if (!this.isTitleUnlocked(title)) return false;
    if (this.state.activeTitles === null) return title === "legend";
    return this.state.activeTitles.includes(title);
  }

  /** Toggles an earned title without allowing client input to unlock it. */
  public toggleTitle(title: string): boolean {
    if (!this.isTitleUnlocked(title)) return false;
    if (this.state.activeTitles === null) this.state.activeTitles = this.isTitleUnlocked("legend") ? ["legend"] : [];
    const index = this.state.activeTitles.indexOf(title);
    if (index === -1) this.state.activeTitles.push(title);
    else this.state.activeTitles.splice(index, 1);
    this.player.scheduleInventorySave();
    this.player.world?.refreshNameColors();
    return true;
  }

  /** Role state of one role. */
  public role(id: RoleId): RoleState {
    return this.state.roles[id];
  }

  /** Grants role points and handles level-up effects. */
  public addRoleXp(id: RoleId, amount: number): void {
    if (!Number.isSafeInteger(amount) || amount <= 0) return;
    const role = this.state.roles[id];
    if (!role || role.lvl >= 10) return;
    role.xp += amount;

    let required = roleXpRequirement(role.lvl, id);
    while (role.xp >= required && role.lvl < 10) {
      role.xp -= required;
      role.lvl++;
      required = roleXpRequirement(role.lvl, id);
      this.announceRoleLevel(id);
    }
    if (role.lvl >= 10) role.xp = 0;
    this.player.scheduleInventorySave();
  }

  /** Marks a milestone level as claimed. */
  public claimMilestone(id: RoleId, level: number): void {
    const role = this.state.roles[id];
    if (!role.claimed.includes(level)) role.claimed.push(level);
    this.player.scheduleInventorySave();
  }

  /** Malady play mods force the malady of the next surgery (v8 form_state). */
  public forcedMalady(mods: Iterable<string>): number {
    for (const mod of mods) {
      const forced = MALADY_MOD_FORCING[mod];
      if (forced !== undefined) return forced;
    }
    return -1;
  }

  private announceRoleLevel(id: RoleId): void {
    const def = ROLES[id];
    const level = this.state.roles[id].lvl;
    const message = `${this.player.formattedName} ${def.name} is now level ${level}!`;
    const world = this.player.world;
    if (world) {
      world.broadcastVariant(Variant.from("OnParticleEffect", 46, [this.player.state.x + 10, this.player.state.y + 16]));
      world.broadcastVariant(Variant.from("OnTalkBubble", this.player.netID, message, 0, 0));
      world.broadcastVariant(Variant.from("OnConsoleMessage", message));
    } else {
      this.player.variants.sendOnConsoleMessage(message);
    }
  }
}
