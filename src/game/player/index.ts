import { Packet, PacketKind, type Peer } from "growtopia.wasm";
import { Variant, VariantHandler, type SpawnOptions } from "../packets/variants";
import { PlayerInventory, CLOTH_MAP, type ClothTypes } from "./inventory";
import { getWornPunchEffect } from "./punch-effects";
import { PlayerAuth } from "./auth";
import { ActionsHandler } from "../packets/actions";
import { LOGON_MODE, PLAYER_ROLE, WORLD_FEATURE_FLAGS, playerRoleRank } from "../../constants";
import { logger } from "../../utils/logger";
import { PlayerDB } from "../../database/services/player-db";
import type { PlayerRecord } from "../../database/tables";
import { getItem } from "../item/item-utils";
import { getItemInfo } from "../item/item-wiki";
import type { World } from "../world/world";
import { worldManager } from "../world/world-manager";
import { ActionTypes, ITEM_ID } from "../world/constants";
import type { BlockPosition } from "../world/types";
import { PlayModController } from "./play-mod-controller";
import { applyXenonite, tintSkinColor, type CharacterStats } from "./play-mods";
import { QuestController } from "../quests/quest-state";
import { SURGERY_DOCTOR_BLINGIN_CROSS_ID } from "../quests/constants";
import type { FishingSession } from "../fishing/fishing-manager";
import type { GeigerSession } from "../geiger/geiger-manager";
import type { ActiveSurgery } from "../surgery/surgery-manager";

export * from "./inventory";

/** Delay between an inventory change and the database write that persists it. */
const INVENTORY_SAVE_DEBOUNCE_MS = 1500;
/** How many recently visited worlds are remembered for the world menu. */
const MAX_RECENT_WORLDS = 6;
/** Highest reachable level. */
export const MAX_LEVEL = 125;
/** Default avatar skin color (the client's default peach tone). */
export const DEFAULT_SKIN_COLOR = 0x8295c3ff;
/** Value the login server writes for new accounts before a skin is chosen. */
const PLACEHOLDER_SKIN_COLOR = 0x80808080;

export interface PlayerStateWorld {
  name: string;
}

export interface PlayerState {
  /** Position in pixels (32 per tile). */
  x: number;
  y: number;
  status: number; // bitwise flags
  isMod: boolean;
  isMuted: boolean;
  /** Facing left (from the last STATE packet). */
  rotatedLeft: boolean;
  /** Ghost mode: immune to death and item pickup. */
  isGhost: boolean;
  /** Character modifiers sent with SET_CHARACTER_STATE. */
  characterState: number;
  world: PlayerStateWorld;
}

export enum PlayerStateFlags {
  LOGIN_REQUEST = 1 << 0,
  ENTERING_GAME = 1 << 1,
  IN_GAME = 1 << 2,
  LOGOUT = 1 << 3,
}

/** Items that can never leave the backpack. */
const PROTECTED_ITEMS: ReadonlySet<number> = new Set([ITEM_ID.FIST, ITEM_ID.WRENCH]);

const offlineMutes = new Map<number, { until: number; reason: string }>();

export class Player {
  /** Global unique player identifier (e.g. "server-17091:0") */
  public id: string;
  /** Database unique player ID (primary key from database) */
  public playerId: number = 0;
  /**
   * Avatar net ID inside the current world, assigned by the world on entry
   * (starting at 1). 0 means the player is not in a world; the client treats
   * 0 as "no avatar", so it must never be used for a spawned player.
   */
  public netID = 0;
  public serverLabel: string;
  public serverPort: number;
  public tankIDName = "";
  private baseDisplayName = "";
  public get displayName(): string {
    const prefix = this.quests?.isTitleEnabled("doctor") ? "Dr. " : "";
    const suffix = this.quests?.isTitleEnabled("legend") ? " of Legend" : "";
    return `${prefix}${this.baseDisplayName}${suffix}`;
  }
  public set displayName(value: string) {
    this.baseDisplayName = value;
  }
  public role: PLAYER_ROLE = PLAYER_ROLE.BASIC;
  public gems = 0;
  public level = 1;
  public xp = 0;
  /** Raw 32-bit skin color as sent to the client. */
  public skinColor: number = DEFAULT_SKIN_COLOR;
  public muteUntil: number = 0;
  public muteReason: string = "";

