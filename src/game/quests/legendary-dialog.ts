import { DialogBuilder } from "../../utils/dialog-builder";
import { getItem } from "../item/item-utils";
import { items } from "../item/item-info";
import { Variant } from "../packets/variants";
import { registerDialog, tileFromDialog } from "../network/dialog-handler";
import type { Player } from "../player";
import type { World } from "../world/world";
import { LEGENDARY_PATHS, LEGENDARY_START_COST, LEGENDARY_SWITCH_COST, matchesQuestItemName, type QuestObjective } from "./legendary";

const WIZARD = 1790;
type WizardSession = { world: World; x: number; y: number; pending?: { index: number; previous: number | null } };
const sessions = new WeakMap<Player, WizardSession>();

function menu(player: Player): void {
  const session = sessions.get(player);
  if (!session) return;
  delete session.pending;
  const active = player.quests.legendary.active;
  const cost = active === null ? LEGENDARY_START_COST : LEGENDARY_SWITCH_COST;
  const dialog = new DialogBuilder().defaultColor().embed("tilex", session.x).embed("tiley", session.y)
    .addLabelWithIcon("`6Legendary Wizard``", WIZARD, "big")
    .addTextBox(active === null
      ? "Choose a legendary journey and complete its listed objectives to claim the reward."
      : "Choose a new journey only if you are ready to abandon your current progress.")
    .addLabelWithIcon(`${active === null ? "Start" : "Switch"} cost: ${cost.toLocaleString()} gems`, 112, "small")
    .addSmallText(active === null ? "The start fee is separate from quest payments." : "Switching resets the current journey; previously earned rewards stay yours.")
    .addSpacer("small");
  LEGENDARY_PATHS.forEach((path, index) => {
    const progress = player.quests.legendary.paths[index]!;
    const status = index === active ? " (current)" : progress.claimed || progress.rewarded ? " (reward earned)" : "";
    dialog.addButtonWithIcon(`path_${index}`, path.reward ?? WIZARD, `${path.name}${status}`);
  });
  if (active !== null) dialog.addButton("back", "Back to current quest");
  player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("legendary_wizard", "Close", "").str());
}

