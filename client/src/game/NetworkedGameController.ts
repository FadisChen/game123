import {
  type ConnectionState,
  FINAL_SPRINT_REMAINING_M,
  FINISH_DISTANCE_M,
  GhostReplicaAI,
  HIT_LOCKOUT_MS,
  type Foot,
  type PausedReason,
  type PlayerMode,
  type PlayerSummary,
  type ReactionEmoji,
  type RoomGameOverPayload,
  type RoomPhase,
  type RoomStateSnapshot,
  type StepResultMsg,
} from "shared";
import { HUD } from "../ui/HUD";
import { TeachingScreen } from "../ui/TeachingScreen";
import { WaitingScreen } from "../ui/WaitingScreen";
import { GameOverScreen, type GameOutcome } from "../ui/GameOverScreen";
import { Controls } from "../ui/Controls";
import type { PlayerView } from "../view/types";
import { sfx } from "./audio";
import { ClockSync } from "../net/ClockSync";
import { clearPlayerSession, type SocketClient } from "../net/SocketClient";
import { MotionInput } from "../input/MotionInput";
import { MotionHelp, type MotionHelpReason } from "../ui/MotionHelp";
import { StartCountdownScreen } from "../ui/StartCountdownScreen";
import { ReactionBar } from "../ui/ReactionBar";
import { burstConfetti } from "../ui/confetti";

/**
 * 玩家端的網路版控制器：不再自己跑 GhostAI/Player 判定，全部改成送出意圖給伺服器，
 * 再依伺服器廣播的結果驅動跟 Phase 1 完全相同的 Scene/HUD/音效程式碼。
 */
export class NetworkedGameController {
  private scene: PlayerView | null = null;
  private readonly container: HTMLElement;
  private readonly createView: (container: HTMLElement) => PlayerView;
  private readonly motionPrompt = document.createElement("p");
  private readonly hud: HUD;
  private readonly teaching: TeachingScreen;
  private readonly waiting: WaitingScreen;
  private readonly gameOver: GameOverScreen;
  private readonly startCountdown: StartCountdownScreen;
  private readonly controls: Controls;
  private readonly reactionBar: ReactionBar;
  private readonly motionInput: MotionInput;
  private readonly motionHelp: MotionHelp;
  private motionStatus: MotionHelpReason | "requesting" | "granted" = "idle";
  private readonly socketClient: SocketClient;
  private readonly clock = new ClockSync();
  private readonly ghostReplica = new GhostReplicaAI(0);
  private readonly playerId: string;
  private readonly players = new Map<string, PlayerSummary>();
  private playersDirty = false;

  private serverPhase: RoomPhase = "WAITING";
  private pausedReason: PausedReason | undefined;
  private teachingDismissed = false;
  private playerMode: PlayerMode = "main";
  private finishDistanceM = FINISH_DISTANCE_M;
  private finalSprintTriggered = false;
  private connectionState: ConnectionState = "connected";
  private resumeInFlight = false;
  /** 房間已經不存在，畫面停在提示上，之後的連線事件都不能蓋掉它。 */
  private sessionLost = false;
  /** 個人結果可能早於整個房間的回合結束（其他玩家還在玩），跟房間階段分開追蹤。 */
  private myOutcome: "active" | "eliminated" | "finished" = "active";