  public variants: VariantHandler;
  public actions: ActionsHandler;
  public inventory: PlayerInventory = new PlayerInventory();
  public auth: PlayerAuth = new PlayerAuth();

  /** The world the player is in, or null while in the world menu. */
  public world: World | null = null;
  /** Checkpoint to respawn at instead of the main door. */
  public lastCheckpoint: BlockPosition | null = null;
  /** Recently visited world names, oldest first. */
  public lastVisitedWorlds: string[] = [];

  private inventorySaveTimer: ReturnType<typeof setTimeout> | null = null;
  private saveQueue: Promise<void> = Promise.resolve();
  private pendingSaves = 0;
  /** Whether `loadFromRecord` ran; only then may this instance write to the database. */
  private recordLoaded = false;

  /** When the account was created (profile "playing since"). */
  public createdAt: Date = new Date();
  /** Seconds online before this session, from the database. */
  private savedPlaytime = 0;
  /** When this session's playtime started counting. */
  private sessionStartedAt = Date.now();
  /** Wearable and timed play mods. */
  public playMods: PlayModController = new PlayModController(this);
  /** Quest state: Crazy Jim delivery, personal points, role levels, surgery skill. */
  public quests: QuestController = new QuestController(this);
  /** Active fishing session, if currently fishing. */
  public fishing: FishingSession | null = null;
  /** Geiger counter radiation tracking state. */
  public geiger: GeigerSession | null = null;
  /** Active surgery session, if performing surgery. */
  public surgery: ActiveSurgery | null = null;
  /** World `/home` warps to, null when the player has not set one. */
  public homeWorld: string | null = null;

  public state: PlayerState = {
    x: 0,
    y: 0,
    status: 0,
    isMod: false,
    isMuted: false,
    rotatedLeft: false,
    isGhost: false,
    characterState: 0,
    world: { name: "" },
  };

  public get currentWorld(): string {
    return this.state.world.name;
  }

  /** Developer or owner: unrestricted building and developer commands. */
  public get isDeveloper(): boolean {
    return playerRoleRank(this.role) >= playerRoleRank(PLAYER_ROLE.DEVELOPER);
  }

  /** Moderator or above. */
  public get isModerator(): boolean {
    return playerRoleRank(this.role) >= playerRoleRank(PLAYER_ROLE.MODERATOR);
  }

  public get isOwner(): boolean {
    return this.role === PLAYER_ROLE.OWNER;
  }

  /** Country shown on the name tag; developers get the "rt" badge. */
  public get country(): string {
    if (this.isDeveloper) return "rt";
    return this.auth.metadata.country || "us";
  }

  constructor(
    public peer: Peer,
    serverLabel: string,
    serverPort: number,
  ) {
    this.serverLabel = serverLabel;
    this.serverPort = serverPort;
    this.id = `${serverLabel}:${peer.id}`;
    this.variants = new VariantHandler(peer);
    this.actions = new ActionsHandler(peer);
  }

  public get isCurrentlyMuted(): boolean {
    if (this.muteUntil <= 0) {
      this.state.isMuted = false;
      return false;
    }
    if (Date.now() >= this.muteUntil) {
      this.unmute();
      return false;
    }
    this.state.isMuted = true;
    return true;
  }

  public mute(until: number, reason = ""): void {
    this.muteUntil = until;
    this.muteReason = reason;
    this.state.isMuted = true;
  }

  public unmute(): void {
    this.muteUntil = 0;
    this.muteReason = "";
    this.state.isMuted = false;
  }

  public setOfflineMute(targetPlayerId: number, until: number, reason = ""): void {
    offlineMutes.set(targetPlayerId, { until, reason });
  }

  public clearOfflineMute(targetPlayerId: number): void {
    offlineMutes.delete(targetPlayerId);
  }

  public addStateStatus(flag: PlayerStateFlags): void {
    this.state.status |= flag;
  }

  public removeStateStatus(flag: PlayerStateFlags): void {
    this.state.status &= ~flag;
  }

  public hasStateStatus(flag: PlayerStateFlags): boolean {
    return (this.state.status & flag) !== 0;
  }

