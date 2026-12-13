import { DialogBuilder } from "../../utils/dialog-builder";
import { registerDialog, tileFromDialog } from "../network/dialog-handler";
import { Variant } from "../packets/variants";
import type { Player } from "../player";
import type { World } from "../world/world";
import { LEGENDARY_PATHS, LEGENDARY_START_COST, LEGENDARY_SWITCH_COST } from "./legendary";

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
      ? "Choose one legendary journey. Complete 10 quests to earn its reward."
      : "Choose a new journey only if you are ready to abandon your current progress.")
    .addLabelWithIcon(`${active === null ? "Start" : "Switch"} cost: ${cost.toLocaleString()} gems`, 112, "small")
    .addSmallText(active === null ? "The start fee is separate from any gems required by quests." : "Switching resets both journeys to quest 1. Earned rewards stay yours.")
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
  if (progress.stage === 10) {
    dialog.addTextBox(progress.claimed || progress.rewarded ? "Journey complete. You already earned this reward." : "All 10 quests complete! Your reward is ready.");
    if (!progress.claimed && !progress.rewarded) dialog.addButtonWithIcon("claim", path.reward ?? WIZARD, "Claim your reward");
  } else {
    const requirement = path.quests[progress.stage]!;
    dialog.addLabel(`\`wQuest ${progress.stage + 1} / 10\`\``, "small")
      .addSmallText("Complete every objective below to unlock the next quest.");
    const descriptions = {
      blocks: { text: "Break blocks", icon: 2, hint: "Punch and destroy any non-seed block." },
      seeds: { text: "Plant seeds", icon: 3, hint: "Plant any seed in an empty tile." },
      gems: { text: "Pay gems to the wizard", icon: 112, hint: "Enter an amount below and press Pay gems. These gems are spent." },
    };
    for (const metric of ["blocks", "seeds", "gems"] as const) {
      const needed = requirement[metric];
      if (!needed) continue;
      const detail = descriptions[metric];
      dialog.addSpacer("small")
        .addLabelWithIcon(`${detail.text}: ${progress[metric].toLocaleString()} / ${needed.toLocaleString()}`, detail.icon, "small")
        .addSmallText(detail.hint);
    }
    if (requirement.gems && progress.gems < requirement.gems) {
      dialog.addInputBox("gems", "Gems to pay", "", 9).addButtonWithIcon("contribute", 112, "Pay gems");
    }
    if (progress.rewarded) dialog.addSmallText("You already earned this reward; replaying will not award it again.");
  }
  dialog.addSpacer("small").addButton("paths", `Change path (${LEGENDARY_SWITCH_COST.toLocaleString()} gems)`)
    .addQuickExit().endDialog("legendary_wizard", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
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
      ? "This fee starts your journey. Quest gem payments are separate."
      : "Warning: your current journey and the new journey reset to quest 1. Previously paid gems are not refunded.")
    .addSmallText("Rewards you have already claimed remain yours and cannot be earned twice.")
    .addButtonWithIcon("confirm_path", 112, `Confirm and pay ${cost.toLocaleString()} gems`)
    .addButton("paths", "Cancel").addQuickExit().endDialog("legendary_wizard", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

/** Opens a public wizard menu while binding its returns to the actual tile. */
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
  const match = /^path_([0-5])$/.exec(clicked);
  if (match) {
    const index = Number(match[1]);
    if (index === player.quests.legendary.active) return showPath(player);
    return confirmPath(player, index);
  }
  if (clicked === "confirm_path") {
    const pending = session.pending;
    delete session.pending;
    if (!pending || pending.previous !== player.quests.legendary.active) return;
    const result = player.quests.selectLegendary(pending.index);
    if (result === "insufficient") {
      player.sendTextBubble("Not enough gems for this legendary path.");
      return menu(player);
    }
    if (result !== "selected") return;
    try {
      await player.saveToDatabase();
    } catch {
      player.scheduleInventorySave();
      player.sendTextBubble("Unable to save your path yet. Your server will retry saving it.");
    }
    return showPath(player);
  }
  const index = player.quests.legendary.active;
  if (index === null) return;
  const progress = player.quests.legendary.paths[index]!;
  const path = LEGENDARY_PATHS[index]!;
  if (clicked === "contribute") {
    const raw = action.get("gems");
    if (!/^[1-9]\d{0,8}$/.test(raw)) return showPath(player);
    const amount = Number(raw);
    const remaining = (path.quests[progress.stage]?.gems ?? 0) - progress.gems;
    if (!Number.isSafeInteger(amount) || amount > remaining || amount > player.gems) {
      player.sendTextBubble("Invalid contribution or insufficient gems.");
      return showPath(player);
    }
    if (player.quests.recordLegendary("gems", amount) !== amount) return;
    player.setGems(player.gems - amount);
    await player.saveToDatabase();
    return showPath(player);
  }
  if (clicked === "claim" && progress.stage === 10 && !progress.claimed && !progress.rewarded) {
    if (path.reward !== null && (!player.inventory.canAddItem(path.reward) || player.addItemInven(path.reward, 1) !== 1)) {
      player.sendTextBubble("Make room in your backpack before claiming your reward.");
      return showPath(player);
    }
    progress.claimed = true;
    progress.rewarded = true;
    await player.saveToDatabase();
    if (path.reward === null && player.world) player.world.broadcastVariant(Variant.from({ netID: player.netID }, "OnNameChanged", player.formattedName));
    player.variants.sendOnConsoleMessage(`\`2You claimed ${path.name}!\`\``);
    showPath(player);
  }
});