function showPath(player: Player): void {
  const session = sessions.get(player);
  const index = player.quests.legendary.active;
  if (!session || index === null) return;
  delete session.pending;
  const path = LEGENDARY_PATHS[index]!;
  const progress = player.quests.legendary.paths[index]!;
  const dialog = new DialogBuilder().defaultColor().embed("tilex", session.x).embed("tiley", session.y)
    .addLabelWithIcon(`\`6${path.name}\`\``, path.reward ?? WIZARD, "big");
  if (progress.stage >= path.quests.length) {
    dialog.addTextBox(progress.claimed || progress.rewarded ? "Journey complete. The reward has already been claimed." : "All objectives complete. Your reward is ready.");
    if (path.rewardName === "Legendary Title") {
      dialog.addSmallText("Claiming this journey grants the Legendary Title.");
      if (!progress.claimed && !progress.rewarded) dialog.addButtonWithIcon("claim", WIZARD, "Claim Legendary Title");
    } else if (path.reward === null || !getItem(path.reward)) {
      dialog.addSmallText(`${path.rewardName} (item ID ${path.reward ?? "unknown"}) is not available in the loaded item database, so this reward cannot currently be claimed.`);
    } else if (!progress.claimed && !progress.rewarded) {
      dialog.addButtonWithIcon("claim", path.reward, `Claim ${path.rewardName}`);
    }
  } else {
    const objective = path.quests[progress.stage]!;
    dialog.addLabel(`\`wObjective ${progress.stage + 1} / ${path.quests.length}\`\``, "small")
      .addSmallText(objective.description)
      .addLabelWithIcon(`Progress: ${progress.value.toLocaleString()} / ${objective.target.toLocaleString()}`, 112, "small");
    if (objective.kind === "deliver") {
      const itemId = resolveObjectiveItemId(objective);
      if (!itemId) {
        dialog.addSmallText(`Required item ${objective.itemName} is not in the loaded item database, so this objective cannot be completed.`);
      } else {
        dialog.addSmallText(`You have ${player.inventory.getAmount(findObjectiveItemId(player, objective))} ${objective.itemName} in your backpack.`)
          .addInputBox("deliver_amount", "Amount to deliver", "", 5)
          .addButtonWithIcon("deliver_item", itemId, `Deliver ${objective.itemName}`);
        if (objective.itemAliases?.length) dialog.addSmallText(`Accepted item-data name: ${objective.itemAliases.join(", ")}.`);
      }
    } else if (objective.kind === "deliver_gems") {
      dialog.addSmallText("The Gems are spent when you submit this objective.")
        .addInputBox("gems", "Gems to deliver", "", 9)
        .addButtonWithIcon("contribute", 112, "Deliver Gems");
    } else if (objective.kind === "villains" || objective.kind === "star_voyages") {
      dialog.addSmallText("This objective needs a gameplay feature that is not implemented on this server yet; it cannot currently be completed.");
    } else {
      dialog.addSmallText("Progress counts automatically while you play.");
    }
  }
  dialog.addSpacer("small").addButton("paths", `Change path (${LEGENDARY_SWITCH_COST.toLocaleString()} gems)`)
    .addQuickExit().endDialog("legendary_wizard", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

function resolveObjectiveItemId(objective: QuestObjective): number {
  for (const item of items.meta.items.values()) {
    if (item.name && matchesQuestItemName(objective, item.name)) return item.id ?? 0;
  }
  return 0;
}

function findObjectiveItemId(player: Player, objective: QuestObjective): number {
  for (const [id, count] of player.inventory.items) {
    if (count <= 0) continue;
    const itemName = getItem(id)?.name;
    if (itemName && matchesQuestItemName(objective, itemName)) return id;
  }
  return 0;
}

function confirmPath(player: Player, index: number): void {
  const session = sessions.get(player);
  if (!session) return;
  const previous = player.quests.legendary.active;
  const cost = previous === null ? LEGENDARY_START_COST : LEGENDARY_SWITCH_COST;
  session.pending = { index, previous };
  const dialog = new DialogBuilder().defaultColor().embed("tilex", session.x).embed("tiley", session.y)
    .addLabelWithIcon("`6Confirm legendary path``", LEGENDARY_PATHS[index]!.reward ?? WIZARD, "big")
    .addTextBox(`${previous === null ? "Start" : "Switch to"} ${LEGENDARY_PATHS[index]!.name}?`)
    .addLabelWithIcon(`Cost: ${cost.toLocaleString()} gems`, 112, "small")
    .addTextBox(previous === null
      ? "This fee starts your journey. Any Gems required by objectives are paid separately."
      : "Your current progress resets. Rewards already claimed remain yours.")
    .addButtonWithIcon("confirm_path", 112, `Confirm and pay ${cost.toLocaleString()} gems`)
    .addButton("paths", "Cancel").addQuickExit().endDialog("legendary_wizard", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

/** Opens the wizard menu, bound to the actual block to reject stale dialog returns. */
export function openLegendaryWizard(player: Player, world: World, x: number, y: number): void {
  sessions.set(player, { world, x, y });
  if (player.quests.legendary.active === null) menu(player);
  else showPath(player);
}

registerDialog("legendary_wizard", async (player, action) => {
  const session = sessions.get(player);
  const target = tileFromDialog(player, action);
  if (!session || !target || target.world !== session.world || target.block.x !== session.x || target.block.y !== session.y || target.block.fg !== WIZARD) return;
  const clicked = action.get("buttonClicked");
  if (clicked === "paths") return menu(player);
  if (clicked === "back") return player.quests.legendary.active === null ? menu(player) : showPath(player);
  const match = /^path_(\d+)$/.exec(clicked);
  if (match) {
    const index = Number(match[1]);
    if (index < 0 || index >= LEGENDARY_PATHS.length) return;
    if (index === player.quests.legendary.active) return showPath(player);
    return confirmPath(player, index);
  }
  if (clicked === "confirm_path") {
    const pending = session.pending;
    delete session.pending;
    if (!pending || pending.previous !== player.quests.legendary.active) return;
    const result = player.quests.selectLegendary(pending.index);
    if (result === "insufficient") {
      player.sendTextBubble("Not enough Gems for this legendary path.");
      return menu(player);
    }
    if (result !== "selected") return;
    try {
      await player.saveToDatabase();
    } catch {
      player.scheduleInventorySave();
      player.sendTextBubble("Unable to save your path yet. The server will retry.");
    }
    return showPath(player);
  }
  const index = player.quests.legendary.active;
  if (index === null) return;
  const progress = player.quests.legendary.paths[index]!;
  const path = LEGENDARY_PATHS[index]!;
  const objective = path.quests[progress.stage];
  if (!objective) return;
  if (clicked === "deliver_item" && objective.kind === "deliver") {
    const raw = action.get("deliver_amount");
    if (!/^[1-9]\d{0,4}$/.test(raw)) return showPath(player);
    const requested = Number(raw);
    const itemId = findObjectiveItemId(player, objective);
    const amount = Math.min(requested, objective.target - progress.value);
    if (!itemId || !Number.isSafeInteger(amount) || amount <= 0 || player.inventory.getAmount(itemId) < amount) {
      player.sendTextBubble(`You do not have enough ${objective.itemName} for that delivery.`);
      return showPath(player);
    }
    const itemName = getItem(itemId)?.name ?? "";
    if (player.removeItemInven(itemId, amount) !== amount) return showPath(player);
    if (player.quests.recordLegendary("deliver", amount, itemName) !== amount) {
      player.addItemInven(itemId, amount);
      return showPath(player);
    }
    await player.saveToDatabase();
    return showPath(player);
  }
  if (clicked === "contribute" && objective.kind === "deliver_gems") {
    const raw = action.get("gems");
    if (!/^[1-9]\d{0,8}$/.test(raw)) return showPath(player);
    const amount = Number(raw);
    const remaining = objective.target - progress.value;
    if (!Number.isSafeInteger(amount) || amount > remaining || amount > player.gems) {
      player.sendTextBubble("Invalid payment or insufficient Gems.");
      return showPath(player);
    }
    if (player.quests.recordLegendaryPayment(amount) < amount) return showPath(player);
    player.setGems(player.gems - amount);
    await player.saveToDatabase();
    return showPath(player);
  }
  if (clicked === "claim" && progress.stage === path.quests.length && !progress.claimed && !progress.rewarded) {
    if (path.rewardName === "Legendary Title" && path.reward === null) {
      progress.claimed = true;
      progress.rewarded = true;
      await player.saveToDatabase();
      if (player.world) player.world.broadcastVariant(Variant.from({ netID: player.netID }, "OnNameChanged", player.formattedName));
      player.variants.sendOnConsoleMessage("\`2You claimed the Legendary Title!\`\`");
      return showPath(player);
    }
    if (path.reward === null || !getItem(path.reward)) {
      player.sendTextBubble(`${path.rewardName} is not present in the loaded item database.`);
      return showPath(player);
    }
    if (!player.inventory.canAddItem(path.reward) || player.addItemInven(path.reward, 1) !== 1) {
      player.sendTextBubble("Make room in your backpack before claiming the reward.");
      return showPath(player);
    }
    progress.claimed = true;
    progress.rewarded = true;
    await player.saveToDatabase();
    player.variants.sendOnConsoleMessage(`\`2You claimed ${path.rewardName}!\`\``);
    return showPath(player);
  }
});
