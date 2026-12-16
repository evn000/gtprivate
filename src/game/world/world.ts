import { Packet, PacketKind, TextPacket } from "growtopia.wasm";
import { PACKET_TYPE, TANK_PACKET_TYPE } from "../../constants";
import { ExtendBuffer } from "../../utils/extend-buffer";
import { logger } from "../../utils/logger";
import { Collection } from "../../utils/collection";
import { clearMagplantRemote, collectMagplantDrop } from "./magplant";
import { cancelTrade } from "../network/trade";
import { PlayerDB } from "../../database/services/player-db";
import { GameUpdatePacket } from "../packets/game-packet";
import { int32, Variant } from "../packets/variants";
import { getItem } from "../item/item-utils";
import type { Player } from "../player";
import { serverManager } from "../server/server-manager";
import { tileFrom } from "./tiles";
import { upgradeXenonite } from "./tiles/xenonite-tile";
import { isAntigravityActive } from "./tiles/antigravity-tile";
import { DEFAULT_MUSIC_BPM, ActionTypes, CLIENT_UNAMPLIFIED_MUSIC_TYPE, ITEM_ID, JAMMERS, MUSIC_BLOCKS, LockPermission, SIGNAL_JAMMER, TileFlags, WEATHER_CLEAR, WORLD_DATA_VERSION } from "./constants";
import type { DroppedItem, TileData, WorldData, XenoniteSettings } from "./types";

export interface DropOptions {
  origin?: "block" | "harvest";
  tree?: boolean;
  noSimilar?: boolean;
}

export interface WorldBanEntry {
  playerId: number;
  name: string;
  reason: string;
  bannedBy: number;
  expiresAt: number;
}

interface MusicSource {
  file: string;
  x: number;
  y: number;
  radius: number;
  amplified: boolean;
  native: boolean;
  key: string;
}

export class World {
  private nextNetId = 1;

  constructor(public data: WorldData) {}

  public get name(): string {
    return this.data.name;
  }

  public get width(): number {
    return this.data.width;
  }

  public get height(): number {
    return this.data.height;
  }

  public banPlayer(playerId: number, name: string, reason: string, bannedBy: number): void {
    this.data.worldBans = (this.data.worldBans ?? []).filter((entry) => entry.playerId !== playerId && entry.expiresAt > Date.now());
    this.data.worldBans.push({ playerId, name, reason, bannedBy, expiresAt: Date.now() + 3_600_000 });
    this.markDirty();
  }

  public unbanPlayer(playerId: number): boolean {
    const entries = this.data.worldBans ?? [];
    const remaining = entries.filter((entry) => entry.playerId !== playerId);
    if (remaining.length === entries.length) return false;
    this.data.worldBans = remaining;
    this.markDirty();
    return true;
  }

  public unbanAllPlayers(): number {
    const count = (this.data.worldBans ?? []).filter((entry) => entry.expiresAt > Date.now()).length;
    if (this.data.worldBans?.length) {
      this.data.worldBans = [];
      this.markDirty();
    }
    return count;
  }

  public isPlayerBanned(playerId: number): boolean {
    return this.getBanInfo(playerId) !== undefined;
  }

  public getBanInfo(playerId: number): WorldBanEntry | undefined {
    const entry = this.data.worldBans?.find((ban) => ban.playerId === playerId);
    if (entry && entry.expiresAt <= Date.now()) {
      this.unbanPlayer(playerId);
      return undefined;
    }
    return entry;
  }

  private xenoniteCache: XenoniteSettings | null | undefined;

  public xenoniteSettings(): XenoniteSettings | undefined {
    if (this.xenoniteCache === undefined) {
      const crystal = this.data.blocks.find((block) => getItem(block.fg)?.type === ActionTypes.XENONITE);
      if (crystal?.xenonite) {
        crystal.xenonite = upgradeXenonite(crystal.xenonite as XenoniteSettings & { mods?: number; powerups?: number });
      }
      this.xenoniteCache = crystal?.xenonite ?? null;
    }
    return this.xenoniteCache ?? undefined;
  }

  public invalidateXenonite(): void {
    this.xenoniteCache = undefined;
  }

