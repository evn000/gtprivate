import { NodeENetServer, Packet, PacketKind, type Peer } from "growtopia.wasm";
import EventEmitter from "events";
import dayjs from "dayjs";
import { logger } from "../../utils/logger";
import { Player, PlayerStateFlags } from "../player";
import { Collection } from "../../utils/collection";
import { serverManager } from "./server-manager";
import { ExtendBuffer } from "../../utils/extend-buffer";
import { TextParser } from "../../utils/text-parser";
import { decodeTextPacket } from "../../utils/text-packet";
import { TextColor } from "../../utils/text-color";
import { LOGON_MODE, PACKET_TYPE } from "../../constants";
import { GameUpdatePacket } from "../packets/game-packet";
import { PlayerDB, SessionDB } from "../../database/services";
import { GameMessageMap } from "../network/game-message-handler";
import { handleTankPacket } from "../network/tank-handler";
import { AccountSessions } from "./account-sessions";

const accountSessions = new AccountSessions<Player>();

export interface GameServerEvents {
  "server:started": (data: { port: number; serverLabel: string }) => void;
  "server:stopped": (data: { port: number; serverLabel: string }) => void;
  "player:connect": (player: Player) => void;
  "player:disconnect": (player: Player) => void;
  "player:receive": (player: Player, packet: Packet, channelID: number) => void;
}

export declare interface GameServer {
  on<K extends keyof GameServerEvents>(event: K, listener: GameServerEvents[K]): this;
  off<K extends keyof GameServerEvents>(event: K, listener: GameServerEvents[K]): this;
  once<K extends keyof GameServerEvents>(event: K, listener: GameServerEvents[K]): this;
  emit<K extends keyof GameServerEvents>(event: K, ...args: Parameters<GameServerEvents[K]>): boolean;
}

export class GameServer extends EventEmitter {
  public uptime = 0;
  public host: NodeENetServer;
  public serverLabel: string;
  private packetQueues = new WeakMap<Player, Promise<void>>();
  private closing = new WeakSet<Player>();

  constructor(
    public port: number,
    serverLabel?: string,
    public maxPlayers = 1000,
  ) {
    super();
    this.serverLabel = serverLabel ?? `server-${this.port}`;
    this.host = new NodeENetServer("0.0.0.0", this.port, 1024, 2);
  }

  /** Get players connected to this game server instance from central ServerManager */
  public get players(): Collection<string, Player> {
    return serverManager.getPlayersByServer(this.serverLabel);
  }

  /** Get connected player count for this game server */
  public get playerCount(): number {
    return this.players.size;
  }

  public start(): void {
    this.uptime = dayjs().unix();
    this.host.start();
    this.host.startPolling(15);

    this.onConnect();
    this.onDisconnect();
    this.onReceive();

    this.emit("server:started", { port: this.port, serverLabel: this.serverLabel });
  }

  public stop(): void {
    for (const player of this.players.values()) {
      player.disconnect();
    }
    this.emit("server:stopped", { port: this.port, serverLabel: this.serverLabel });
  }

  /** Broadcast a packet to all connected players on this server instance */
  public broadcast(packet: Packet, ignorePlayerID?: string): void {
    for (const [id, player] of this.players) {
      if (ignorePlayerID !== undefined && id === ignorePlayerID) continue;
      player.send(packet);
    }
  }

  public onConnect(): void {
    this.host.emitter.on("connect", (peer: Peer) => {
      const player = new Player(peer, this.serverLabel, this.port);
      serverManager.registerPlayer(player);

      logger.info({ id: player.id, port: this.port, serverLabel: this.serverLabel, playerCount: this.playerCount }, "peer connected");

      const helloPayload = new Uint8Array([1, 0, 0, 0, 0]);
      const helloPacket = new Packet(helloPayload, PacketKind.Reliable);
      player.send(helloPacket);
      player.addStateStatus(PlayerStateFlags.LOGIN_REQUEST);

      this.emit("player:connect", player);
    });
  }