  /**
   * Fills the in-memory player from its database record (role, gems, level,
   * inventory). New players get the default fist and wrench.
   */
  public loadFromRecord(record: PlayerRecord): void {
    this.recordLoaded = false;
    this.playerId = record.id;
    this.tankIDName = record.name;
    this.displayName = record.display_name || record.name;
    this.role = (record.role_id ?? PLAYER_ROLE.BASIC) as PLAYER_ROLE;
    this.gems = record.gems ?? 0;
    this.level = record.level || 1;
    this.xp = record.xp ?? 0;
    const storedSkin = (record.skin_color ?? 0) >>> 0;
    this.skinColor = storedSkin && storedSkin !== PLACEHOLDER_SKIN_COLOR ? storedSkin : DEFAULT_SKIN_COLOR;
    this.createdAt = record.created_at ? new Date(record.created_at.endsWith("Z") || record.created_at.includes("+") ? record.created_at : `${record.created_at.replace(" ", "T")}Z`) : new Date();
    this.savedPlaytime = record.playtime ?? 0;
    this.sessionStartedAt = Date.now();
    this.playMods.load(record.play_mods);
    this.quests.load(record.quest_data);
    this.homeWorld = record.home_world ?? null;

    const pendingMute = offlineMutes.get(this.playerId);
    if (pendingMute) {
      offlineMutes.delete(this.playerId);
      if (Date.now() < pendingMute.until) {
        this.mute(pendingMute.until, pendingMute.reason);
      }
    }

    if (!this.inventory.load(record.inventory)) {
      this.inventory.addItem(ITEM_ID.FIST, 1);
      this.inventory.addItem(ITEM_ID.WRENCH, 1);
    }
    if (!this.inventory.hasItem(ITEM_ID.FIST)) this.inventory.addItem(ITEM_ID.FIST, 1);
    if (!this.inventory.hasItem(ITEM_ID.WRENCH)) this.inventory.addItem(ITEM_ID.WRENCH, 1);
    this.inventory.removeItem(ITEM_ID.MAGPLANT_REMOTE, this.inventory.getAmount(ITEM_ID.MAGPLANT_REMOTE));

    this.playMods.syncWearables(false);
    this.recordLoaded = true;
  }

  /** Seconds spent online, including the current session. */
  public get playtime(): number {
    return this.savedPlaytime + Math.floor((Date.now() - this.sessionStartedAt) / 1000);
  }

  /** Days since the account was created. */
  public get accountAgeDays(): number {
    return Math.floor((Date.now() - this.createdAt.getTime()) / 86_400_000);
  }

  /** The avatar modifiers currently in effect. */
  public get characterStats(): CharacterStats {
    const stats = this.playMods.stats;
    const xenonite = this.world?.xenoniteSettings();
    return xenonite ? applyXenonite(stats, xenonite) : stats;
  }

  /** Skin color as drawn, with the active mods' tint. */
  public get effectiveSkinColor(): number {
    return tintSkinColor(this.skinColor, this.playMods.stats.skinTint);
  }

  /**
   * Name as shown in chat and name tags. Role colors win (owners black,
   * developers orange, moderators purple, supporters blue); below them the
   * world role colors the name green for the world owner and its co-owners.
   */
  public get formattedName(): string {
    if (this.quests.isTitleEnabled("doctor")) return `\`4${this.displayName}\`\``;
    switch (this.role) {
      case PLAYER_ROLE.OWNER:
        return `\`b@${this.displayName}\`\``;
      case PLAYER_ROLE.DEVELOPER:
        return `\`8@${this.displayName}\`\``;
      case PLAYER_ROLE.MODERATOR:
        return `\`5@${this.displayName}\`\``;
      case PLAYER_ROLE.SUPPORTER:
        return `\`e${this.displayName}\`\``;
    }

    if (this.isWorldOwner) return `\`2${this.displayName}\`\``;
    if (this.world?.isWorldAdmin(this.playerId)) return `\`2${this.displayName}\`\``;
    return `\`w${this.displayName}\`\``;
  }

  /** Whether this player owns the world lock of the world they are in. */
  public get isWorldOwner(): boolean {
    return this.world !== null && this.world.getOwnerPlayerId() === this.playerId;
  }

  /** OnSpawn parameters for this player. `local` marks the receiving client's own avatar. */
  public spawnOptions(local: boolean): SpawnOptions {
    const options: SpawnOptions = {
      netID: this.netID,
      userID: this.playerId,
      x: this.state.x,
      y: this.state.y,
      displayName: this.formattedName,
      country: this.country,
      invis: this.state.isGhost ? 1 : 0,
      mstate: this.isModerator && !this.isDeveloper ? 1 : 0,
      smstate: this.isDeveloper ? 1 : 0,
    };
    if (local) options.type = "local";
    return options;
  }