  private musicCache: MusicSource[] | undefined;
  private musicPlaybackCache: MusicSource[] | undefined;
  private musicStreams: Collection<number, string> = new Collection();
  private musicRelayed: Collection<number, string> = new Collection();
  private musicSyncAt: Collection<number, number> = new Collection();
  private worldPlayers: Collection<string, Player> = new Collection();

  public get players(): Player[] {
    return this.worldPlayers.toArray();
  }

  public get mainDoor(): TileData | undefined {
    return this.data.blocks.find((block) => block.fg === ITEM_ID.MAIN_DOOR);
  }

  public entryDenial(player: Player): string | undefined {
    if (!player.isModerator && this.isPlayerBanned(player.playerId)) {
      const reason = this.getBanInfo(player.playerId)?.reason;
      return reason
        ? `\`4You are banned from \`w${this.name}\`4. Reason: \`w${reason}\`4.\`\``
        : `\`4You are banned from \`w${this.name}\`4.\`\``;
    }

    const index = this.data.worldLockIndex;
    const lock = index === undefined ? undefined : this.getTileByIndex(index);
    const minLevel = lock?.worldLockData?.minLevel ?? 1;
    if (minLevel <= 1 || player.level >= minLevel || player.isModerator) return undefined;
    if (lock?.lock && (lock.lock.ownerPlayerId === player.playerId || lock.lock.adminIds.includes(player.playerId))) return undefined;
    return `\`4You need to be level \`w${minLevel}\`4 to enter \`w${this.name}\`4.\`\``;
  }

  public get musicBpm(): number {
    const index = this.data.worldLockIndex;
    const lock = index === undefined ? undefined : this.getTileByIndex(index);
    return lock?.worldLockData?.bpm ?? DEFAULT_MUSIC_BPM;
  }

  public sendParticleEffect(effectId: number, x: number, y: number, delayMs = 0): void {
    this.broadcast(
      GameUpdatePacket.create({
        type: TANK_PACKET_TYPE.SEND_PARTICLE_EFFECT,
        netID: effectId,
        speedY: effectId,
        posX: x,
        posY: y,
        float_var: delayMs,
      }).parse()!,
    );
  }

  public sendItemEffect(itemId: number, user: Player, target: Player): void {
    this.broadcast(
      GameUpdatePacket.create({
        type: TANK_PACKET_TYPE.ITEM_EFFECT,
        buildRange: 5,
        targetNetID: target.netID,
        tileX: itemId,
        tileY: user.netID,
        posX: user.state.x + 10,
        posY: user.state.y + 16,
      }).parse()!,
    );
  }

  public sendItemEffectToTile(itemId: number, user: Player, tile: TileData): void {
    this.broadcastVariant(Variant.from(
      "OnItemEffect", 4, int32(itemId), int32(1), [0, 0],
      [tile.x * 32 + 16, tile.y * 32 + 16], int32(user.netID),
    ));
  }

  public getTileAt(x: number, y: number): TileData | undefined {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return undefined;
    return this.data.blocks[x + y * this.width];
  }

  public isSolid(x: number, y: number): boolean {
    const tile = this.getTileAt(x, y);
    if (!tile) return true;
    if (!tile.fg) return false;

    const item = getItem(tile.fg);
    if (!item) return false;

    const collision = item.collisionType ?? 0;
    if (collision === 1) return true;
    if (collision === 3 && (tile.flags & TileFlags.OPEN) === 0) return true;
    if (collision === 4 && (tile.flags & TileFlags.OPEN) === 0) return true;

    return false;
  }

  public getTileByIndex(index: number): TileData | undefined {
    return this.data.blocks[index];
  }

  private modifierCache: { worldMods: string[]; signalJammed: boolean } | undefined;

  private get modifierState(): { worldMods: string[]; signalJammed: boolean } {
    if (!this.modifierCache) {
      const mods = new Set<string>();
      let signalJammed = false;
      for (const block of this.data.blocks) {
        if ((block.flags & TileFlags.OPEN) === 0) continue;
        const label = JAMMERS.get(block.fg);
        if (label) mods.add(label);
        if (block.fg === SIGNAL_JAMMER) signalJammed = true;
      }
      if (isAntigravityActive(this)) mods.add("ANTIGRAVITY");
      this.modifierCache = { worldMods: [...mods], signalJammed };
    }
    return this.modifierCache;
  }

