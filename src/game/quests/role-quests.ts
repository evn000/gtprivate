import { DialogBuilder } from "../../utils/dialog-builder";
import { logger } from "../../utils/logger";
import { getItem } from "../item/item-utils";
import { items } from "../item/item-info";
import type { Player } from "../player";
import { ActionTypes } from "../world/constants";
import { FISHING_BAITS, FISH_BASE_IDS } from "../fishing/fishing-manager";
import { OVEN_RECIPES } from "../cooking/cooking-constants";
import { MAX_ITEM_STACK } from "../player/inventory";
import { CRAZY_JIM_ICON, ROLE_IDS, ROLE_MILESTONES, ROLES, ROLE_ORDER, roleXpRequirement, SURGERY_TOOLS, type RoleId } from "./constants";
import { dailyQuestLine, isDailyQuestDone } from "./daily-quest";
import type { ActiveRoleQuest } from "./quest-state";

/** Claim button prefix of each role (`s_claimreward3` etc., like the reference). */
const ROLE_CLAIM_PREFIX: Readonly<Record<RoleId, string>> = {
  surgeon: "s",
  fishing: "f",
  builder: "b",
  farmer: "t",
  provider: "p",
  geiger: "g",
  cook: "c",
  star_captain: "sc",
};

/** Dialog name of each role's milestone reward dialog. */
const ROLE_REWARD_DIALOG: Readonly<Record<RoleId, string>> = {
  surgeon: "quest_reward_surgeon",
  fishing: "quest_reward_fishing",
  builder: "quest_reward_builder",
  farmer: "quest_reward_farmer",
  provider: "quest_reward_provider",
  geiger: "quest_reward_geiger",
  cook: "quest_reward_cook",
  star_captain: "quest_reward_star_captain",
};

/** Goals dialog button that opens a role's reward dialog. */
const ROLE_REWARD_BUTTON: Readonly<Record<RoleId, string>> = {
  surgeon: "surgeon_reward",
  fishing: "fishing_reward",
  builder: "builder_reward",
  farmer: "farmer_reward",
  provider: "provider_reward",
  geiger: "geiger_reward",
  cook: "cook_reward",
  star_captain: "star_captain_reward",
};

/** Descriptions of the roles, from the reference reward dialogs. */
const ROLE_DESCRIPTION: Readonly<Record<RoleId, string>> = {
  surgeon: "Surgery is a feature in Growtopia that allows players to perform various types of surgeries on other players using various tools. It was first introduced in the Growtopia General Hospital update on November 21, 2013. Surgery XP is only added if the surgery was performed on a real patient.",
  fishing: "In Growtopia, fishing can be done by using bait on water while holding a Fishing Rod. The result from fishing can either be Fish or some random items that are obtainable through fishing.",
  builder: "Keep breaking blocks and achieve awesome rewards everyday by leveling up",
  farmer: "Harvest your trees and receive awesome Farmer Rewards everyday by leveling up",
  provider: "A provider is a non-solid foreground block which can be harvested periodically (time depends on the provider) for an item. Harvest your providers and earn awesome rewards by leveling up!",
  geiger: "Once the player stands for a few moments on the source of radioactivity, the item they found will be added into their inventory. Hunt the items with your geiger and claim your prizes for leveling up!",
  cook: "Cooking is a feature in Growtopia that allows players to prepare delicious dishes in Cooking Ovens using fresh ingredients and spices. Cook high-quality meals to earn Mac n' Cheese Stars and level up your Chef role!",
  star_captain: "Complete Star Captain quests to earn points. Star voyage and Star tool quests depend on Starport features that are not implemented on this server yet.",
};

interface RoleQuestTemplate {
  kind: string;
  target: number;
  description: string;
  itemId?: number;
  itemName?: string;
  itemIds?: readonly number[];
  itemType?: number;
}