  public sendOnSendToServer(address?: string, port?: number, doorID: string = "", logonMode: LOGON_MODE = LOGON_MODE.WELCOME, token?: number): void {
    this.variants.sendOnSendToServer(address, port, this.playerId, doorID, logonMode, this.tankIDName || this.displayName, token);
  }

  public send(packet: Packet): void {
    try {
      this.peer.send(packet);
    } catch (err) {
      logger.debug({ err, id: this.id }, "dropped packet for disconnected peer");
    }
  }

  public sendBuffer(buffer: Buffer): void {
    this.send(new Packet(buffer, PacketKind.Reliable));
  }

  public disconnect(data?: number): void {
    this.peer.disconnect(data);
  }

  public disconnectNow(data?: number): void {
    this.peer.disconnectNow(data);
  }

  public disconnectLater(data?: number): void {
    this.peer.disconnectLater(data);
  }

  public sendTextBubble(message: string, stacked = true, netID = this.netID): void {
    this.variants.sendOnTalkBubble(netID, message, stacked);
  }

  public sendPlayPositioned(file: string): void {
    this.variants.sendOnPlayPositioned(file, this.netID);
  }

  public sendSfx(file: string, delayMs = 0): void {
    this.actions.sendPlaySfx(file, delayMs);
  }

  public sendInventory(): void {
    this.variants.sendInventoryState(this.inventory);
  }

  public addItemInven(itemId: number, amount = 1, notifyClient = true): number {
    const added = this.inventory.addItem(itemId, amount);
    if (added > 0) {
      if (notifyClient) this.variants.sendModifyItemInventory(itemId, added);
      this.scheduleInventorySave();
    }
    return added;
  }

  public removeItemInven(itemId: number, amount = 1, notifyClient = true): number {
    if (PROTECTED_ITEMS.has(itemId) || itemId <= 0) return 0;
    const wasEquipped = this.inventory.isEquipped(itemId);
    const removed = this.inventory.removeItem(itemId, amount);
    if (removed > 0) {
      if (notifyClient) this.variants.sendModifyItemInventory(itemId, -removed);
      if (wasEquipped && !this.inventory.isEquipped(itemId)) this.onClothesChanged(itemId, false);
      this.scheduleInventorySave();
    }
    return removed;
  }

  public scheduleInventorySave(): void {
    if (this.inventorySaveTimer) clearTimeout(this.inventorySaveTimer);
    this.inventorySaveTimer = setTimeout(() => {
      this.inventorySaveTimer = null;
      void this.saveToDatabase().catch(() => {});
    }, INVENTORY_SAVE_DEBOUNCE_MS);
  }

  /** Whether a synchronous inventory exchange can safely commit without an older save overwriting it. */
  public get canCommitInventoryExchange(): boolean {
    return this.recordLoaded && this.playerId > 0 && this.pendingSaves === 0;
  }

  public async saveToDatabase(): Promise<void> {
    if (this.playerId <= 0 || !this.recordLoaded) return;
    this.pendingSaves++;
    if (this.inventorySaveTimer) {
      clearTimeout(this.inventorySaveTimer);
      this.inventorySaveTimer = null;
    }
    const save = this.saveQueue.then(async () => {
      try {
        this.savedPlaytime = this.playtime;
        this.sessionStartedAt = Date.now();
        await PlayerDB.updateById(this.playerId, {
          inventory: this.inventory.toBuffer(),
          gems: this.gems,
          level: this.level,
          xp: this.xp,
          skin_color: this.skinColor,
          playtime: this.savedPlaytime,
          play_mods: this.playMods.serialize(),
          quest_data: this.quests.serialize(),
        });
      } catch (err) {
        logger.error({ err, playerId: this.playerId }, "failed to save player");
        throw err;
      }
    });
    this.saveQueue = save.catch(() => {});
    try {
      await save;
    } finally {
      this.pendingSaves--;
    }
  }

  public setGems(amount: number, skipAnimation = false): void {
    this.gems = Math.max(0, amount);
    this.variants.sendOnSetBux(this.gems, skipAnimation);
    this.scheduleInventorySave();
  }