  public get worldMods(): string[] {
    return [...this.modifierState.worldMods];
  }

  public get signalJammed(): boolean {
    return this.modifierState.signalJammed;
  }

  public markDirty(): void {
    this.modifierCache = undefined;
    void import("./world-manager").then(({ worldManager }) => worldManager.markDirty(this));
  }

  public broadcast(buffer: Buffer, exceptPlayerId?: string): void {
    for (const player of this.players) {
      if (exceptPlayerId !== undefined && player.id === exceptPlayerId) continue;
      player.send(new Packet(buffer, PacketKind.Reliable));
    }
  }

  public broadcastVariant(variant: Variant, exceptPlayerId?: string): void {
    this.broadcast(variant.parse(), exceptPlayerId);
  }

  public playPositioned(file: string, netID: number): void {
    this.broadcastVariant(Variant.from({ netID }, "OnPlayPositioned", file));
  }

  public playSfx(file: string, delayMs = 0): void {
    this.broadcast(TextPacket.from(PACKET_TYPE.GAME_MESSAGE, "action|play_sfx", `file|${file}`, `delayMS|${delayMs}`).parse());
  }

  public serialize(viewer?: Player): Buffer {
    const name = this.name;
    const header = new ExtendBuffer(0);
    header.writeU16(WORLD_DATA_VERSION);
    header.writeU32(WORLD_DATA_VERSION > 0 ? 0x40 : 0);
    header.writeString(name);
    header.writeU32(this.width);
    header.writeU32(this.height);
    header.writeU32(this.width * this.height);
    header.writeBytes(Buffer.alloc(5));

    const tiles = new ExtendBuffer(0);
    for (const block of this.data.blocks) {
      tiles.writeBytes(tileFrom(this, block, undefined, undefined, viewer).parse().data);
    }

    const tail = new ExtendBuffer(0);
    tail.writeBytes(Buffer.alloc(12));

    const dropped = this.data.dropped;
    tail.writeU32(dropped.items.length);
    tail.writeU32(dropped.uid);
    for (const item of dropped.items) {
      tail.writeU16(item.id);
      tail.writeFloat(item.x);
      tail.writeFloat(item.y);
      tail.writeU8(item.amount < 0 ? 0 : Math.min(item.amount, 255));
      tail.writeU8(0);
      tail.writeU32(item.uid);
    }

    if (WORLD_DATA_VERSION >= 0x19) {
      tail.writeU16(this.data.weather.id);
      tail.writeU16(0);
      tail.writeU16(this.data.weather.id);
      tail.writeBytes(Buffer.alloc(6));
    } else if (WORLD_DATA_VERSION > 0) {
      tail.writeU16(this.data.weather.id);
      tail.writeU16(this.data.weather.id === WEATHER_CLEAR ? 0 : 1);
      tail.writeU32(0);
      tail.writeU32(0);
    }

    return Buffer.concat([header.toBuffer(), tiles.toBuffer(), tail.toBuffer()]);
  }

  private syncMusicTiles(player: Player): void {
    const lockIndex = this.data.worldLockIndex;
    const lockTile = lockIndex === undefined ? undefined : this.getTileByIndex(lockIndex);
    const lockData = lockTile?.worldLockData;
    if (!lockTile || !lockData || (!lockData.invisMusicBlocks && !lockData.customMusicBlocksDisabled)) return;

    player.send(
      new Packet(
        GameUpdatePacket.create({
          type: TANK_PACKET_TYPE.SEND_TILE_UPDATE_DATA,
          tileX: lockTile.x,
          tileY: lockTile.y,
          extraData: Array.from(tileFrom(this, lockTile, undefined, undefined, player).parse().data),
        }).parse()!,
        PacketKind.Reliable,
      ),
    );

    const actor = this.players.find((other) => other !== player) ?? this.players[0];

    for (const block of this.data.blocks) {
      if (getItem(block.fg)?.type !== ActionTypes.SHEET_MUSIC) continue;

      player.send(
        new Packet(
          GameUpdatePacket.create({
            type: TANK_PACKET_TYPE.TILE_CHANGE_REQUEST,
            netID: actor?.netID ?? 0,
            itemID: 0,
            tileX: block.x,
            tileY: block.y,
          }).parse()!,
          PacketKind.Reliable,
        ),
      );
      player.send(
        new Packet(
          GameUpdatePacket.create({
            type: TANK_PACKET_TYPE.TILE_CHANGE_REQUEST,
            netID: actor?.netID ?? 0,
            itemID: block.fg,
            tileX: block.x,
            tileY: block.y,
          }).parse()!,
          PacketKind.Reliable,
        ),
      );
    }
  }