const ROLE_QUEST_TEMPLATES: Partial<Record<RoleId, readonly RoleQuestTemplate[]>> = {
  farmer: [
    { kind: "harvest_trees_high_rarity", target: 200, description: "Harvest 200 trees with rarity above 20" },
    { kind: "plant_trees_high_rarity", target: 200, description: "Plant 200 trees with rarity above 20" },
    { kind: "harvest_rarity", target: 15_000, description: "Harvest 15,000 rarity of trees" },
    { kind: "plant_rarity", target: 15_000, description: "Plant 15,000 rarity of trees" },
    { kind: "splice_rarity", target: 15_000, description: "Splice 15,000 rarity of trees" },
    { kind: "splice_trees", target: 200, description: "Splice 200 trees with rarity above 20" },
    { kind: "submit_item", target: 200, description: "Submit 200 of a seed you own", itemType: ActionTypes.SEED },
    { kind: "plant_specific", target: 100, description: "Plant 100 of a seed you own", itemType: ActionTypes.SEED },
  ],
  builder: [
    { kind: "build_blocks", target: 1_000, description: "Build 1,000 blocks" },
    { kind: "break_blocks", target: 1_000, description: "Break 1,000 blocks" },
    { kind: "build_rarity", target: 15_000, description: "Build 15,000 rarity of blocks" },
    { kind: "break_rarity", target: 15_000, description: "Break 15,000 rarity of blocks" },
    { kind: "submit_item", target: 200, description: "Submit 200 of a block you own", itemType: ActionTypes.FOREGROUND },
    { kind: "build_specific", target: 50, description: "Build 50 of a block you own", itemType: ActionTypes.FOREGROUND },
  ],
  surgeon: [
    { kind: "surgeries", target: 2, description: "Complete 2 successful surgeries" },
    { kind: "surgeries", target: 5, description: "Complete 5 successful surgeries" },
    { kind: "submit_item", target: 2, description: "Submit 2 Caduceus", itemName: "Caduceus" },
    { kind: "submit_item", target: 20, description: "Submit 20 Hospital Doors", itemName: "Hospital Door" },
    { kind: "submit_item", target: 20, description: "Submit 20 Hospital Walls", itemName: "Hospital Wall" },
    { kind: "submit_item", target: 20, description: "Submit 20 Hospital Windows", itemName: "Hospital Window" },
    { kind: "submit_item", target: 20, description: "Submit 20 Hospital Curtains", itemName: "Hospital Curtain" },
    { kind: "submit_item", target: 20, description: "Submit 20 of a surgical tool you own", itemIds: SURGERY_TOOLS.map((tool) => tool.id) },
  ],
  fishing: [
    { kind: "submit_item", target: 50, description: "Submit 50 of a fishing bait you own", itemIds: [...FISHING_BAITS] },
    { kind: "fish_weight", target: 200, description: "Catch 200 lbs of fish" },
    { kind: "fish_weight", target: 150, description: "Catch 150 lbs of X", itemId: FISH_BASE_IDS[0]! },
    { kind: "submit_item", target: 50, description: "Submit 50 Wiggly Worms", itemId: 2914 },
  ],
  cook: [
    { kind: "cook_specific", target: 1, description: `Cook 1 ${OVEN_RECIPES[0]!.name}`, itemId: OVEN_RECIPES[0]!.resultId },
    { kind: "cook_quality", target: 1, description: "Cook anything over 90% quality" },
    { kind: "submit_item", target: 2, description: "Submit 2 Mac n' Cheese Stars", itemId: 4612 },
    { kind: "cook_count", target: 2, description: "Cook 2 recipes" },
    { kind: "cook_count", target: 5, description: "Cook 5 recipes" },
  ],
  star_captain: [
    { kind: "submit_item", target: 2, description: "Deliver 2 Buckazoids", itemId: 6418 },
  ],
};

/** Returns the daily featured supplier/crafter role using a stable six-role rotation. */
export function featuredRoleToday(): RoleId {
  const now = new Date();
  const utcDay = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) / 86_400_000);
  return ROLE_ORDER[((utcDay % ROLE_ORDER.length) + ROLE_ORDER.length) % ROLE_ORDER.length]!;
}

/** Name of an item for dialogs, falling back to the raw id. */
function itemName(id: number): string {
  return getItem(id)?.name ?? `item ${id}`;
}

/**
 * Grants an item stack to a player, dropping what does not fit in the
 * backpack on the ground below them (like the reference's modify_inventory).
 */
function grantItems(player: Player, itemId: number, amount: number): void {
  const added = player.addItemInven(itemId, amount);
  const rest = amount - added;
  if (rest > 0 && player.world) {
    player.world.drop(player, player.state.x, player.state.y + 16, itemId, rest);
    player.variants.sendOnConsoleMessage(`Your backpack was full, \`w${rest}\`\` ${itemName(itemId)} dropped on the ground.`);
  }
}

/**
 * Grants role xp. Hook points: surgery success (surgeon), tree harvest
 * (farmer), block placement (builder); fishing, geiger and provider expose
 * this same function for their future systems.
 */
export function addRoleXp(player: Player, role: RoleId, amount: number): void {
  player.quests.addRoleXp(role, amount);
}

