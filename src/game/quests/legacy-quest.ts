import { randomUUID } from "node:crypto";
import { DialogBuilder } from "../../utils/dialog-builder";
import type { Player } from "../player";
import { registerCommand } from "../commands/registry";
import { registerDialog } from "../network/dialog-handler";
import { ITEM_ID } from "../world/constants";

type LegacyQuestStep = { itemId: number; amount: number; label: string } | { currency: "atlantis"; amount: number; label: string };

/** The source server's ten-step Zeus quest, with Atlantis coins persisted per account. */
const pendingGiveUps = new WeakMap<Player, string>();

export const GOD_QUEST_STEPS: readonly LegacyQuestStep[] = [
  { itemId: 442, amount: 5_000, label: "Sand" },
  { itemId: 1780, amount: 1, label: "Legendbot-009" },
  { currency: "atlantis", amount: 5_000, label: "Atlantis Coins" },
  { itemId: 1898, amount: 2_000, label: "Golden Tickets" },
  { itemId: 1804, amount: 100, label: "Zeus' Lightning Bolts" },
  { itemId: 440, amount: 5_000, label: "Ice" },
  { itemId: 9202, amount: 500, label: "Snowtopians" },
  { itemId: 1486, amount: 100, label: "Growtokens" },
  { itemId: 1782, amount: 1, label: "Dragon of Legend" },
  { itemId: 2802, amount: 10, label: "Poseidon's Tridents" },
];

function currentStep(player: Player): LegacyQuestStep | undefined {
  return GOD_QUEST_STEPS[player.quests.godQuestStep - 1];
}

export function openGodQuest(player: Player): void {
  const step = currentStep(player);
  const dialog = new DialogBuilder().defaultColor().addLabelWithIcon("Zeus, God of the Ocean", 1804, "big").addSpacer("small");
  if (player.quests.godQuestComplete) {
    dialog.addTextBox("You completed Zeus' ten-step delivery quest and earned the title The God Of The Ocean.");
  } else if (!step) {
    dialog.addTextBox("A long delivery quest from the legacy server. Each delivery is checked and consumed by the server.")
      .addTextBox("The Atlantis Coin step uses a persistent account wallet; buy coins with 50 Diamond Locks each using /atlantis buy <amount>.")
      .addButton("quest_start", "Begin Quest");
  } else {
    const available = "currency" in step ? player.quests.atlantisCoins : player.inventory.getAmount(step.itemId);
    dialog.embed("quest_step", player.quests.godQuestStep).embed("quest_progress", player.quests.godQuestProgress)
      .addTextBox(`Step ${player.quests.godQuestStep} of ${GOD_QUEST_STEPS.length}: deliver ${step.amount.toLocaleString()} ${step.label}.`)
      .addTextBox(`Progress: ${player.quests.godQuestProgress.toLocaleString()} / ${step.amount.toLocaleString()}. Available: ${available.toLocaleString()}.`)
      .addButton("quest_deliver", "Deliver Available Items")
      .addButton("quest_give_up", "Give Up Quest");
  }
  player.variants.sendOnDialogRequest(dialog.addQuickExit().endDialog("legacy_god_quest", "Close", "").str());
}

function tell(player: Player, message: string): void {
  player.variants.sendOnConsoleMessage(message);
  player.sendTextBubble(message, true);
}

async function deliverStep(player: Player): Promise<void> {
  const step = currentStep(player);
  if (!step) return openGodQuest(player);
  const remaining = step.amount - player.quests.godQuestProgress;
  const available = "currency" in step ? player.quests.atlantisCoins : player.inventory.getAmount(step.itemId);
  const amount = Math.min(remaining, available);
  if (amount <= 0) {
    tell(player, `You still need ${remaining.toLocaleString()} ${step.label}.`);
    return openGodQuest(player);
  }

  if ("currency" in step) {
    if (!player.quests.spendAtlantisCoins(amount)) return openGodQuest(player);
  } else if (player.removeItemInven(step.itemId, amount) !== amount) {
    tell(player, "The delivery could not be completed. Your quest progress was not changed.");
    return openGodQuest(player);
  }

  const previousStep = player.quests.godQuestStep;
  player.quests.addGodQuestProgress(amount, step.amount);
  if (player.quests.godQuestComplete) {
    tell(player, "`2You completed the quest and earned the title The God Of The Ocean.``");
    player.world?.refreshNameColors();
    player.sendCountryState();
  } else if (player.quests.godQuestStep > previousStep) {
    tell(player, `Step complete. Your next delivery is ${currentStep(player)?.label ?? "ready"}.`);
  } else {
    tell(player, `Delivered ${amount.toLocaleString()} ${step.label}.`);
  }
  await player.saveToDatabase();
  openGodQuest(player);
}