  public refreshNameColors(): void {
    for (const player of this.players) {
      this.broadcastVariant(Variant.from({ netID: player.netID }, "OnNameChanged", player.formattedName));
    }
  }

  public invalidateMusic(): void {
    this.musicCache = undefined;
    this.musicPlaybackCache = undefined;
  }

  private musicSources(): MusicSource[] {
    if (this.musicCache !== undefined) return this.musicCache;

    const sources: MusicSource[] = [];
    for (const block of this.data.blocks) {
      if ((block.flags & TileFlags.OPEN) === 0) continue;
      if ((block.flags & TileFlags.SILENCED) !== 0) continue;
      if (!MUSIC_BLOCKS.has(block.fg)) continue;

      const item = getItem(block.fg);
      const file = item?.extraFile;
      if (!file?.startsWith("audio/")) continue;

      const amplifier = this.getTileAt(block.x + 1, block.y);
      const amplified = amplifier !== undefined && (amplifier.flags & TileFlags.OPEN) !== 0 && getItem(amplifier.fg)?.id === ITEM_ID.MUSIC_AMPLIFIER;
      sources.push({
        file,
        x: block.x,
        y: block.y,
        radius: Math.max(item?.audioVolume ?? 0, 384),
        amplified,
        native: item?.type !== CLIENT_UNAMPLIFIED_MUSIC_TYPE,
        key: `${block.x},${block.y},${file}`,
      });
    }

    this.musicCache = sources;
    return sources;
  }

  private musicPlaybackSources(): MusicSource[] {
    if (this.musicPlaybackCache !== undefined) return this.musicPlaybackCache;
    this.musicPlaybackCache = this.musicSources().filter((source) => !source.native);
    return this.musicPlaybackCache;
  }

  public syncMusic(movingPlayer?: Player): void {
    const now = Date.now();
    if (movingPlayer) {
      const lastCheck = this.musicSyncAt.get(movingPlayer.playerId) ?? 0;
      if (now - lastCheck < 100) return;
      this.musicSyncAt.set(movingPlayer.playerId, now);
    }

    const sources = this.musicPlaybackSources();
    const players = movingPlayer ? [movingPlayer] : this.players;
    for (const player of players) {
      if (player.world !== this) continue;

      let wanted: string | undefined;
      let key: string | undefined;
      for (const source of sources) {
        if (source.amplified) {
          wanted = source.file;
          key = source.key;
          break;
        }
        if (this.musicRelayed.get(player.playerId) === source.key) {
          const dx = player.state.x - (source.x * 32 + 16);
          const dy = player.state.y - (source.y * 32 + 16);
          if (Math.hypot(dx, dy) <= source.radius) {
            wanted = source.file;
            key = source.key;
          }
        }
      }

      const current = this.musicStreams.get(player.playerId);
      if (wanted === current) continue;

      if (wanted === undefined) {
        this.musicStreams.delete(player.playerId);
        player.actions.sendPlayMusic("");
        continue;
      }

      this.musicStreams.set(player.playerId, wanted);
      if (key !== undefined) this.musicRelayed.set(player.playerId, key);
      player.actions.sendPlayMusic(wanted);
    }
  }

  public stopMusicFor(player: Player): void {
    this.musicRelayed.delete(player.playerId);
    if (!this.musicStreams.delete(player.playerId)) return;
    player.actions.sendPlayMusic("");
  }

