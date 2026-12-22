import QRCode from "qrcode";
import type {
  GhostState,
  PausedReason,
  PlayerSummary,
  ReactionEmoji,
  RoomPhase,
} from "shared";

const TICKER_MAX_ITEMS = 5;
const TICKER_ITEM_MS = 4000;
const LEADERBOARD_SIZE = 3;
/** 大螢幕上同時飄著的表情上限，人多時丟掉最舊的，避免 DOM 爆量。 */
const REACTION_MAX_FLOATING = 28;
const REACTION_FLOAT_MS = 3200;
/** 開局前大卡上最多列出幾位玩家名字，其餘以「…等 N 人」帶過。 */
const LOBBY_MAX_NAMES = 24;

type TickerVariant = "caught" | "out" | "finish";

/**
 * 投影到大螢幕上的戲劇效果，疊在主辦方 3D 場景上（純顯示，不影響判定）：
 * - 中央上方的大字狀態：音樂播放時「前進！」、鬼回頭時「不准動！」、暫停時顯示原因。
 * - 左下角跑馬燈：誰被抓、誰出局、誰抵達終點。
 * - 左上角即時前三名。
 * - 開局前的大 QR Code 與已加入名單、輪次徽章、觀眾表情。
 */
export class HostStageOverlay {
  private readonly head = document.createElement("div");
  private readonly banner = document.createElement("div");
  private readonly roundBadge = document.createElement("div");
  private readonly lobby = document.createElement("section");
  private readonly lobbyCount = document.createElement("strong");
  private readonly lobbyNames = document.createElement("ul");
  private readonly reactions = document.createElement("div");
  private roundKey = "";
  private lobbyKey = "hidden";
  private readonly ticker = document.createElement("ol");
  private readonly leaderboard = document.createElement("ol");
  private bannerKey = "";
  private leaderboardKey = "";

  constructor(viewport: HTMLElement, roomCode: string, joinUrl: string) {
    this.head.className = "stage-head";
    this.roundBadge.className = "stage-round";
    this.roundBadge.hidden = true;
    this.head.append(this.banner, this.roundBadge);
    this.buildLobby(roomCode, joinUrl);
    this.reactions.className = "stage-reactions";
    this.reactions.setAttribute("aria-hidden", "true");
    this.banner.className = "stage-banner";
    this.banner.setAttribute("role", "status");
    this.banner.setAttribute("aria-live", "polite");
    this.banner.hidden = true;
    this.ticker.className = "stage-ticker";
    this.ticker.setAttribute("aria-label", "場上動態");
    this.leaderboard.className = "stage-top3";
    this.leaderboard.setAttribute("aria-label", "即時前三名");
    this.leaderboard.hidden = true;
    viewport.append(
      this.head,
      this.ticker,
      this.leaderboard,
      this.lobby,
      this.reactions,
    );
  }

  private buildLobby(roomCode: string, joinUrl: string): void {
    this.lobby.className = "stage-lobby";
    this.lobby.setAttribute("aria-label", "掃描加入遊戲");
    const title = document.createElement("h2");
    title.textContent = "掃描加入遊戲";
    const qr = document.createElement("img");
    qr.className = "stage-lobby-qr";
    qr.alt = `掃描加入房間 ${roomCode}`;
    void QRCode.toDataURL(joinUrl, { width: 320, margin: 1 }).then((url) => {
      qr.src = url;
    });
    const code = document.createElement("p");
    code.className = "stage-lobby-code";
    code.innerHTML = "<span>房號</span><b></b>";
    code.querySelector("b")!.textContent = roomCode;
    const count = document.createElement("p");
    count.className = "stage-lobby-count";
    count.append(this.lobbyCount, " 位玩家已就位");
    this.lobbyNames.className = "stage-lobby-names";
    this.lobby.append(title, qr, code, count, this.lobbyNames);
    this.lobby.hidden = true;
  }

  /** 等待開局時的大卡：QR Code＋房號＋已加入名單。開始運鏡後由呼叫端傳 visible=false 收起。 */
  setLobby(visible: boolean, players: PlayerSummary[]): void {
    const names = visible ? players.map((p) => p.name) : [];
    const key = visible ? names.join("\0") : "hidden";
    if (key === this.lobbyKey) return;
    const previous = new Set(
      [...this.lobbyNames.children].map((li) => li.textContent),
    );
    this.lobbyKey = key;
    this.lobby.hidden = !visible;
    if (!visible) return;
    this.lobbyCount.textContent = String(names.length);
    const shown = names.slice(-LOBBY_MAX_NAMES);
    this.lobbyNames.replaceChildren(
      ...shown.map((name) => {
        const li = document.createElement("li");
        li.textContent = name;
        // 新加入的人名彈一下，主持人一眼就知道誰剛進來。
        if (previous.size > 0 && !previous.has(name)) li.className = "is-new";
        return li;
      }),
    );
    if (names.length > shown.length) {
      const more = document.createElement("li");
      more.className = "is-more";
      more.textContent = `…等 ${names.length} 人`;
      this.lobbyNames.prepend(more);
    }
  }