  public addGems(amount: number): void {
    if (Number.isSafeInteger(amount) && amount > 0) this.quests?.recordProgress?.("earn_gems", amount);
    this.setGems(this.gems + amount);
  }

  public static requiredXpForLevel(level: number): number {
    return 50 * (level * level + 2);
  }

  public addXp(amount: number): void {
    if (!Number.isFinite(amount) || amount <= 0) return;

    let finalAmount = Math.floor(amount);
    if (finalAmount === 0) return;
    if (this.playMods.has("triple_xp") && Math.random() < 0.1) {
      finalAmount *= 3;
    } else if (this.playMods.has("extra_xp") && Math.random() < 0.25) {
      finalAmount *= 2;
    }

    this.quests?.recordProgress?.("earn_xp", finalAmount);
    if (this.level >= MAX_LEVEL) return;
    this.xp += finalAmount;
    const previousLevel = this.level;
    while (this.level < MAX_LEVEL && this.xp >= Player.requiredXpForLevel(this.level)) {
      this.xp -= Player.requiredXpForLevel(this.level);
      this.level++;
    }
    if (this.level >= MAX_LEVEL) this.xp = 0;

    if (this.level > previousLevel) {
      const message = `${this.displayName} is now level ${this.level}!`;
      if (this.world) {
        this.world.broadcastVariant(Variant.from("OnParticleEffect", 46, [this.state.x + 10, this.state.y + 16]));
        this.world.broadcastVariant(Variant.from("OnTalkBubble", this.netID, message, 0));
        this.world.broadcastVariant(Variant.from("OnConsoleMessage", message));
      }
      this.sendCountryState();
    }
    this.scheduleInventorySave();
  }

  public equipClothes(itemId: number): void {
    if (!this.inventory.hasItem(itemId)) return;
    if (itemId === 3172 && this.tryUseLegalBriefs()) return;

    if (this.inventory.isEquipped(itemId)) {
      this.unequipClothes(itemId);
      return;
    }

    const item = getItem(itemId);
    if (!item) return;

    if (item.type === ActionTypes.ANCES) {
      this.inventory.clothes.ances = itemId;
    } else {
      const slot = itemId === SURGERY_DOCTOR_BLINGIN_CROSS_ID
        ? "necklace"
        : CLOTH_MAP[item.bodyPartType as ClothTypes];
      if (!slot) return;
      this.inventory.clothes[slot] = itemId;
    }

    this.onClothesChanged(itemId, true);
  }

  public unequipClothes(itemId: number): void {
    if (this.inventory.unequipById(itemId)) this.onClothesChanged(itemId, false);
  }

  public tryUseLegalBriefs(): boolean {
    if (!this.playMods.has("malpractice") || !this.inventory.hasItem(3172)) return false;
    if (this.removeItemInven(3172, 1, true) !== 1) return false;
    this.playMods.remove("malpractice");
    this.sendTextBubble("`2Your briefs have stunned the judge!``", true);
    this.variants.sendOnConsoleMessage("You've paid your debt to society! (`$Malpractice`` mod removed)");
    this.sendSfx("audio/dialog_confirm.wav");
    return true;
  }

  private onClothesChanged(itemId: number, equipped: boolean): void {
    const info = getItemInfo(itemId);
    const message = equipped ? info?.func?.add : info?.func?.rem;
    if (message) this.variants.sendOnConsoleMessage(message);

    this.applyPlayMods();
    this.sendClothesToWorld();
    this.sendCharacterState();
    this.sendSfx("audio/change_clothes.wav");
    this.scheduleInventorySave();
  }

  public sendClothesToWorld(): void {
    const skin = this.effectiveSkinColor;
    if (this.world) {
      for (const other of this.world.players) {
        other.variants.sendClothes(this.netID, this.inventory.clothes, skin);
        other.variants.sendOnChangeSkin(this.netID, skin);
      }
    } else {
      this.variants.sendClothes(this.netID, this.inventory.clothes, skin);
    }
  }

  public setHomeWorld(worldName: string | null = null): void {
    this.homeWorld = worldName;
    if (!this.recordLoaded || this.playerId <= 0) return;

    PlayerDB.updateById(this.playerId, { home_world: worldName }).catch((err) =>
      logger.error({ err, playerId: this.playerId }, "failed to save the player home world"),
    );
  }

  public applyPlayMods(): void {
    this.playMods.syncWearables(true);
  }