  public async enter(player: Player, x?: number, y?: number): Promise<void> {
    const door = this.mainDoor;
    const tileX = x ?? door?.x ?? 0;
    const tileY = y ?? door?.y ?? 0;

    player.world = this;
    this.worldPlayers.set(player.id, player);
    player.netID = this.nextNetId++;
    player.state.world.name = this.name;
    player.state.x = tileX * 32;
    player.state.y = tileY * 32;
    player.lastCheckpoint = null;

    player.send(
      new Packet(
        GameUpdatePacket.create({
          type: TANK_PACKET_TYPE.SEND_MAP_DATA,
          flags: 8,
          extraData: Array.from(this.serialize(player)),
        }).parse()!,
        PacketKind.Reliable,
      ),
    );

    if (this.xenoniteSettings()) player.playMods.add("xenonite");

    player.variants.sendOnSetCurrentWeather(this.data.weather.id);
    player.variants.sendOnEmoticonDataChanged();
    player.variants.sendOnSpawn(player.spawnOptions(true));
    player.variants.sendOnSetPos(player.netID, player.state.x, player.state.y);
    player.variants.sendClothes(player.netID, player.inventory.clothes, player.effectiveSkinColor);
    player.sendBuffer(player.variants.buildCharacterState(player.netID, player.characterStats, player.state.characterState, player.punchId));

    const mods = this.worldMods.map((mod) => ` \`0[\`2${mod}\`\`\`0]\`\``).join("");
    player.variants.sendOnConsoleMessage(`World \`w${this.name}\`\`${mods} entered.  There are \`w${this.players.length - 1}\`\` other people here, \`w${serverManager.getTotalPlayersCount()}\`\` online.`);

    const ownerName = await this.getOwnerName();
    if (ownerName) {
      player.variants.sendOnConsoleMessage(`\`p[\`0${this.name} \`oWorld Locked by ${ownerName}\`#]`);
    }

    const others = this.players.filter((other) => other !== player);
    const othersCount = others.length;
    const joinMessage = `\`5<${player.formattedName}\`\` entered, \`w${othersCount}\`\` others here>\`\``;
    const announceJoin = othersCount >= 1 && othersCount <= 14 && !player.state.isGhost;

    for (const other of others) {
      other.variants.sendOnSpawn(player.spawnOptions(false));
      other.variants.sendClothes(player.netID, player.inventory.clothes, player.effectiveSkinColor);
      other.sendBuffer(other.variants.buildCharacterState(player.netID, player.characterStats, player.state.characterState, player.punchId));
      if (announceJoin) {
        other.variants.sendOnConsoleMessage(joinMessage);
        other.variants.sendOnTalkBubble(player.netID, joinMessage, true);
      }
      other.actions.sendPlaySfx("audio/door_open.wav");

      player.variants.sendOnSpawn(other.spawnOptions(false));
      player.variants.sendClothes(other.netID, other.inventory.clothes, other.effectiveSkinColor);
      player.sendBuffer(player.variants.buildCharacterState(other.netID, other.characterStats, other.state.characterState, other.punchId));
    }

    this.syncMusicTiles(player);
    this.musicStreams.delete(player.playerId);
    this.musicRelayed.delete(player.playerId);
    this.syncMusic(player);

    logger.debug({ player: player.tankIDName, world: this.name, players: othersCount + 1 }, "player entered world");
  }

  public leave(player: Player): void {
    if (player.world !== this) return;
    cancelTrade(player);
    clearMagplantRemote(player);
    this.worldPlayers.delete(player.id);
    this.musicSyncAt.delete(player.playerId);

    const leftNetId = player.netID;
    const leftName = player.formattedName;
    this.stopMusicFor(player);
    player.world = null;
    player.netID = 0;
    player.geiger = null;
    player.playMods.remove("xenonite");
    player.state.world.name = "";
    player.lastCheckpoint = null;
    player.actions.sendPlaySfx("audio/door_shut.wav");

    const remaining = this.players.length;
    const leaveMessage = `\`5<${leftName}\`\` left, \`w${remaining}\`\` others here>\`\``;

    for (const other of this.players) {
      other.variants.sendOnRemove(leftNetId, player.playerId);
      other.variants.sendOnConsoleMessage(leaveMessage);
      other.variants.sendOnTalkBubble(player.netID, leaveMessage, true);
      other.actions.sendPlaySfx("audio/door_shut.wav");
    }

    if (remaining === 0) {
      void import("./world-manager").then(({ worldManager }) => worldManager.unloadIfEmpty(this));
    }
  }