/** The role section of the goals dialog: progress bar plus reward button. */
function roleSection(dialog: DialogBuilder, player: Player, id: RoleId): void {
  const def = ROLES[id];
  const role = player.quests.role(id);
  dialog
    .addPlayerInfo(`\`o${def.name}\`\``, role.lvl, role.xp, roleXpRequirement(role.lvl, id))
    .addSpacer("small")
    .addButton(`role_quest_${id}`, `\`2Role Quest\`\``)
    .addButton(ROLE_REWARD_BUTTON[id], `\`wView ${def.name} Rewards\`\`|noflags|0|0|`.replace("|noflags|0|0|", ""));
}
/**
 * The goals dialog (ItsKyy "goals"): the Crazy Jim daily delivery with its
 * deliver button and one progress bar plus reward button per role.
 */
export function questGoalsDialog(player: Player): string {
  const dialog = new DialogBuilder()
    .defaultColor()
    .addLabelWithIcon(`${player.formattedName}'s Goals`, 982, "small")
    .addSpacer("small")
    .addTextBox("`9Daily Quest``")
    .addLabelWithIcon(dailyQuestLine(player), CRAZY_JIM_ICON, "small")
    .addSpacer("small");

  // the deliver button only shows while today's delivery is incomplete
  if (!isDailyQuestDone(player)) dialog.addButton("daily_deliver", "`2Deliver to Crazy Jim``");

  dialog.addTextBox("`9Finish and receive awesome rewards from farming, geiger finding or trees removing, checkout the prizes below.``");

  for (const id of ROLE_ORDER) {
    roleSection(dialog, player, id);
    dialog.addSpacer("small");
  }

  dialog.addSmallText(`Today's featured role is ${ROLES[featuredRoleToday()].name}. Its first completed quest today earns 25% bonus points and 1 Growtoken.`);
  dialog.addQuickExit().endDialog("quest_goals", "", "Back");
  return dialog.str();
}

function resolveRoleQuestObjective(player: Player, template: RoleQuestTemplate): Omit<ActiveRoleQuest, "role" | "progress"> | null {
  let itemId = template.itemId;
  if (template.itemName) {
    itemId = [...items.meta.items.values()].find((item) => item.name?.toLowerCase() === template.itemName!.toLowerCase())?.id;
  }
  if (template.itemType !== undefined || template.itemIds) {
    itemId = 0;
    for (const [candidateId, amount] of player.inventory.items) {
      const matchesType = template.itemType === undefined || getItem(candidateId)?.type === template.itemType;
      const matchesId = !template.itemIds || template.itemIds.includes(candidateId);
      if (amount > 0 && matchesType && matchesId) {
        itemId = candidateId;
        break;
      }
    }
    if (!itemId) return null;
  }
  const item = itemId ? getItem(itemId) : undefined;
  if (itemId && !item) return null;
  const description = item
    ? template.description.replace(/a seed you own|a block you own|a fishing bait you own|a surgical tool you own|\bX\b/gi, item.name ?? `item ${itemId}`)
    : template.description;
  return {
    kind: template.kind,
    target: template.target,
    description,
    ...(itemId ? { itemId, itemName: item?.name ?? `item ${itemId}` } : {}),
  };
}

/** Builds the role quest start/progress/claim dialog. */
export function roleQuestDialog(player: Player, role: RoleId): string {
  const def = ROLES[role];
  const active = player.quests.roleQuestState.active;
  const dialog = new DialogBuilder().defaultColor().addLabelWithIcon(`${def.name} Quest`, def.icon, "big");

  if (active && active.role !== role) {
    dialog.addTextBox(`Finish your active ${ROLES[active.role].name} quest first.`);
  } else if (active) {
    dialog.addTextBox(active.description)
      .addLabelWithIcon(`Progress: ${active.progress.toLocaleString()} / ${active.target.toLocaleString()}`, 112, "small");
    if (active.kind === "submit_item" && active.itemId) {
      dialog.addSmallText(`You have ${player.inventory.getAmount(active.itemId)} ${active.itemName ?? itemName(active.itemId)} in your backpack.`)
        .addInputBox("role_quest_amount", "Amount to submit", "", 5)
        .addButtonWithIcon("role_quest_submit", active.itemId, "Submit items");
    } else {
      dialog.addSmallText("Progress counts automatically while you complete the task.");
    }
    if (active.progress >= active.target) dialog.addButton("role_quest_claim", "Claim quest points");
  } else {
    const cost = player.quests.roleQuestStartCost;
    dialog.addTextBox("Choose a quest for this role. The first quest you start each day is free; later starts cost 3,000, 12,000, 27,000 gems, and so on.")
      .addLabelWithIcon(`Next quest cost: ${cost.toLocaleString()} gems`, 112, "small")
      .addSpacer("small");
    const templates = ROLE_QUEST_TEMPLATES[role] ?? [];
    templates.forEach((template, index) => {
      const objective = resolveRoleQuestObjective(player, template);
      if (!objective) {
        dialog.addSmallText(`${template.description} (you need a matching item in your backpack to start this quest)`);
        return;
      }
      dialog.addButtonWithIcon(`role_quest_start_${index}`, objective.itemId ?? def.icon, `Start: ${objective.description}`);
    });
  }

  return dialog.addQuickExit().endDialog(`quest_role_${role}`, "Close", "Back").str();
}