  /**
   * 加入房間的握手（含失敗重試的畫面）由呼叫端（main-player.ts）透過 JoinScreen 完成；
   * 這裡只接手一個已經加入成功的連線階段，負責把伺服器廣播轉譯成畫面/音效。
   */
  constructor(
    container: HTMLElement,
    socketClient: SocketClient,
    roomCode: string,
    playerId: string,
    playerName: string,
    initialSnapshot: RoomStateSnapshot,
    createView: (container: HTMLElement) => PlayerView,
  ) {
    this.createView = createView;
    this.socketClient = socketClient;
    this.playerId = playerId;

    this.container = container;
    container.classList.add("player-game");
    this.motionPrompt.className = "motion-prompt";
    this.motionPrompt.setAttribute("role", "status");
    this.motionPrompt.hidden = true;
    container.appendChild(this.motionPrompt);
    this.hud = new HUD(container, `${playerName} · 房間 ${roomCode}`);
    this.controls = new Controls(container, (foot) =>
      this.handleStepPress(foot),
    );
    this.motionInput = new MotionInput(
      (foot) => this.handleMotionStep(foot),
      () => {
        this.motionStatus = "no-signal";
        this.applyMotionAvailability(false);
        this.updateMotionHelp();
      },
    );
    this.motionHelp = new MotionHelp(() => {
      sfx.unlock();
      void this.enableMotion();
    });
    this.teaching = new TeachingScreen(
      container,
      () => void this.handleTeachingDismissed(),
    );
    this.waiting = new WaitingScreen(container, playerName);
    this.gameOver = new GameOverScreen(
      container,
      undefined,
      "等待主辦方重新開始",
    );
    this.startCountdown = new StartCountdownScreen(container);
    this.reactionBar = new ReactionBar(container, (emoji) =>
      this.sendReaction(emoji),
    );

    this.hud.setVisible(false);
    this.controls.setVisible(false);
    this.teaching.setVisible(false);
    this.waiting.setVisible(false);
    this.gameOver.hide();

    this.wireSocketEvents();
    this.socketClient.onConnectionState((state) =>
      this.setConnectionState(state),
    );
    this.socketClient.onReconnect(() => void this.resumeSession());
    void this.clock.calibrate(() => this.socketClient.serverNow());
    this.applySnapshot(initialSnapshot);
    container.classList.remove("portrait-setup");

    requestAnimationFrame(() => this.loop());
  }

  private wireSocketEvents(): void {
    this.socketClient.onRoomState((snapshot) => this.applySnapshot(snapshot));

    this.socketClient.onPhaseChanged((payload) => {
      this.clock.updateFromServerNow(payload.serverNowMs);
      this.serverPhase = payload.phase;
      this.pausedReason = payload.pausedReason;
      this.applyRoomSettings(payload.settings);
      this.syncScreensToPhase();
    });

    this.socketClient.onStartCountdown((payload) => {
      if (this.serverPhase !== "WAITING") return;
      this.clock.updateFromServerNow(payload.serverNowMs);
      this.startCountdown.play(payload.serverNowMs, payload.durationMs, () =>
        this.clock.nowServerMs(),
      );
    });

    this.socketClient.onGhostStateChanged((payload) => {
      this.ghostReplica.applyServerState(
        payload.state,
        payload.stateStartedAtMs,
        payload.stateDurationMs,
        payload.musicCycle,
        payload.musicPlaybackRate,
        payload.musicOffsetMs,
      );
    });

    // 其他玩家的進度由伺服器每個 tick 合併送一次（只有主視角模式會收到）；自己的結果走 step 的 ack。
    this.socketClient.onPlayersProgress(({ updates }) => {
      for (const update of updates) {
        const player = this.players.get(update.playerId);
        if (!player) continue;
        player.distance = update.distance;
        player.score = update.score;
        player.eliminated = update.eliminated;
        player.finished = update.finished;
      }
      this.refreshPlayers();
    });

    this.socketClient.onPlayerBoostChanged((payload) => {
      if (payload.playerId !== this.playerId) return;
      this.handleOwnBoostChanged(payload.boosted);
    });

    this.socketClient.onGameOver((payload) => this.handleGameOver(payload));
    this.socketClient.onClosed(() => this.showSessionLost("房間已關閉"));
  }

  private setConnectionState(state: ConnectionState): void {
    this.connectionState = state;
    this.syncScreensToPhase();
  }

  private async resumeSession(): Promise<void> {
    if (this.resumeInFlight) return;
    this.resumeInFlight = true;
    try {
      const ack = await this.socketClient.resumePlayerRoom();
      if (!ack.ok) {
        this.showSessionLost("遊戲服務已重新啟動");
        return;
      }
      this.setConnectionState("connected");
      void this.clock.calibrate(() => this.socketClient.serverNow());
      this.applySnapshot(ack.snapshot);
    } catch {
      this.waiting.setMessage("重新連線中…");
      this.waiting.setVisible(true);
    } finally {
      this.resumeInFlight = false;
    }
  }