  public onDisconnect(): void {
    this.host.emitter.on("disconnect", (peer: Peer) => {
      const globalID = `${this.serverLabel}:${peer.id}`;
      const player = serverManager.getPlayerByID(globalID);
      if (player && player.peer === peer) {
        this.closing.add(player);
        serverManager.unregisterPlayer(player);
        void (this.packetQueues.get(player) ?? Promise.resolve()).then(async () => {
          player.leaveWorld(false);
          try {
            await player.saveToDatabase();
            accountSessions.release(player.playerId, player);
          } catch (err) {
            logger.error({ err, playerId: player.playerId }, "account remains locked after failed disconnect save");
          }
          this.emit("player:disconnect", player);
        });
      }
      logger.info({ id: globalID, port: this.port, serverLabel: this.serverLabel, playerCount: this.playerCount }, "peer disconnected");
    });
  }

  public onReceive(): void {
    this.host.emitter.on("receive", (peer: Peer, packet: Packet, channelID: number) => {
      const data = Uint8Array.from(packet.data());
      const globalID = `${this.serverLabel}:${peer.id}`;
      const player = serverManager.getPlayerByID(globalID);
      if (!player || player.peer !== peer || this.closing.has(player)) return;

      const next = (this.packetQueues.get(player) ?? Promise.resolve()).then(async () => {
        if (this.closing.has(player)) return;
        try {
          await this.handlePacket(player, data);
          const eventPacket = new Packet(data, PacketKind.Reliable);
          try {
            this.emit("player:receive", player, eventPacket, channelID);
          } finally {
            eventPacket.free();
          }
        } catch (err) {
          logger.error({ err, id: player.id }, "failed to handle incoming packet");
        }
      });
      this.packetQueues.set(player, next);
    });
  }

