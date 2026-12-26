import {
  GhostReplicaAI,
  type ConnectionState,
  type GhostVisualState,
  type PausedReason,
  type PlayerSummary,
  type RoomPlayerBoostChangedPayload,
  type RoomPlayersProgressPayload,
  type RoomStateSnapshot,
} from "shared";
import {
  clearHostSession,
  getStoredHostSession,
  SocketClient,
} from "../net/SocketClient";
import { ClockSync } from "../net/ClockSync";
import type { HostView } from "../view/types";
import { loadHostView } from "../view/loadView";
import { getViewMode, setViewMode } from "../view/viewMode";
import { HostConsolePanel } from "./HostConsolePanel";
import { HostStageOverlay, rankLive } from "./HostStageOverlay";
import { MusicPlayer, sfx } from "../game/audio";

/** 超過這個人數就只顯示領先者與剛出事的人的名牌。 */
const LABEL_FOCUS_THRESHOLD = 20;
const LABEL_FOCUS_LEADERS = 5;
/** 被抓／出局／抵達的玩家名牌在大螢幕上多亮幾秒。 */
const LABEL_HIGHLIGHT_MS = 4000;

const RETRY_DELAY_MS = 2000;

/** 主辦方主控台的頂層控制器：建立房間、串接 HostView（3D 鳥瞰或 2D 賽道）與 HostConsolePanel（側邊欄）。 */
export class HostController {
  private readonly container: HTMLElement;
  private readonly socketClient = new SocketClient();
  private readonly clock = new ClockSync();
  private readonly ghostReplica = new GhostReplicaAI(0);
  private readonly music = new MusicPlayer(() =>
    this.panel?.showMusicPlaybackError(),
  );
  private readonly players = new Map<string, PlayerSummary>();
  /** 上一幀每位玩家的勝負狀態，用來偵測「剛出局／剛抵達」的那一瞬間好放特效。 */
  private readonly lastOutcome = new Map<
    string,
    "active" | "eliminated" | "finished"
  >();

  private scene: HostView | null = null;
  private readonly viewMode = getViewMode();
  private createView!: (container: HTMLElement) => HostView;
  private panel: HostConsolePanel | null = null;
  private overlay: HostStageOverlay | null = null;
  private pausedReason: PausedReason | undefined;
  /** playerId -> 名牌強制顯示到什麼時候（performance.now()）。 */
  private readonly highlightedUntil = new Map<string, number>();
  private roomCode = "";
  private playersDirty = false;
  /** 避免開場運鏡＋倒數播放期間被連點「開始遊戲」重複觸發。 */
  private startSequenceActive = false;
  /** 按下開始後收起開局前的 QR 大卡，回到 WAITING（重新開始）或開始失敗時再打開。 */
  private lobbyDismissed = false;
  private currentPhase: RoomStateSnapshot["phase"] = "WAITING";
  private currentGhost: GhostVisualState | null = null;
  private connectionState: ConnectionState = "connecting";
  private sessionNotice = "";
  private resumeInFlight = false;

  constructor(container: HTMLElement) {
    this.container = container;
    this.wireSocketEvents();
    this.socketClient.onConnectionState((state) =>
      this.setConnectionState(state),
    );
    this.socketClient.onReconnect(() => void this.resumeSession());
    void this.clock.calibrate(() => this.socketClient.serverNow());
    void this.createRoom();
    requestAnimationFrame(() => this.loop());
  }