/** Opens a role's quest dialog. */
export function sendRoleQuestDialog(player: Player, role: RoleId): void {
  player.variants.sendOnDialogRequest(roleQuestDialog(player, role));
}

/** Starts the selected quest after resolving any inventory-backed item requirement. */
export function startRoleQuest(player: Player, role: RoleId, index: number): boolean {
  const template = ROLE_QUEST_TEMPLATES[role]?.[index];
  const objective = template ? resolveRoleQuestObjective(player, template) : null;
  if (!objective) {
    player.sendTextBubble("You need an eligible item in your backpack before starting that quest.", true);
    return false;
  }

  const result = player.quests.startRoleQuest(role, objective);
  if (result === "insufficient") {
    player.sendTextBubble(`You need ${player.quests.roleQuestStartCost.toLocaleString()} gems to start this quest.`, true);
    return false;
  }
  if (result !== "started") return false;
  player.variants.sendOnDialogRequest(roleQuestDialog(player, role));
  return true;
}

function roleQuestGearBonus(player: Player, role: RoleId): number {
  const worn = new Set(Object.values(player.inventory.clothes).filter((id) => id > 0));
  const hasName = (name: string) => {
    const found = [...items.meta.items.values()].find((item) => item.name?.toLowerCase() === name.toLowerCase());
    return found?.id !== undefined && worn.has(found.id);
  };
  let bonus = 0;
  const supplier = role === "farmer" || role === "surgeon" || role === "fishing" || role === "star_captain";
  const crafter = role === "builder" || role === "cook";
  if ((supplier && hasName("Supplier's Cape")) || (crafter && hasName("Crafter's Cape"))) bonus += 5;
  if (["Jack's Hat", "Jack's Vest", "Jack's Jeans", "Jack's Shoes"].every(hasName)) bonus += 3;
  return bonus;
}

/** Claims a completed quest and grants the Wiki-defined role points and daily bonus. */
export function completeRoleQuest(player: Player): boolean {
  const featured = featuredRoleToday();
  const quest = player.quests.claimRoleQuest(featured);
  if (!quest) return false;

  const role = player.quests.role(quest.role);
  const basePoints = (quest.role === "builder" || quest.role === "cook" ? 230 : 270) * (role.lvl + 1);
  const bonusPercent = (quest.featuredFirst ? 25 : 0) + roleQuestGearBonus(player, quest.role);
  const points = Math.floor(basePoints * (100 + bonusPercent) / 100);
  addRoleXp(player, quest.role, points);
  if (quest.featuredFirst) grantItems(player, 1486, 1);

  const bonusText = bonusPercent > 0 ? ` including ${bonusPercent}% bonus` : "";
  const message = `You completed the ${ROLES[quest.role].name} quest and earned ${points.toLocaleString()} role points${bonusText}.`;
  player.sendTextBubble(message, true);
  player.variants.sendOnConsoleMessage(message);
  logger.info({ player: player.tankIDName, role: quest.role, points, featuredFirst: quest.featuredFirst }, "role quest completed");
  return true;
}

/** Submits items from the backpack to the active role quest. */
export async function submitRoleQuestItems(player: Player, amountText: string): Promise<boolean> {
  const active = player.quests.roleQuestState.active;
  if (!active || active.kind !== "submit_item" || active.itemId === undefined || !/^[1-9]\d{0,4}$/.test(amountText)) return false;
  const amount = Number(amountText);
  const remaining = active.target - active.progress;
  if (!Number.isSafeInteger(amount) || amount > remaining || amount > MAX_ITEM_STACK || player.inventory.getAmount(active.itemId) < amount) {
    player.sendTextBubble(`You need ${remaining} more ${active.itemName ?? itemName(active.itemId)} for this quest.`, true);
    return false;
  }
  if (player.removeItemInven(active.itemId, amount) !== amount) return false;
  if (player.quests.submitRoleQuestItem(active.itemId, amount) !== amount) {
    player.addItemInven(active.itemId, amount);
    return false;
  }
  await player.saveToDatabase();
  return true;
}