  /** 第幾輪；只在進行中/暫停時顯示。 */
  setRound(phase: RoomPhase, cycle: number, playbackRate: number): void {
    const visible = phase === "PLAYING" || phase === "PAUSED";
    const key = visible ? `${cycle}:${playbackRate}` : "hidden";
    if (key === this.roundKey) return;
    this.roundKey = key;
    this.roundBadge.hidden = !visible;
    if (!visible) return;
    this.roundBadge.textContent = `第 ${cycle + 1} 輪`;
    this.roundBadge.dataset.fast = String(playbackRate >= 1.5);
    this.roundBadge.classList.remove("is-bumped");
    void this.roundBadge.offsetWidth;
    this.roundBadge.classList.add("is-bumped");
  }

  /** 觀眾表情從畫面下方飄上來，附上送出者的名字。 */
  showReaction(name: string, emoji: ReactionEmoji): void {
    const bubble = document.createElement("div");
    bubble.className = "stage-reaction";
    bubble.style.left = `${8 + Math.random() * 84}%`;
    bubble.style.setProperty("--sway", `${(Math.random() - 0.5) * 80}px`);
    const face = document.createElement("span");
    face.textContent = emoji;
    const label = document.createElement("small");
    label.textContent = name;
    bubble.append(face, label);
    this.reactions.appendChild(bubble);
    while (this.reactions.children.length > REACTION_MAX_FLOATING)
      this.reactions.firstElementChild?.remove();
    window.setTimeout(() => bubble.remove(), REACTION_FLOAT_MS);
  }

  /** 每幀呼叫；只有狀態真的改變時才動 DOM。 */
  setStatus(
    phase: RoomPhase,
    ghostState: GhostState,
    pausedReason?: PausedReason,
  ): void {
    let key: string;
    let text: string;
    if (phase === "PAUSED") {
      key = `paused-${pausedReason ?? "host"}`;
      text =
        pausedReason === "host-disconnected"
          ? "⏸ 主控台斷線，已自動暫停"
          : "⏸ 暫停中";
    } else if (phase !== "PLAYING") {
      key = "hidden";
      text = "";
    } else if (ghostState === "LOOK_AWAY") {
      key = "go";
      text = "▶ 前進！";
    } else if (ghostState === "TURNING_AWAY") {
      key = "hidden";
      text = "";
    } else {
      key = "freeze";
      text = "✋ 不准動！";
    }
    if (key === this.bannerKey) return;
    this.bannerKey = key;
    this.banner.hidden = key === "hidden";
    this.banner.dataset.status = key.startsWith("paused") ? "paused" : key;
    this.banner.textContent = text;
  }

  announceCaught(name: string): void {
    this.push(`💥 ${name} 被抓到了！`, "caught");
  }

  announceEliminated(name: string): void {
    this.push(`💀 ${name} 出局！`, "out");
  }

  announceFinished(name: string, place: number): void {
    this.push(`🏆 ${name} 抵達終點！第 ${place} 名`, "finish");
  }

  clearTicker(): void {
    this.ticker.replaceChildren();
  }

  setLeaderboard(players: PlayerSummary[], phase: RoomPhase): void {
    const visible = phase === "PLAYING" || phase === "PAUSED";
    const top = visible ? rankLive(players).slice(0, LEADERBOARD_SIZE) : [];
    const key = top
      .map((p) => `${p.playerId}:${p.finished ? "F" : p.distance.toFixed(1)}`)
      .join("|");
    if (key === this.leaderboardKey) return;
    this.leaderboardKey = key;
    this.leaderboard.hidden = top.length === 0;
    this.leaderboard.replaceChildren(
      ...top.map((player, index) => {
        const item = document.createElement("li");
        const medal = document.createElement("span");
        medal.className = "stage-top3-medal";
        medal.textContent = ["🥇", "🥈", "🥉"][index];
        const name = document.createElement("strong");
        name.textContent = player.name;
        const detail = document.createElement("span");
        detail.textContent = player.finished
          ? "抵達"
          : `${player.distance.toFixed(1)} m`;
        item.append(medal, name, detail);
        return item;
      }),
    );
  }

  private push(text: string, variant: TickerVariant): void {
    const item = document.createElement("li");
    item.dataset.variant = variant;
    item.textContent = text;
    this.ticker.prepend(item);
    while (this.ticker.children.length > TICKER_MAX_ITEMS)
      this.ticker.lastElementChild?.remove();
    window.setTimeout(() => item.remove(), TICKER_ITEM_MS);
  }
}

/** 場上即時排序：已抵達的依抵達先後，其餘存活者依距離；淘汰者不上榜。 */
export function rankLive(players: PlayerSummary[]): PlayerSummary[] {
  return players
    .filter((p) => p.finished || !p.eliminated)
    .sort((a, b) => {
      if (a.finished !== b.finished) return a.finished ? -1 : 1;
      if (a.finished && b.finished)
        return (a.finishedAtMs ?? 0) - (b.finishedAtMs ?? 0);
      return b.distance - a.distance;
    });
}