  public drop(player: Player, x: number, y: number, id: number, amount: number, { tree, noSimilar, origin }: DropOptions = {}): void {
    if (origin === "block" || origin === "harvest") amount = collectMagplantDrop(this, id, amount, { x, y });
    if (amount <= 0) return;
    const tank = GameUpdatePacket.create({
      type: TANK_PACKET_TYPE.ITEM_CHANGE_OBJECT,
      netID: -1,
      targetNetID: tree ? -1 : player.netID,
      itemID: id,
      posX: x,
      posY: y,
    });

    const blockX = Math.trunc(x / 32);
    const blockY = Math.trunc(y / 32);

    const isFish = getItem(id)?.type === ActionTypes.PETFISH;
    const forceNoSimilar = noSimilar || isFish;

    const similarDrops = forceNoSimilar
      ? []
      : this.data.dropped.items.filter((item) => item.id === id && item.block.x === blockX && item.block.y === blockY).sort((a, b) => a.amount - b.amount);
    const similarDrop = similarDrops[0];

    if (similarDrop && similarDrop.amount < 200) {
      if (similarDrop.amount + amount > 200) {
        const extra = similarDrop.amount + amount - 200;
        amount = 0;
        similarDrop.amount = 200;
        this.drop(player, x, y, id, extra, { tree: true });
      }

      tank.data.netID = -3;
      tank.data.targetNetID = similarDrop.uid;
      tank.data.posX = similarDrop.x;
      tank.data.posY = similarDrop.y;

      amount += similarDrop.amount;
      similarDrop.amount = amount;
    } else {
      this.data.dropped.items.push({
        id,
        amount,
        x,
        y,
        uid: ++this.data.dropped.uid,
        block: { x: blockX, y: blockY },
      });
    }

    const buffer = tank.parse()!;
    buffer.writeFloatLE(amount, 20);

    this.broadcast(buffer);
    this.markDirty();
  }

  public removeDrop(uid: number, picker?: Player): boolean {
    const droppedItem = this.data.dropped.items.find((item) => item.uid === uid);
    if (!droppedItem) return false;

    this.broadcast(
      GameUpdatePacket.create({
        type: TANK_PACKET_TYPE.ITEM_CHANGE_OBJECT,
        netID: picker?.netID ?? -1,
        targetNetID: -1,
        itemID: uid,
      }).parse()!,
    );

    this.data.dropped.items = this.data.dropped.items.filter((item) => item.uid !== uid);
    this.markDirty();
    return true;
  }

  public collect(player: Player, uid: number): void {
    const droppedItem = this.data.dropped.items.find((item) => item.uid === uid);
    if (!droppedItem) return;

    const itemMeta = getItem(droppedItem.id);
    if ((itemMeta?.id ?? 0) <= 1) return;

    const owned = player.inventory.getAmount(droppedItem.id);
    const isGems = droppedItem.id === ITEM_ID.GEMS;
    const isFish = itemMeta?.type === ActionTypes.PETFISH;

    if (!isGems && ((owned === 0 && player.inventory.isFull) || owned >= 200)) return;
    if (isFish && owned > 0) return;

    this.removeDrop(uid, player);

    if (isGems) {
      player.addGems(droppedItem.amount);
    } else if (isFish) {
      player.addItemInven(droppedItem.id, droppedItem.amount, false);
      player.variants.sendOnConsoleMessage(`Collected \`w${droppedItem.amount} lb. ${itemMeta?.name}\`\`.`);
    } else if (owned + droppedItem.amount > 200) {
      const extra = owned + droppedItem.amount - 200;
      player.variants.sendOnConsoleMessage(`Collected \`w${200 - owned} ${itemMeta?.name}\`\`.`);
      player.addItemInven(droppedItem.id, 200 - owned, false);
      this.drop(player, droppedItem.x, droppedItem.y, droppedItem.id, extra, { noSimilar: true, tree: true });
    } else {
      player.addItemInven(droppedItem.id, droppedItem.amount, false);
      player.variants.sendOnConsoleMessage(`Collected \`w${droppedItem.amount} ${itemMeta?.name}\`\`.`);
    }
  }