  private async createRoom(): Promise<void> {
    this.showStatus("正在載入畫面…");
    // 要在連上房間之前載好：之後的廣播需要場景已經存在。
    try {
      this.createView = await loadHostView(this.viewMode);
    } catch {
      this.showStatus("畫面載入失敗，請重新整理頁面再試一次。");
      return;
    }
    this.showStatus("正在連線伺服器…");
    const storedSession = getStoredHostSession();
    if (storedSession) {
      this.socketClient.setHostSession(storedSession);
      // 只有伺服器明確說房間失效才開新房；逾時就一直重試，免得把玩家留在舊房間。
      const resumed = await this.withRetry(() =>
        this.socketClient.resumeHostRoom(),
      );
      if (resumed.ok) {
        this.roomCode = resumed.roomCode;
        this.setupRoom(resumed.snapshot);
        return;
      }
      clearHostSession();
      this.sessionNotice = "原房間已失效，已建立新房間，請玩家重新掃描";
    }

    const ack = await this.withRetry(() => this.socketClient.createRoom({}));
    if (!ack.ok) {
      this.container.innerHTML = `<div style="color:#fff;padding:24px;font-size:18px;">建立房間失敗，請重新整理頁面再試一次。</div>`;
      return;
    }
    this.roomCode = ack.roomCode;
    this.socketClient.setHostSession({
      roomCode: ack.roomCode,
      sessionToken: ack.hostSessionToken,
    });
    this.setupRoom(ack.snapshot);
  }