  private showSessionLost(message: string): void {
    this.sessionLost = true;
    clearPlayerSession();
    this.socketClient.disconnect();
    this.startCountdown.hide();
    this.updateMotionHelp();
    this.motionPrompt.hidden = true;
    this.motionInput.setGameplayActive(false);
    this.controls.setVisible(false);
    this.teaching.setVisible(false);
    this.gameOver.hide();
    this.reactionBar.setVisible(false);
    this.waiting.setLobbyInfo(null);
    this.waiting.setMessage(message);
    this.waiting.showError("請重新掃描 QR Code 加入遊戲");
    this.waiting.setVisible(true);
  }

  private applySnapshot(snapshot: RoomStateSnapshot): void {
    this.clock.updateFromServerNow(snapshot.serverNowMs);
    this.serverPhase = snapshot.phase;
    this.pausedReason = snapshot.pausedReason;
    this.applyRoomSettings(snapshot.settings);
    this.players.clear();
    for (const player of snapshot.players)
      this.players.set(player.playerId, player);
    this.refreshPlayers();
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
    const mine = snapshot.players.find((p) => p.playerId === this.playerId);
    if (mine) {
      this.hud.setScore(mine.score, snapshot.settings.maxScore);
      this.scene?.setCameraDistanceImmediate(mine.distance);
      this.hud.setProgress(mine.distance, this.finishDistanceM);
      // 重連時可能已經在上一次連線期間被淘汰/抵達終點，用快照補回這個狀態。
      this.myOutcome = mine.finished
        ? "finished"
        : mine.eliminated
          ? "eliminated"
          : "active";
    }
    this.syncScreensToPhase();
  }

  private applyRoomSettings(settings: RoomStateSnapshot["settings"]): void {
    this.finishDistanceM = settings.finishDistanceM;
    const modeChanged = this.playerMode !== settings.playerMode;
    if (modeChanged && this.serverPhase === "WAITING") {
      this.teachingDismissed = false;
    }
    this.playerMode = settings.playerMode;
    if (this.playerMode === "main") {
      this.scene ??= this.createView(this.container);
      this.scene.setFinishDistance(settings.finishDistanceM);
    }
    // 用 display 而不是 hidden：兩種畫面都在 canvas 上寫了 inline display，會蓋過 hidden。
    if (this.scene)
      this.scene.canvas.style.display =
        this.playerMode === "motion" ? "none" : "block";
    this.controls.setMode(settings.playerMode);
    this.teaching.setPlayerMode(settings.playerMode);
    if (settings.playerMode === "main") {
      this.motionInput.stop();
    }
    if (modeChanged) {
      this.motionStatus = "idle";
      this.applyMotionAvailability(false);
      // 先讓直向玩家按下教學確認，才能請求裝置感應權限。
      this.container.classList.toggle(
        "motion-permission-pending",
        this.playerMode === "motion",
      );
    }
  }

  /** 感應器實際可不可用是「每個玩家自己的裝置」決定的，跟房間層級的 playerMode 分開追蹤；
   * 兩者同時成立才套用直式感應版面，否則（含判定失敗、房間切回主視角）一律回退橫式按鈕操作。
   * 移除 motion-mode class 後，LandscapeGuard 既有的 MutationObserver 會自動跳出橫向引導遮罩，
   * 不需要在這裡搶著呼叫 requestFullscreen——那個 API 只能在使用者手勢當下呼叫，這裡的觸發時機
   * （socket 事件、感應逾時 timeout）都不是使用者手勢，硬呼叫在部分瀏覽器反而會產生非預期的全螢幕狀態。 */
  private applyMotionAvailability(available: boolean): void {
    this.container.classList.remove("motion-permission-pending");
    this.controls.setMotionAvailable(available);
    this.container.classList.toggle(
      "motion-mode",
      this.playerMode === "motion" && available,
    );
  }

