import type { GroundPoint, HostAvatarInput, HostView } from "../types";
import type { FlatAssets } from "./assets";
import { FLAT_CAMERAS } from "./cameras";
import { FlatTrack } from "./FlatTrack";

/** 主控台的 2D 畫面：機位與 3D 的鳥瞰相同，鏡頭固定不動。 */
export class FlatHostView implements HostView {
  readonly fixedCamera = true;
  private readonly track: FlatTrack;

  constructor(container: HTMLElement, assets: FlatAssets) {
    this.track = new FlatTrack(container, assets);
  }

  setFinishDistance(distance: number): void {
    this.track.setFinishDistance(distance);
  }

  setLabelFocus(focus: ReadonlySet<string> | null): void {
    this.track.labelFocus = focus;
  }

  updateAvatars(players: HostAvatarInput[]): void {
    this.track.setPlayers(players);
  }

  updateGhostVisual(facingAmount: number, isLooking: boolean): void {
    this.track.setGhost(facingAmount, isLooking);
  }

  playDamageEffect(playerId: string): void {
    this.track.playEffect(playerId, "damage");
  }

  playOutcomeEffect(
    playerId: string,
    outcome: "eliminated" | "finished",
  ): void {
    this.track.playEffect(playerId, outcome);
  }

  /** 鏡頭固定，沒有運鏡可播，直接進入倒數。 */
  playStartCinematic(onComplete: () => void): void {
    onComplete();
  }

  setCameraMode(): void {}
  setDirectionPressed(): void {}

  /** 畫布座標（CSS px），給測試與除錯確認角色真的站在該站的位置。 */
  screenPositionOf(playerId: string): { x: number; y: number } | null {
    const at = this.track.positionOf(playerId);
    if (!at) return null;
    const { x, y } = this.track.project(at.x, 0, at.z);
    return { x, y };
  }

  getCameraPosition(): GroundPoint {
    const [x, , z] = FLAT_CAMERAS.host.position;
    return { x, z };
  }

  getCameraTarget(): GroundPoint {
    const [x, , z] = FLAT_CAMERAS.host.target;
    return { x, z };
  }

  render(): void {
    this.track.animate(performance.now());
    this.track.render();
  }
}
