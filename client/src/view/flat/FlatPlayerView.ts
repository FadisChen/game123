import type { PlayerSummary } from "shared";
import type { PlayerView } from "../types";
import type { FlatAssets } from "./assets";
import { FlatTrack } from "./FlatTrack";

const SHAKE_MS = 260;

/** 玩家的 2D 畫面：從起點後方看整條賽道，鏡頭固定，自己腳下有綠色光圈。 */
export class FlatPlayerView implements PlayerView {
  readonly canvas: HTMLCanvasElement;
  private readonly track: FlatTrack;
  private shakeStartedAt = -Infinity;
  private now = 0;
  private collapsed = false;

  constructor(container: HTMLElement, assets: FlatAssets) {
    container.classList.add("player-game");
    this.track = new FlatTrack(container, assets);
    this.canvas = this.track.canvas;
  }

  setFinishDistance(distance: number): void {
    this.track.setFinishDistance(distance);
  }

  // 自己也在玩家清單裡，位置與步伐由 updatePlayers() 帶動，不需要另外補間。
  setCameraDistanceImmediate(): void {}
  startStepTween(): void {}

  updatePlayers(players: PlayerSummary[], ownId: string): void {
    this.track.ownId = ownId;
    this.track.setPlayers(players);
  }

  updateGhostVisual(facingAmount: number, isLooking: boolean): void {
    this.track.setGhost(facingAmount, isLooking);
  }

  startCaughtShake(now: number): void {
    this.shakeStartedAt = now;
    if (this.track.ownId) this.track.playEffect(this.track.ownId, "damage");
  }

  playCollapse(): void {
    this.collapsed = true;
    if (this.track.ownId) this.track.playEffect(this.track.ownId, "eliminated");
  }

  resetCollapse(): void {
    this.collapsed = false;
  }

  updateAnimations(now: number): void {
    this.now = now;
    this.track.animate(now);
  }

  render(): void {
    const elapsed = this.now - this.shakeStartedAt;
    const shake =
      elapsed >= 0 && elapsed < SHAKE_MS
        ? Math.sin((elapsed / SHAKE_MS) * Math.PI * 6) *
          8 *
          (1 - elapsed / SHAKE_MS)
        : 0;
    this.canvas.style.transform = shake ? `translateX(${shake}px)` : "";
    this.canvas.style.filter = this.collapsed ? "grayscale(.7)" : "";
    this.track.render();
  }
}