  /** 重連後光靠事件流可能錯過中間狀態，所以每次拿到完整快照都重新對齊一次畫面。 */
  private syncScreensToPhase(): void {
    if (this.sessionLost) return;
    this.updateReactionBar();
    this.updateLobbyInfo();
    this.updateMotionHelp();
    if (this.connectionState !== "connected") {
      this.startCountdown.hide();
      this.motionPrompt.hidden = true;
      this.motionInput.setGameplayActive(false);
      this.controls.setVisible(false);
      this.teaching.setVisible(false);
      this.gameOver.hide();
      this.waiting.setMessage(
        this.connectionState === "reconnecting"
          ? "重新連線中…"
          : "連線已中斷，正在嘗試重新連線…",
      );
      this.waiting.setVisible(true);
      return;
    }
    this.waiting.clearError();
    if (this.serverPhase !== "WAITING") this.startCountdown.hide();
    this.motionPrompt.hidden =
      this.playerMode !== "motion" ||
      this.myOutcome !== "active" ||
      !["PLAYING", "PAUSED"].includes(this.serverPhase);
    this.motionPrompt.textContent =
      this.serverPhase === "PAUSED"
        ? `${this.pauseMessage()}\n請保持靜止，等待主辦方繼續`
        : "感應模式\n請看主辦方畫面，依現場音樂移動";
    if (this.playerMode === "motion") {
      this.motionInput.setGameplayActive(this.serverPhase === "PLAYING");
    }
    switch (this.serverPhase) {
      case "WAITING":
        this.myOutcome = "active";
        this.finalSprintTriggered = false;
        this.hud.resetFinalSprint();
        this.hud.clearOutcomeOverlay();
        this.scene?.resetCollapse();
        this.motionInput.resetSequence();
        this.hud.setVisible(false);
        this.controls.setVisible(false);
        this.gameOver.hide();
        if (this.teachingDismissed) {
          this.teaching.setVisible(false);
          this.waiting.setMessage();
          this.waiting.setVisible(true);
        } else {
          this.waiting.setVisible(false);
          this.teaching.setVisible(true);
        }
        break;
      case "PLAYING":
        this.teaching.setVisible(false);
        this.waiting.setVisible(false);
        this.gameOver.hide();
        this.hud.setVisible(this.playerMode === "main");
        if (this.myOutcome === "active") {
          this.waiting.setVisible(false);
          this.controls.setVisible(true);
        } else {
          this.controls.setVisible(false);
          this.waiting.setMessage(this.personalConclusionMessage());
          this.waiting.setVisible(true);
        }
        break;
      case "PAUSED":
        this.teaching.setVisible(false);
        this.waiting.setVisible(false);
        this.gameOver.hide();
        this.hud.setVisible(this.playerMode === "main");
        if (this.myOutcome === "active") {
          this.controls.setVisible(false);
          // 主控台斷線造成的自動暫停：主視角玩家也要知道為什麼突然不能動。
          if (
            this.playerMode === "main" &&
            this.pausedReason === "host-disconnected"
          ) {
            this.waiting.setMessage(this.pauseMessage());
            this.waiting.setVisible(true);
          } else {
            this.waiting.setVisible(false);
          }
        } else {
          // 自己已經淘汰或抵達終點，但房間裡還有其他玩家在玩——關掉操作按鈕，顯示個人結果，
          // 等到 room:gameOver（全員結束）才顯示完整排名畫面。
          this.controls.setVisible(false);
          this.waiting.setMessage(this.personalConclusionMessage());
          this.waiting.setVisible(true);
        }
        break;
      case "GAME_OVER":
        this.controls.setVisible(false);
        break;
    }
  }

  /** 感應模式還能操作、但感應沒啟用時，提供說明與重試；教學畫面本身就會請求權限，不重複顯示。 */
  private updateMotionHelp(): void {
    const status = this.motionStatus;
    const relevant =
      !this.sessionLost &&
      this.connectionState === "connected" &&
      this.playerMode === "motion" &&
      (this.serverPhase === "WAITING"
        ? this.teachingDismissed
        : this.serverPhase !== "GAME_OVER" && this.myOutcome === "active");
    this.motionHelp.show(
      relevant && status !== "requesting" && status !== "granted"
        ? status
        : null,
    );
  }