  public clearDrops(): void {
    this.data.dropped = { uid: 0, items: [] };
  }

  public dropsAt(blockX: number, blockY: number): DroppedItem[] {
    return this.data.dropped.items.filter((item) => item.block.x === blockX && item.block.y === blockY);
  }

  /** Wrench configuration is private even when a lock is marked public. */
  public hasTileWrenchPermission(player: Player, tile: TileData): boolean {
    const playerId = player.playerId;
    const lock = tile.lock ?? (tile.lockedBy
      ? this.getTileAt(tile.lockedBy.parentX, tile.lockedBy.parentY)?.lock
      : undefined);
    if (lock) return lock.ownerPlayerId === playerId || lock.adminIds.includes(playerId);

    const worldLockIndex = this.data.worldLockIndex;
    if (worldLockIndex === undefined) return true;
    const worldLock = this.getTileByIndex(worldLockIndex)?.lock;
    if (!worldLock) return true;
    return worldLock.ownerPlayerId === playerId || worldLock.adminIds.includes(playerId);
  }

  public async hasTilePermission(player: Player, tile: TileData, permissionType: LockPermission): Promise<boolean> {
    if (player.isDeveloper) return true;
    const playerId = player.playerId;

    if (tile.lock) {
      return playerId === tile.lock.ownerPlayerId;
    }

    if (tile.lockedBy) {
      const owningLock = this.getTileAt(tile.lockedBy.parentX, tile.lockedBy.parentY);
      if (owningLock?.lock) {
        if (owningLock.lock.ownerPlayerId === playerId) return true;

        if (owningLock.lock.adminIds.includes(playerId)) {
          if (owningLock.lock.adminLimited) {
            return (owningLock.lock.permission & permissionType) !== 0 || owningLock.lock.permission === permissionType;
          }
          return true;
        }

        if (owningLock.flags & TileFlags.PUBLIC) {
          return (owningLock.lock.permission & permissionType) !== 0 || owningLock.lock.permission === permissionType;
        }
      }
      return permissionType === LockPermission.NONE;
    }

    if (this.data.worldLockIndex !== undefined) {
      const worldLock = this.getTileByIndex(this.data.worldLockIndex);
      if (worldLock?.lock) {
        if (worldLock.flags & TileFlags.PUBLIC) return true;
        if (worldLock.lock.adminIds.includes(playerId)) return true;
        if (worldLock.lock.ownerPlayerId === playerId) return true;
        return permissionType === LockPermission.NONE;
      }
    }

    return true;
  }

  public isWorldAdmin(playerId: number): boolean {
    if (this.data.worldLockIndex === undefined) return false;
    const worldLock = this.getTileByIndex(this.data.worldLockIndex);
    return worldLock?.lock?.adminIds.includes(playerId) ?? false;
  }

  public getOwnerPlayerId(): number | undefined {
    if (this.data.worldLockIndex === undefined) return undefined;
    const lock = this.getTileByIndex(this.data.worldLockIndex);
    return lock?.lock && lock.worldLockData ? lock.lock.ownerPlayerId : undefined;
  }

  public async getOwnerName(): Promise<string | undefined> {
    const ownerId = this.getOwnerPlayerId();
    if (ownerId === undefined) return undefined;
    const owner = await PlayerDB.getById(ownerId);
    return owner?.display_name ?? owner?.name;
  }

  public getTileOwnerPlayerId(tile: TileData): number | undefined {
    if (tile.lockedBy) {
      const owningLock = this.getTileAt(tile.lockedBy.parentX, tile.lockedBy.parentY);
      return owningLock?.lock?.ownerPlayerId;
    }
    if (tile.lock) return tile.lock.ownerPlayerId;
    return this.getOwnerPlayerId();
  }

  public async getTileOwnerName(tile: TileData): Promise<string | undefined> {
    const ownerId = this.getTileOwnerPlayerId(tile);
    if (ownerId === undefined) return undefined;
    const owner = await PlayerDB.getById(ownerId);
    return owner?.display_name ?? owner?.name;
  }
}