registerDialog("legacy_god_quest", async (player, action) => {
  const button = action.get("buttonClicked");
  if (button === "quest_start") {
    if (!player.quests.startGodQuest()) return tell(player, "This quest is already active or complete.");
    tell(player, "`2The Zeus delivery quest has begun. Your progress is saved to your account.``");
    return openGodQuest(player);
  }
  if (button === "quest_give_up") {
    const token = randomUUID();
    pendingGiveUps.set(player, token);
    const confirm = new DialogBuilder().defaultColor().addLabel("Give Up Quest?", "big")
      .addTextBox("Giving up will permanently reset your progress on this quest.")
      .embed("confirm_token", token)
      .addButton("confirm_quest_give_up", "Yes, Reset Progress")
      .addButton("cancel_quest_give_up", "Keep Quest")
      .endDialog("legacy_god_quest_confirm", "Close", "");
    player.variants.sendOnDialogRequest(confirm.str());
    return;
  }
  if (button === "quest_deliver") {
    if (action.getInt("quest_step", 0, 0) !== player.quests.godQuestStep || action.getInt("quest_progress", 0, -1) !== player.quests.godQuestProgress) return openGodQuest(player);
    return deliverStep(player);
  }
});

registerDialog("legacy_god_quest_confirm", (player, action) => {
  const token = pendingGiveUps.get(player);
  pendingGiveUps.delete(player);
  if (!token || action.get("confirm_token") !== token) return openGodQuest(player);
  if (action.get("buttonClicked") === "confirm_quest_give_up") {
    if (player.quests.giveUpGodQuest()) tell(player, "Your quest progress was reset.");
  }
  openGodQuest(player);
});

registerCommand({
  name: "godquest",
  aliases: ["zeusquest"],
  description: "Open the legacy ten-step Zeus delivery quest.",
  cooldown: 2,
  execute(player) {
    openGodQuest(player);
  },
});

registerCommand({
  name: "atlantis",
  description: "Check your Atlantis coin wallet or buy coins.",
  usage: "/atlantis [buy <amount>]",
  cooldown: 2,
  execute(player, args) {
    const action = args[0]?.toLowerCase();
    if (action !== "buy") {
      player.variants.sendOnConsoleMessage(`Atlantis Coin balance: ${player.quests.atlantisCoins.toLocaleString()}. Buy: /atlantis buy <amount> (50 Diamond Locks each).`);
      return;
    }
    const rawAmount = args[1] ?? "";
    const amount = Number(rawAmount);
    if (!/^\d{1,3}$/.test(rawAmount) || !Number.isSafeInteger(amount) || amount < 1 || amount > 100) {
      player.variants.sendOnConsoleMessage("`4Usage: /atlantis buy <1–100 coins>. Each coin costs 50 Diamond Locks.``");
      return;
    }
    const cost = amount * 50;
    if (player.inventory.getAmount(ITEM_ID.DIAMOND_LOCK) < cost || player.removeItemInven(ITEM_ID.DIAMOND_LOCK, cost) !== cost) {
      player.variants.sendOnConsoleMessage("`4You need `w" + cost + "`4 Diamond Locks for that purchase.``");
      return;
    }
    player.quests.addAtlantisCoins(amount);
    player.variants.sendOnConsoleMessage(`\`2Bought ${amount} Atlantis Coin${amount === 1 ? "" : "s"} for ${cost} Diamond Locks.\`\``);
  },
});
