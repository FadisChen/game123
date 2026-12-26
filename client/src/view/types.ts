import type { Foot, PlayerSummary } from "shared";
import type { HostAvatarInput, HostCameraMode } from "../host/HostScene";

export type { HostAvatarInput, HostCameraMode };

/** 玩家端畫面。3D（GameScene）與 2D（FlatPlayerView）都實作它，控制器不需要知道是哪一種。 */
export interface PlayerView {
  readonly canvas: HTMLCanvasElement;
  setFinishDistance(distance: number): void;
  setCameraDistanceImmediate(distance: number): void;
  updatePlayers(players: PlayerSummary[], ownId: string): void;
  updateGhostVisual(facingAmount: number, isLooking: boolean): void;
  startStepTween(targetDistance: number, foot: Foot, now: number): void;
  startCaughtShake(now: number): void;
  playCollapse(now: number): void;
  resetCollapse(): void;
  updateAnimations(now: number): void;
  render(): void;
}

export interface GroundPoint {
  x: number;
  z: number;
}

/** 主控台畫面。3D（HostScene）與 2D（FlatHostView）都實作它。 */
export interface HostView {
  /** 鏡頭固定不能移動（2D）；主控台會收起鏡頭控制按鈕。 */
  readonly fixedCamera: boolean;
  onCameraModeChange?: (mode: HostCameraMode) => void;
  setFinishDistance(distance: number): void;
  setLabelFocus(focus: ReadonlySet<string> | null): void;
  updateAvatars(players: HostAvatarInput[]): void;
  updateGhostVisual(facingAmount: number, isLooking: boolean): void;
  playDamageEffect(playerId: string): void;
  playOutcomeEffect(playerId: string, outcome: "eliminated" | "finished"): void;
  /** 開場運鏡；播完才呼叫 onComplete。 */
  playStartCinematic(onComplete: () => void): void;
  setCameraMode(mode: HostCameraMode): void;
  setDirectionPressed(direction: string, pressed: boolean): void;
  getCameraPosition(): GroundPoint;
  getCameraTarget(): GroundPoint;
  render(): void;
}