  public sendCharacterState(): void {
    const buffer = this.variants.buildCharacterState(this.netID, this.characterStats, this.state.characterState, this.punchId);
    this.sendBuffer(buffer);
    this.world?.broadcast(buffer, this.id);
  }

  public customPunchId: number | null = null;

  public get punchId(): number {
    return this.customPunchId ?? getWornPunchEffect(Object.values(this.inventory.clothes)) ?? this.characterStats.punchType;
  }

  public sendCountryState(): void {
    const state = (player: Player) => `${player.country}${player.level >= MAX_LEVEL ? "|maxLevel" : ""}`;

    this.variants.sendOnCountryState(this.netID, state(this));
    if (!this.world) return;
    for (const other of this.world.players) {
      if (other === this) continue;
      other.variants.sendOnCountryState(this.netID, state(this));
      other.variants.sendOnCountryState(other.netID, state(other));
    }
  }

  /**
   * Moves the player into a world, leaving the current one first.
   */
  public async enterWorld(worldName: string, x?: number, y?: number): Promise<void> {
    if (await worldManager.isNuked(worldName)) {
      this.variants.sendOnFailedToEnterWorld();
      this.variants.sendOnConsoleMessage("`4This world has been nuked and is currently unavailable.``");
      return;
    }

    const world = await worldManager.get(worldName);

    if (world.isPlayerBanned(this.playerId)) {
      const banInfo = world.getBanInfo(this.playerId);
      const msg = banInfo?.reason
        ? "`4You are banned from `w" + world.name + "`4. Reason: `w" + banInfo.reason + "`4.``"
        : "`4You are banned from `w" + world.name + "`4.``";
      this.variants.sendOnFailedToEnterWorld();
      this.variants.sendOnConsoleMessage(msg);
      this.sendTextBubble(msg, true);
      return;
    }

    const denial = world.entryDenial(this);
    if (denial) {
      this.variants.sendOnFailedToEnterWorld();
      this.variants.sendOnConsoleMessage(denial);
      this.sendTextBubble(denial, true);
      return;
    }

    if (this.world && this.world !== world) this.world.leave(this);

    await world.enter(this, x, y);
    this.sendInventory();
    this.sendCountryState();
    this.sendSfx("audio/door_open.wav");
    this.applyPlayMods();
    this.variants.sendOnSetFeatureEnableFlags(WORLD_FEATURE_FLAGS);

    this.lastVisitedWorlds = this.lastVisitedWorlds.filter((name) => name !== world.name);
    this.lastVisitedWorlds.push(world.name);
    if (this.lastVisitedWorlds.length > MAX_RECENT_WORLDS) this.lastVisitedWorlds.shift();
  }

  public leaveWorld(sendMenu = true): void {
    const world = this.world;
    if (!world) return;
    world.leave(this);

    if (sendMenu) {
      this.variants.sendOnRequestWorldSelectMenu(this.lastVisitedWorlds, 500, this.homeWorld, this.playerId);
    }
  }

  public respawn(): void {
    if (this.state.isGhost || !this.world) return;

    let target: BlockPosition | undefined = this.world.mainDoor;

    if (this.lastCheckpoint) {
      const block = this.world.getTileAt(this.lastCheckpoint.x, this.lastCheckpoint.y);
      const item = block ? getItem(block.fg || block.bg) : undefined;
      if (item?.type === ActionTypes.CHECKPOINT) {
        target = this.lastCheckpoint;
      } else {
        this.lastCheckpoint = null;
        this.variants.sendVariant(Variant.from({ netID: this.netID, delay: 0 }, "SetRespawnPos", 0));
      }
    }

    const x = (target?.x ?? 0) * 32;
    const y = (target?.y ?? 0) * 32;
    this.state.x = x;
    this.state.y = y;

    this.variants.sendOnSetFreezeState(this.netID, true);
    this.variants.sendOnKilled(this.netID);
    this.variants.sendOnSetPos(this.netID, x, y, 2000);
    this.variants.sendOnSetFreezeState(this.netID, false, 2000);
    this.sendSfx("audio/teleport.wav", 2000);
  }

  public setPosition(x: number, y: number): void {
    this.state.x = x;
    this.state.y = y;
    const packet = Variant.from({ netID: this.netID }, "OnSetPos", [x, y]).parse();
    if (this.world) this.world.broadcast(packet);
    else this.sendBuffer(packet);
  }
}