  /** 必須在 click 手勢內同步呼叫（前面不可有 await），否則 iOS 會拒絕請求權限。 */
  private async enableMotion(): Promise<void> {
    if (this.motionStatus === "requesting" || this.motionStatus === "granted")
      return;
    this.motionStatus = "requesting";
    this.updateMotionHelp();
    const result = await this.motionInput.requestPermission();
    // 等待玩家回應期間，主辦方可能已切回主視角。
    if (this.playerMode !== "motion") {
      this.motionInput.stop();
      return;
    }
    this.motionStatus = result;
    this.applyMotionAvailability(result === "granted");
    this.syncScreensToPhase();
  }

  /** 觀眾表情：等待開局（看完教學後）、遊戲結束，或自己已經出局/抵達時開放。伺服器會再檢查一次。 */
  private updateReactionBar(): void {
    this.reactionBar.setVisible(
      this.connectionState === "connected" &&
        ((this.serverPhase === "WAITING" && this.teachingDismissed) ||
          this.serverPhase === "GAME_OVER" ||
          this.myOutcome !== "active"),
    );
  }

  private updateLobbyInfo(): void {
    this.waiting.setLobbyInfo(
      this.serverPhase === "WAITING" && this.connectionState === "connected"
        ? `目前 ${this.players.size} 位玩家已加入`
        : null,
    );
  }

  private sendReaction(emoji: ReactionEmoji): void {
    if (this.connectionState !== "connected") return;
    void this.socketClient.react({ emoji }).catch(() => undefined);
  }

  private async handleTeachingDismissed(): Promise<void> {
    sfx.unlock();
    this.teachingDismissed = true;
    if (this.playerMode === "motion") {
      await this.enableMotion();
    }
    if (this.serverPhase === "WAITING") {
      this.teaching.setVisible(false);
      this.waiting.setVisible(true);
    }
    this.updateReactionBar();
  }

  private handleStepPress(foot: Foot): void {
    if (
      this.connectionState !== "connected" ||
      this.serverPhase !== "PLAYING" ||
      this.myOutcome !== "active"
    )
      return;
    sfx.unlock();
    void this.socketClient
      .step({ foot, clientSeq: this.socketClient.getNextPlayerClientSeq() })
      .then((ack) => {
        if (!ack.ok) return;
        this.applyOwnProgress(ack.result);
        this.handleOwnStepResult(foot, ack.result);
      })
      .catch(() => undefined);
  }

  /** 自己的名單資料直接用 ack 更新，不必等下一個 tick 的進度批次。 */
  private applyOwnProgress(result: StepResultMsg): void {
    const mine = this.players.get(this.playerId);
    if (!mine) return;
    if (result.kind === "advanced") {
      mine.distance = result.distanceAfter;
      mine.finished = result.finished;
    } else if (result.kind === "caught") {
      mine.score = result.scoreAfter;
      mine.eliminated = result.eliminated;
    } else {
      return;
    }
    this.refreshPlayers();
  }

  private pauseMessage(): string {
    return this.pausedReason === "host-disconnected"
      ? "主控台連線中斷，遊戲自動暫停"
      : "遊戲暫停";
  }

  private handleMotionStep(foot: Foot): void {
    this.handleStepPress(foot);
  }

