import { logger } from "../../utils/logger";
import { normalizeChatInput } from "../../utils/chat-input";
import { Variant } from "../packets/variants";
import type { Player } from "../player";
import { executeCommand } from "../commands";
import { PLAYER_ROLE } from "../../constants";
import { isIgnored } from "./social";

export async function handleChatInput(player: Player, rawText: string): Promise<void> {
  const text = normalizeChatInput(rawText);
  if (!text || text.replace(/`.|`/g, "").length < 1) return;

  if (text.startsWith("/")) {
    player.variants.sendOnConsoleMessage(`\`6${text}`);
    try {
      await executeCommand(player, text.slice(1));
    } catch (err) {
      logger.warn({ err, text, player: player.tankIDName }, "command failed");
      player.variants.sendOnConsoleMessage("`4Unknown command.`` Enter `$/help`` for a list of valid commands");
    }
    return;
  }

  if (player.isCurrentlyMuted) {
    const remainingSec = Math.max(1, Math.ceil((player.muteUntil - Date.now()) / 1000));
    player.variants.sendOnConsoleMessage(
      `\`4You are muted for \`w${remainingSec}s\`4${player.muteReason ? ` (Reason: \`w${player.muteReason}\`4)` : ""}.\`\` `,
    );
    return;
  }

  if (text.toLowerCase().startsWith("/say ") || text.toLowerCase() === "/say") {
    const sayMessage = text.slice(4).trim();
    if (!sayMessage) {
      player.variants.sendOnConsoleMessage("`4Usage: /say <message>``");
      return;
    }
    await broadcastWorldChat(player, sayMessage);
    return;
  }

  await broadcastWorldChat(player, text);
}

export async function broadcastWorldChat(player: Player, rawMessage: string): Promise<void> {
  const world = player.world;
  if (!world) return;

  const message = rawMessage.replace(/`./g, "").trim();
  if (!message) return;
  const name = player.formattedName;

  let ccode = "w";
  let chatcode = "$";

  switch (player.role) {
    case PLAYER_ROLE.OWNER:
    case PLAYER_ROLE.DEVELOPER:
      ccode = "8";
      chatcode = "8";
      break;
    case PLAYER_ROLE.MODERATOR:
      ccode = "5";
      chatcode = "5";
      break;
    case PLAYER_ROLE.SUPPORTER:
      ccode = "e";
      chatcode = "e";
      break;
    default:
      ccode = "w";
      chatcode = "$";
      break;
  }

  for (const recipient of world.players) {
    if (recipient !== player && await isIgnored(recipient.playerId, player.playerId)) continue;
    if (recipient.world !== world || player.world !== world) continue;
    recipient.variants.sendVariant(Variant.from("OnTalkBubble", player.netID, "CP:_PL:0_OID:_`" + ccode + message, 0, 0));
    recipient.variants.sendVariant(Variant.from("OnConsoleMessage", "CP:_PL:0_OID:_CT:[W]_ `6<" + name + "`6> `$player_chat=`" + chatcode + message));
  }
}