  /**
   * Decodes one incoming packet and dispatches it to the text or tank handlers.
   */
  private async handlePacket(player: Player, data: Uint8Array): Promise<void> {
    {
      const buf = new ExtendBuffer(Array.from(data));
      const type = buf.readI32();
      switch (type) {
        case PACKET_TYPE.GENERIC_TEXT:
        case PACKET_TYPE.GAME_MESSAGE:
          const payload = decodeTextPacket(data);
          const text = new TextParser(payload);
          logger.debug({ netID: player.netID, action: text.get("action") || undefined, keys: text.getEntries().map(([key]) => key) }, "text packet received");

          if (text.contains("action") && player.hasStateStatus(PlayerStateFlags.IN_GAME)) {
            const action = text.get("action");

            try {
              const actionFunc = GameMessageMap[action];

              if (actionFunc) {
                await actionFunc(player, text);
              } else {
                throw new Error(`unknown action: ${action}`);
              }
            } catch (e) {
              logger.error(e, "failed to handle action");
            }
          }

          // this is how it handles server static content requests
          if (text.contains("tankIDName") && !text.contains("ltoken") && text.contains("token")) {
            // lift the GDPR chat restriction before the logon is accepted
            player.variants.sendOnOverrideGdprFromServer(Math.max(18, text.getInt("player_age", 0, 18)));
            player.variants.sendSuperMain(text.getInt("protocol", 0, 216));
          }

          if (text.contains("ltoken")) {
            if (!player.hasStateStatus(PlayerStateFlags.LOGIN_REQUEST) || player.hasStateStatus(PlayerStateFlags.IN_GAME)) return;
            const ltoken = text.get("ltoken");
            const success = player.auth.parseLToken(ltoken);

            if (!success || !player.auth.validate()) {
              return player.variants.sendOnConsoleMessage(new TextColor().crazyRed("Invalid login metadata, try again?").str());
            }

            const sessionToken = player.auth.token;
            const session = sessionToken ? await SessionDB.getByToken(sessionToken) : undefined;
            if (!session) {
              return player.variants.sendOnConsoleMessage(new TextColor().crazyRed("Invalid or expired session token, please login again.").str());
            }

            const dbPlayer = await PlayerDB.getById(session.player_id);
            if (!dbPlayer || dbPlayer.name.toLowerCase() !== player.auth.tankIDName.toLowerCase()) {
              player.disconnectLater();
              return;
            }
            player.tankIDName = dbPlayer.name;
            player.displayName = dbPlayer.display_name || dbPlayer.name;
            player.playerId = dbPlayer.id;

            player.removeStateStatus(PlayerStateFlags.LOGIN_REQUEST);
            player.addStateStatus(PlayerStateFlags.ENTERING_GAME);

            // Find optimal target game server dynamically instead of hardcoding
            const optimalServer = serverManager.getOptimalServer("least_connections");
            const targetPort = optimalServer ? optimalServer.port : this.port;
            const targetServerLabel = optimalServer ? optimalServer.serverLabel : this.serverLabel;

            // Prepare sub-server transfer token session with unique database playerId
            const transferSession = player.auth.prepareTransfer({
              playerId: player.playerId,
              sourceServer: this.serverLabel,
              targetServer: targetServerLabel,
              sessionToken,
            });

            player.variants.sendSetHasGrowID(true, player.tankIDName, sessionToken);
            // Send OnSendToServer packet (server address defaults to 127.0.0.1 in dev or configured host)
            player.sendOnSendToServer(undefined, targetPort, "", LOGON_MODE.WELCOME, transferSession.token);
            player.disconnectLater();
          }

          // Handle incoming sub-server transfer validation (after sended OnSendToServer with WELCOME)
          if (text.contains("token") && text.contains("user")) {
            player.auth.parseRaw(payload);
            const token = text.get("token");
            const user = text.get("user");

            player.addStateStatus(PlayerStateFlags.LOGIN_REQUEST);

            const isValidTransfer = !player.hasStateStatus(PlayerStateFlags.IN_GAME) && player.auth.validateSubServerTransfer(token, user, this.serverLabel);
            if (!isValidTransfer) {
              player.variants.sendOnConsoleMessage(new TextColor().crazyRed("Sub-server transfer verification failed or expired.").str());
              player.disconnectLater();
              return;
            }

            const parsedPlayerId = Number(user);
            const transfer = player.auth.transferSession;
            const activeSession = transfer?.sessionToken ? await SessionDB.getByToken(transfer.sessionToken) : undefined;
            if (!Number.isSafeInteger(parsedPlayerId) || parsedPlayerId <= 0 || activeSession?.player_id !== parsedPlayerId) {
              player.disconnectLater();
              return;
            }
            if (!accountSessions.claim(parsedPlayerId, player)) {
              player.variants.sendOnConsoleMessage("`4This account is already online or still saving. Please try again shortly.``");
              player.disconnectLater();
              return;
            }
            player.playerId = parsedPlayerId;
            try {
              const record = await PlayerDB.getById(parsedPlayerId);
              if (!record || record.name.toLowerCase() !== transfer?.tankIDName.toLowerCase()) {
                accountSessions.release(parsedPlayerId, player);
                player.disconnectLater();
                return;
              }
              player.loadFromRecord(record);
              const gameBan = player.quests.gameBan;
              if (gameBan) {
                const remaining = Math.max(1, Math.ceil((gameBan.expiresAt - Date.now()) / 1000));
                player.variants.sendOnConsoleMessage(`\`4Your account is game-banned for ${remaining}s. Reason: ${gameBan.reason}\`\``);
                accountSessions.release(parsedPlayerId, player);
                player.disconnectLater();
                return;
              }
            } catch (err) {
              accountSessions.release(parsedPlayerId, player);
              player.disconnectLater();
              throw err;
            }
            player.removeStateStatus(PlayerStateFlags.LOGIN_REQUEST);
            player.addStateStatus(PlayerStateFlags.IN_GAME);

            // the client treats the connection as a guest (chat disabled, no
            // profile) until it is told the GrowID it is logged in with
            const savedToken = player.auth.metadata.tankIDPass || player.auth.transferSession?.sessionToken || "";
            player.variants.sendSetHasGrowID(true, player.tankIDName, savedToken);
            player.variants.sendOnSetFeatureEnableFlags();
            logger.info({ id: player.id, playerId: player.playerId, name: player.tankIDName }, "player sub-server transfer verified successfully");
          }

          break;

        case PACKET_TYPE.GAME_PACKET:
          if (!player.hasStateStatus(PlayerStateFlags.IN_GAME)) break;
          await handleTankPacket(player, GameUpdatePacket.fromExtendBuffer(buf));
          break;
      }

    }
  }
}