  private handleOwnStepResult(foot: Foot, result: StepResultMsg): void {
    if (this.playerMode === "motion") this.motionInput.reconcileStep(foot);
    const now = this.clock.nowServerMs();
    switch (result.kind) {
      case "rejected-no-alternate":
        this.controls.flashRejected(foot);
        break;
      case "caught":
        this.hud.setScore(result.scoreAfter);
        this.hud.showToast("被發現! -1分", "warn");
        if (this.playerMode === "main") this.hud.showDamageFlash();
        else this.hud.vibrateDamage();
        this.scene?.startCaughtShake(now);
        sfx.play("caught");
        if (result.eliminated) {
          this.myOutcome = "eliminated";
          this.hud.showOutcomeOverlay("eliminated");
          this.scene?.playCollapse(now);
          this.syncScreensToPhase();
        } else {
          this.hud.showHitLock(HIT_LOCKOUT_MS);
        }
        break;
      case "advanced":
        sfx.play("footstep");
        if (result.closeCall) this.hud.showToast("😅 好險！", "info");
        this.scene?.startStepTween(result.distanceAfter, foot, now);
        this.hud.setProgress(result.distanceAfter, this.finishDistanceM);
        this.maybeTriggerFinalSprint(result.distanceAfter);
        if (result.finished) {
          sfx.play("victory");
          this.myOutcome = "finished";
          this.hud.showOutcomeOverlay("finished");
          burstConfetti(this.container);
          this.syncScreensToPhase();
        }
        break;
      case "ignored":
        // 判定寬容期內的踩腳：沒前進也沒扣分，讓玩家知道剛剛差點被抓。
        this.hud.showToast("😅 好險！差點被看到", "info");
        break;
      case "locked":
        break;
    }
  }

  /** PRD 22.2：自己進入加速窗口時的提示，結束時不特別提示（玩家從動作變回正常速度即可感覺到）。 */
  private handleOwnBoostChanged(boosted: boolean): void {
    if (!boosted) return;
    sfx.play("boost");
    this.hud.showToast("⚡ 加速中！", "success");
  }

  private personalConclusionMessage(): string {
    return this.myOutcome === "finished"
      ? "🏆 你已抵達終點！\n送個表情到大螢幕炫耀一下"
      : "💀 你已被淘汰\n用下方表情幫場上的人加油（或喝倒采）";
  }

  /** 距終點剩 FINAL_SPRINT_REMAINING_M 內時觸發一次緊張提示（對應 PRD 22.3），跟 Phase 1 版本邏輯相同。 */
  private maybeTriggerFinalSprint(distance: number): void {
    if (this.finalSprintTriggered) return;
    const remaining = this.finishDistanceM - distance;
    if (remaining <= 0 || remaining > FINAL_SPRINT_REMAINING_M) return;
    this.finalSprintTriggered = true;
    this.hud.showFinalSprintBanner(`最後 ${Math.ceil(remaining)} 公尺！`);
  }

  private handleGameOver(payload: RoomGameOverPayload): void {
    this.serverPhase = "GAME_OVER";
    this.updateMotionHelp();
    this.startCountdown.hide();
    this.motionPrompt.hidden = true;
    this.motionInput.setGameplayActive(false);
    this.controls.setVisible(false);
    this.waiting.setVisible(false);
    const mine = payload.ranking.find((r) => r.playerId === this.playerId);
    const outcome: GameOutcome = mine?.outcome ?? "surviving";
    this.gameOver.showResult(
      outcome,
      mine && {
        rank: mine.rank,
        total: payload.ranking.length,
        distance: mine.distance,
      },
    );
    // 全員出局時第一名也是淘汰者，不灑彩帶。
    if (mine?.rank === 1 && outcome !== "eliminated")
      burstConfetti(this.container);
    this.updateReactionBar();
  }

  private loop(): void {
    if (this.playersDirty) {
      this.playersDirty = false;
      const players = [...this.players.values()];
      this.scene?.updatePlayers(players, this.playerId);
      this.hud.setPlayers(players);
      this.updateLobbyInfo();
    }
    if (this.playerMode === "main") {
      const serverNow = this.clock.nowServerMs();
      const ghostState = this.ghostReplica.getState();
      this.hud.setSignal(
        this.serverPhase === "PLAYING" && this.myOutcome === "active"
          ? ghostState === "LOOK_AWAY" || ghostState === "TURNING_AWAY"
            ? "go"
            : "stop"
          : null,
      );
      this.scene?.updateGhostVisual(
        this.ghostReplica.getFacingPlayerAmount(serverNow),
        this.ghostReplica.isLooking(),
      );
      this.scene?.updateAnimations(serverNow);
      this.scene?.render();
    }
    requestAnimationFrame(() => this.loop());
  }

  private refreshPlayers(): void {
    this.playersDirty = true;
  }
}