  private async withRetry<T>(request: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await request();
      } catch {
        this.showStatus("伺服器沒有回應，重試中…");
        this.socketClient.reconnect();
        await new Promise((resolve) =>
          window.setTimeout(resolve, RETRY_DELAY_MS),
        );
      }
    }
  }

  private showStatus(message: string): void {
    if (this.panel) {
      this.panel.showConnectionError(message);
      return;
    }
    this.container.innerHTML = `<div style="color:#fff;padding:24px;font-size:18px;"></div>`;
    this.container.firstElementChild!.textContent = message;
  }

  private closeRoomAndReload(): void {
    void this.socketClient
      .closeRoom()
      .then((ack) => {
        // 關房失敗時舊房可能還在，保留 session 讓重新整理後由 createRoom() 判斷要恢復還是開新房。
        if (ack.ok) clearHostSession();
        location.reload();
      })
      .catch(() => {
        this.panel?.resetNewRoomButton();
        this.panel?.showConnectionError("連線逾時，請稍候再試");
      });
  }

  private setupRoom(snapshot: RoomStateSnapshot): void {
    const viewport = document.createElement("div");
    viewport.className = "host-viewport";
    this.container.replaceChildren();
    this.container.appendChild(viewport);
    this.scene = this.createView(viewport);
    // 主控台用 2D 時，掃碼進來的玩家也預設 2D；玩家仍可在加入畫面自己改。
    const joinUrl = `${location.origin}/join/${this.roomCode}${this.viewMode === "2d" ? "?view=2d" : ""}`;
    this.overlay = new HostStageOverlay(viewport, this.roomCode, joinUrl);

    this.panel = new HostConsolePanel(this.container, this.roomCode, joinUrl, {
      onStart: () => {
        if (this.startSequenceActive) return;
        this.startSequenceActive = true;
        this.lobbyDismissed = true;
        sfx.unlock();
        this.music.primeFromGesture();
        this.panel?.setStarting(true);
        // 主辦方鏡頭先推進、環繞玩家一圈、回到鳥瞰機位，再全螢幕倒數 3 秒，最後才真正呼叫 startGame。
        this.scene?.playStartCinematic(() => {
          void this.socketClient
            .startCountdown(this.actionPayload())
            .then((ack) => {
              if (ack.ok) return;
              this.startSequenceActive = false;
              this.lobbyDismissed = false;
              this.panel?.setStarting(false);
              this.panel?.showConnectionError(`控制操作失敗：${ack.error}`);
            })
            .catch(() => {
              this.startSequenceActive = false;
              this.lobbyDismissed = false;
              this.panel?.setStarting(false);
              this.panel?.showConnectionError("連線逾時，請稍候再試");
            });
        });
      },
      onPause: () =>
        this.runAction(this.socketClient.pauseGame(this.actionPayload())),
      onResume: () => {
        sfx.unlock();
        this.runAction(this.socketClient.resumeGame(this.actionPayload()));
      },
      onEnd: () =>
        this.runAction(this.socketClient.endGame(this.actionPayload())),
      onRestart: () =>
        this.runAction(this.socketClient.restartGame(this.actionPayload())),
      onMusicRetry: () => {
        sfx.unlock();
        this.panel?.clearMusicPlaybackError();
        this.music.retry();
      },
      onCameraModeChange: (mode) => this.scene?.setCameraMode(mode),
      onCameraDirection: (direction, pressed) =>
        this.scene?.setDirectionPressed(direction, pressed),
      onNewRoom: () => this.closeRoomAndReload(),
      viewMode: this.viewMode,
      fixedCamera: this.scene.fixedCamera,
      onViewModeChange: (mode) => {
        // 房間 session 已存在本機，重新整理後會接回同一間房。
        setViewMode(mode);
        location.reload();
      },
      onSettingsChange: (settings) =>
        this.runAction(this.socketClient.updateSettings({ settings })),
    });
    this.scene.onCameraModeChange = (mode) =>
      this.panel?.setActiveCameraMode(mode);

    this.applySnapshot(snapshot);
    this.panel.setConnectionState(this.connectionState);
    // 要排在 setConnectionState() 之後，否則「已連線」會馬上把提示蓋掉。
    if (this.sessionNotice) {
      this.panel.showConnectionError(this.sessionNotice);
      this.sessionNotice = "";
    }
  }

  private actionPayload(): Record<string, never> {
    return {};
  }

  private runAction(
    request: Promise<{ ok: true } | { ok: false; error: string }>,
  ): void {
    void request
      .then((ack) => {
        if (!ack.ok)
          this.panel?.showConnectionError(`控制操作失敗：${ack.error}`);
      })
      .catch(() => this.panel?.showConnectionError("連線逾時，請稍候再試"));
  }

  private setConnectionState(state: ConnectionState): void {
    this.connectionState = state;
    this.panel?.setConnectionState(state);
  }

  private async resumeSession(): Promise<void> {
    // 房間還沒建好時由 createRoom() 自己處理；重試中的換線也會觸發這裡。
    if (!this.roomCode || this.resumeInFlight) return;
    this.resumeInFlight = true;
    const ack = await this.withRetry(() => this.socketClient.resumeHostRoom());
    this.resumeInFlight = false;
    if (!ack.ok) {
      // 舊 QR 已經不能用了：重新整理後 createRoom() 會開新房並提示。
      location.reload();
      return;
    }
    this.setConnectionState("connected");
    void this.clock.calibrate(() => this.socketClient.serverNow());
    this.applySnapshot(ack.snapshot);
  }

  private wireSocketEvents(): void {
    this.socketClient.onRoomState((snapshot) => this.applySnapshot(snapshot));

    this.socketClient.onPhaseChanged((payload) => {
      this.clock.updateFromServerNow(payload.serverNowMs);
      this.currentPhase = payload.phase;
      this.setPausedReason(payload.pausedReason);
      this.panel?.setSettings(payload.settings);
      this.scene?.setFinishDistance(payload.settings.finishDistanceM);
      this.panel?.setPhase(payload.phase);
      if (payload.phase === "WAITING") {
        this.overlay?.clearTicker();
        if (!this.startSequenceActive) this.lobbyDismissed = false;
      }
      this.syncMusic(this.clock.nowServerMs());
      this.refreshPlayerViews();
    });

    this.socketClient.onStartCountdown((payload) => {
      this.clock.updateFromServerNow(payload.serverNowMs);
      this.panel?.playCountdown(
        payload.serverNowMs,
        payload.durationMs,
        () => this.clock.nowServerMs(),
        () => {
          this.startSequenceActive = false;
          this.panel?.setStarting(false);
          this.runAction(this.socketClient.startGame(this.actionPayload()));
        },
      );
    });

    this.socketClient.onGhostStateChanged((payload) => {
      this.currentGhost = payload;
      this.ghostReplica.applyServerState(
        payload.state,
        payload.stateStartedAtMs,
        payload.stateDurationMs,
        payload.musicCycle,
        payload.musicPlaybackRate,
        payload.musicOffsetMs,
      );
      this.syncMusic(this.clock.nowServerMs());
    });

    this.socketClient.onPlayersProgress((payload) =>
      this.handlePlayersProgress(payload),
    );

    this.socketClient.onPlayerBoostChanged((payload) =>
      this.handlePlayerBoostChanged(payload),
    );

    this.socketClient.onPlayerReaction((payload) =>
      this.overlay?.showReaction(payload.name, payload.emoji),
    );

    this.socketClient.onGameOver((payload) => {
      this.currentPhase = "GAME_OVER";
      this.music.stop();
      this.panel?.setPhase("GAME_OVER");
      this.panel?.showRanking(payload.ranking);
      this.refreshPlayerViews();
    });
  }

  private applySnapshot(snapshot: RoomStateSnapshot): void {
    this.clock.updateFromServerNow(snapshot.serverNowMs);
    this.currentPhase = snapshot.phase;
    this.setPausedReason(snapshot.pausedReason);
    this.currentGhost = snapshot.ghost;
    if (snapshot.ghost) {
      this.ghostReplica.applyServerState(
        snapshot.ghost.state,
        snapshot.ghost.stateStartedAtMs,
        snapshot.ghost.stateDurationMs,
        snapshot.ghost.musicCycle,
        snapshot.ghost.musicPlaybackRate,
        snapshot.ghost.musicOffsetMs,
      );
    }

    this.players.clear();
    for (const player of snapshot.players)
      this.players.set(player.playerId, player);

    this.panel?.setSettings(snapshot.settings);
    this.scene?.setFinishDistance(snapshot.settings.finishDistanceM);
    this.panel?.setPhase(snapshot.phase);
    this.syncMusic(this.clock.nowServerMs());
    this.refreshPlayerViews();
  }

  /** 主控台曾經斷線被伺服器自動暫停時，提醒主持人先確認音樂再按「繼續」。 */
  private setPausedReason(reason: PausedReason | undefined): void {
    const wasAutoPaused = this.pausedReason === "host-disconnected";
    this.pausedReason = reason;
    if (wasAutoPaused && reason !== "host-disconnected")
      this.panel?.setConnectionState(this.connectionState);
    if (reason === "host-disconnected")
      this.panel?.showConnectionError(
        "主控台曾斷線，遊戲已自動暫停。確認音樂正常後按「繼續遊戲」。",
      );
  }

  private syncMusic(serverNowMs: number): void {
    this.music.sync(this.currentGhost, this.currentPhase, serverNowMs);
  }

  /**
   * room:playersProgress 是伺服器每個 tick 合併的進度，沒有附帶完整快照，直接局部更新這幾位玩家，
   * 讓鳥瞰畫面上的位置能逐步移動而不是等下一次快照才跳動。
   */
  private handlePlayersProgress({ updates }: RoomPlayersProgressPayload): void {
    for (const update of updates) {
      const existing = this.players.get(update.playerId);
      for (let i = 0; i < (update.caught ?? 0); i++) sfx.play("caught");
      if (update.caught) {
        this.scene?.playDamageEffect(update.playerId);
        // 出局的跑馬燈由 syncOutcomeEffects() 統一處理，這裡只報「被抓但還活著」。
        if (existing && !update.eliminated) {
          this.overlay?.announceCaught(existing.name);
          this.highlight(update.playerId);
        }
      }
      if (!existing) continue;
      existing.distance = update.distance;
      existing.score = update.score;
      existing.eliminated = update.eliminated;
      existing.finished = update.finished;
      if (update.finishedAtMs !== undefined)
        existing.finishedAtMs = update.finishedAtMs;
    }
    this.refreshPlayerViews();
  }

  private highlight(playerId: string): void {
    this.highlightedUntil.set(playerId, performance.now() + LABEL_HIGHLIGHT_MS);
    // 到期後要再算一次名牌該不該顯示。
    window.setTimeout(() => this.refreshPlayerViews(), LABEL_HIGHLIGHT_MS + 50);
  }

  /** 人多時只留領先者與剛出事的人的名牌；人少時全部顯示。 */
  private labelFocusFor(players: PlayerSummary[]): Set<string> | null {
    if (players.length <= LABEL_FOCUS_THRESHOLD) return null;
    const focus = new Set(
      rankLive(players)
        .slice(0, LABEL_FOCUS_LEADERS)
        .map((p) => p.playerId),
    );
    const now = performance.now();
    for (const [id, until] of this.highlightedUntil) {
      if (until > now) focus.add(id);
      else this.highlightedUntil.delete(id);
    }
    return focus;
  }

  /** room:playerBoostChanged 也沒有附帶完整快照，直接局部更新那一位玩家的加速旗標（PRD 22.2）。 */
  private handlePlayerBoostChanged(
    payload: RoomPlayerBoostChangedPayload,
  ): void {
    const existing = this.players.get(payload.playerId);
    if (!existing) return;
    existing.boosted = payload.boosted || undefined;
    this.refreshPlayerViews();
  }

  /**
   * 統一在這裡 diff 而不是在 handlePlayersProgress()：出局有三條路徑（自己踏步被抓、
   * 斷線寬限期到期、以及重連後才收到的完整快照），全部都會流經玩家清單的更新。
   */
  private syncOutcomeEffects(players: PlayerSummary[]): void {
    const seen = new Set<string>();
    for (const player of players) {
      seen.add(player.playerId);
      const outcome = player.finished
        ? "finished"
        : player.eliminated
          ? "eliminated"
          : "active";
      const previous = this.lastOutcome.get(player.playerId);
      this.lastOutcome.set(player.playerId, outcome);
      // 第一次見到這位玩家時只記錄狀態不放特效，否則主辦方重新整理頁面會被補放一整批。
      if (
        previous === undefined ||
        previous === outcome ||
        outcome === "active"
      )
        continue;
      this.scene?.playOutcomeEffect(player.playerId, outcome);
      this.panel?.flashPlayer(player.playerId, outcome);
      this.highlight(player.playerId);
      if (outcome === "finished") {
        const place = players.filter(
          (p) =>
            p.finished &&
            (p.finishedAtMs ?? 0) <= (player.finishedAtMs ?? Infinity),
        ).length;
        this.overlay?.announceFinished(player.name, place);
      } else if (!player.disconnectedPermanently) {
        this.overlay?.announceEliminated(player.name);
      }
    }
    for (const id of [...this.lastOutcome.keys()]) {
      if (!seen.has(id)) this.lastOutcome.delete(id);
    }
  }

  private refreshPlayerViews(): void {
    this.playersDirty = true;
  }

  private loop(): void {
    if (this.scene) {
      // 多人同時踏步時，每幀合併更新一次，避免每個封包都重建整份角色與名單。
      if (this.playersDirty) {
        this.playersDirty = false;
        const players = [...this.players.values()];
        this.panel?.setPlayers(players);
        this.overlay?.setLeaderboard(players, this.currentPhase);
        this.scene.setLabelFocus(this.labelFocusFor(players));
        this.scene.updateAvatars(players);
        // 特效要拿角色在場上的座標，所以一定得排在 updateAvatars() 之後。
        this.syncOutcomeEffects(players);
      }
      const serverNow = this.clock.nowServerMs();
      this.syncMusic(serverNow);
      this.overlay?.setStatus(
        this.currentPhase,
        this.ghostReplica.getState(),
        this.pausedReason,
      );
      this.overlay?.setRound(
        this.currentPhase,
        this.currentGhost?.musicCycle ?? 0,
        this.currentGhost?.musicPlaybackRate ?? 1,
      );
      // 每幀呼叫，內部比對名單沒變就不動 DOM；按下開始時 lobbyDismissed 也會立刻反映。
      this.overlay?.setLobby(
        this.currentPhase === "WAITING" && !this.lobbyDismissed,
        [...this.players.values()],
      );
      const isLooking = this.ghostReplica.isLooking();
      this.scene.updateGhostVisual(
        this.ghostReplica.getFacingPlayerAmount(serverNow),
        isLooking,
      );
      this.panel?.setGhostState(this.ghostReplica.getState());
      this.scene.render();
      this.panel?.setCameraView(
        this.scene.getCameraPosition(),
        this.scene.getCameraTarget(),
      );
    }
    requestAnimationFrame(() => this.loop());
  }
}
