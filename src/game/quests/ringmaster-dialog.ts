import { DialogBuilder } from "../../utils/dialog-builder";
import { getItem } from "../item/item-utils";
import { registerDialog, tileFromDialog } from "../network/dialog-handler";
import type { Player } from "../player";
import type { World } from "../world/world";
import { isEventActive } from "../events";
import { GOLDEN_TICKET_ID, RINGMASTER_ITEM_ID, RINGMASTER_QUEST_COUNT, RINGMASTER_START_TICKETS } from "./ringmaster";

interface RingmasterSession {
  world: World;
  x: number;
  y: number;
}

const sessions = new WeakMap<Player, RingmasterSession>();

function show(player: Player): void {
  const session = sessions.get(player);
  if (!session) return;
  const state = player.quests.ringmaster;
  const dialog = new DialogBuilder().defaultColor().embed("tilex", session.x).embed("tiley", session.y)
    .addLabelWithIcon("`6The Ringmaster``", RINGMASTER_ITEM_ID, "big");

  if (state.active && state.stage >= RINGMASTER_QUEST_COUNT) {
    const result = player.quests.advanceRingmaster();
    if (result === "rewarded") {
      dialog.addTextBox(`The quest is complete! You received ${getItem(state.rewardId ?? 0)?.name ?? "a ring"}.`);
    } else if (result === "full") {
      dialog.addTextBox("Your backpack is full. Make room and return to claim your ring.");
      dialog.addButton("continue", "Claim ring");
    } else if (result === "reward_missing") {
      dialog.addTextBox("No Ringmaster reward items are available in the current item database, so the quest cannot be completed.");
    }
  } else if (!state.active) {
    dialog.addTextBox(state.rewarded
      ? `You completed your last Ringmaster quest and received ${getItem(state.rewardId ?? 0)?.name ?? "a ring"}.`
      : "Complete ten tasks for a randomly selected Ringmaster ring. You can take as long as you need; abandoning the quest removes all progress.")
      .addLabelWithIcon(`Start cost: ${RINGMASTER_START_TICKETS} Golden Tickets`, GOLDEN_TICKET_ID, "small")
      .addSmallText(`You have ${player.inventory.getAmount(GOLDEN_TICKET_ID)} Golden Tickets.`)
      .addButtonWithIcon("start_ring_quest", GOLDEN_TICKET_ID, "Begin Quest For The Ring");
  } else {
    const objective = state.tasks[state.stage]!;
    dialog.addLabel(`\`wTask ${state.stage + 1} / ${RINGMASTER_QUEST_COUNT}\`\``, "small")
      .addTextBox(objective.description)
      .addLabelWithIcon(`Progress: ${state.value.toLocaleString()} / ${objective.target.toLocaleString()}`, 112, "small");
    if (state.value >= objective.target) {
      dialog.addButton("continue", state.stage === RINGMASTER_QUEST_COUNT - 1 ? "Finish and claim ring" : "Continue to next task");
    } else if (objective.kind === "pay_gems") {
      dialog.addSmallText("This payment is spent when submitted.")
        .addInputBox("ring_gems", "Gems to pay", "", 9)
        .addButtonWithIcon("pay_ringmaster", 112, "Pay Gems");
    } else {
      dialog.addSmallText("Progress is counted automatically. Return to the Ringmaster when the objective is complete.");
    }
    dialog.addButton("abandon", "Abandon quest (lose progress)");
  }
  dialog.addQuickExit().endDialog("ringmaster_quest", "Close", "");
  player.variants.sendOnDialogRequest(dialog.str());
}

/** Opens the Ringmaster dialog and binds dialog returns to this NPC tile. */
export function openRingmaster(player: Player, world: World, x: number, y: number): void {
  if (!isEventActive("carnival")) {
    player.variants.sendOnConsoleMessage("`4The Carnival is not active right now.``");
    return;
  }
  if (player.level < 20) {
    player.variants.sendOnConsoleMessage("`4You must be level 20 to begin the Quest For The Ring.``");
    return;
  }
  sessions.set(player, { world, x, y });
  show(player);
}

registerDialog("ringmaster_quest", (player, action) => {
  if (!isEventActive("carnival") || player.level < 20) return;
  const session = sessions.get(player);
  const target = tileFromDialog(player, action);
  if (!session || !target || target.world !== session.world || target.block.x !== session.x || target.block.y !== session.y || target.block.fg !== RINGMASTER_ITEM_ID) return;
  const button = action.get("buttonClicked");
  const state = player.quests.ringmaster;

  if (button === "start_ring_quest") {
    const result = player.quests.startRingmaster();
    if (result === "insufficient") player.sendTextBubble(`You need ${RINGMASTER_START_TICKETS} Golden Tickets to begin.`);
    if (result === "level_required") player.sendTextBubble("You must be level 20 to begin the Quest For The Ring.");
    return show(player);
  }
  if (button === "abandon") {
    player.quests.abandonRingmaster();
    player.sendTextBubble("You abandoned the Ringmaster quest and lost its progress.");
    return show(player);
  }
  if (button === "pay_ringmaster" && state.active && state.tasks[state.stage]?.kind === "pay_gems") {
    const raw = action.get("ring_gems");
    if (!/^[1-9]\d{0,8}$/.test(raw)) return show(player);
    const amount = Number(raw);
    const objective = state.tasks[state.stage]!;
    const due = Math.min(objective.target - state.value, amount);
    if (!Number.isSafeInteger(due) || due <= 0 || due > player.gems) {
      player.sendTextBubble("Invalid amount or not enough Gems.");
      return show(player);
    }
    if (player.quests.recordRingmasterPayment(due) !== due) return show(player);
    player.setGems(player.gems - due);
    void player.saveToDatabase();
    return show(player);
  }
  if (button === "continue" && state.active) {
    const result = player.quests.advanceRingmaster();
    if (result === "incomplete") player.sendTextBubble("Complete the current task before continuing.");
    if (result === "full") player.sendTextBubble("Make room in your backpack before claiming the ring.");
    if (result === "reward_missing") player.sendTextBubble("Ring rewards are missing from the current item database.");
    void player.saveToDatabase();
    return show(player);
  }
});