/**
 * The milestone reward dialog of one role (ItsKyy *_reward_show): every 5
 * levels with a claim button once the level is reached, progress bar included.
 */
export function roleRewardDialog(player: Player, id: RoleId): string {
  const def = ROLES[id];
  const role = player.quests.role(id);
  const prefix = ROLE_CLAIM_PREFIX[id];

  let prizes = "";
  for (let i = 0; i < ROLE_MILESTONES.length; i++) {
    const level = ROLE_MILESTONES[i] ?? 0;
    const item = def.rewards[i] ?? 0;
    const count = def.rewardCounts[i] ?? 1;
    const label = item > 0 ? `${count} ${itemName(item)}` : (def.rewardLabels?.[i] ?? "Role bonus");
    if (role.claimed.includes(level)) {
      prizes += item > 0
        ? `\nadd_smalltext|\`w#${i + 1}: Reach ${def.name} Level ${level} to claim this reward:\`\`|left|\nadd_label_with_icon|small|\`r(Unlocked) ${label}\`\`|left|${item}|\nadd_spacer|small|\n`
        : `\nadd_smalltext|\`w#${i + 1}: ${label} (already unlocked)\`\`|left|\n`;
    } else if (role.lvl >= level && item > 0) {
      prizes += `\nadd_smalltext|\`w#${i + 1}: Reach ${def.name} Level ${level} to claim this reward:\`\`|left|\nadd_label_with_icon|small|\`w(Unlocked) ${label}\`\`|left|${item}|\nadd_small_font_button|${prefix}_claimreward${i + 1}|Claim Reward|noflags|0|0|\n`;
    } else if (item > 0) {
      prizes += `\nadd_smalltext|\`w#${i + 1}: Reach ${def.name} Level ${level} to claim this reward:\`\`|left|\nadd_label_with_icon|small|\`s(Locked) ${label}\`\`|left|${item}|\n`;
    } else {
      prizes += `\nadd_smalltext|\`w#${i + 1}: ${label}\`\`|left|\n`;
    }
  }

  return new DialogBuilder()
    .defaultColor()
    .raw(
      `set_default_color|\`o\nadd_label_with_icon|big|\`w${def.name} Rewards\`\`|left|${def.icon}|\nadd_spacer|small|\nadd_textbox|\`9${ROLE_DESCRIPTION[id]}\`\`|left|${prizes}\nadd_player_info|\`o${def.name}\`\`|${role.lvl}|${role.xp}|${roleXpRequirement(role.lvl, id)}|\nadd_spacer|small|\nend_dialog|${ROLE_REWARD_DIALOG[id]}||Back|\nadd_quick_exit|\n`,
    )
    .str();
}

/** Parses a claim button (`s_claimreward3`) into role and milestone index. */
export function parseClaimButton(button: string): { role: RoleId; index: number } | null {
  for (const id of ROLE_IDS) {
    const needle = `${ROLE_CLAIM_PREFIX[id]}_claimreward`;
    if (!button.startsWith(needle)) continue;
    const index = Number.parseInt(button.slice(needle.length), 10);
    if (Number.isInteger(index) && index >= 1 && index <= ROLE_MILESTONES.length) return { role: id, index: index - 1 };
  }
  return null;
}

/**
 * Claims a milestone reward: the level must be reached and not claimed yet.
 * Returns false when the claim is not allowed (the caller tells the player).
 */
export function claimRoleReward(player: Player, role: RoleId, index: number): boolean {
  const state = player.quests.role(role);
  const level = ROLE_MILESTONES[index];
  if (level === undefined) return false;
  if (state.lvl < level || state.claimed.includes(level)) return false;

  const def = ROLES[role];
  const item = def.rewards[index] ?? 0;
  const count = def.rewardCounts[index] ?? 1;
  if (item <= 0 || count <= 0 || count > MAX_ITEM_STACK) return false;

  player.quests.claimMilestone(role, level);
  grantItems(player, item, count);

  const message = `You claimed your ${def.name} level ${level} reward: \`w${count} ${itemName(item)}\`\`.`;
  player.sendTextBubble(message, true);
  player.variants.sendOnConsoleMessage(message);
  player.sendSfx("audio/success.wav");
  logger.info({ player: player.tankIDName, role, level, item, count }, "role milestone reward claimed");
  return true;
}

/** Re-sends a role reward dialog (after a claim). */
export function sendRoleRewardDialog(player: Player, role: RoleId): void {
  player.variants.sendOnDialogRequest(roleRewardDialog(player, role));
}

/** Sends the goals dialog to a player. */
export function sendGoalsDialog(player: Player): void {
  player.variants.sendOnDialogRequest(questGoalsDialog(player));
}
