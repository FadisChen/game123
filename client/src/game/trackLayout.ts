import { FINISH_DISTANCE_M } from "shared";

/** 3D 與 2D 畫面共用的賽道座標：z 是前進方向（0＝起點），x 是車道方向。這裡不可以依賴 three。 */
export const FIELD_LENGTH = 30;

/** 被抓到出局時倒地的動畫長度；夠慢到旁邊的玩家看得見發生了什麼，又不會拖到整局節奏。 */
export const COLLAPSE_DURATION_MS = 600;

export function playerLaneX(index: number, total: number): number {
  return total > 1
    ? ((index % Math.min(total, 14)) / (Math.min(total, 14) - 1) - 0.5) * 19
    : 0;
}

/** 每排 14 人從起點後方排隊；到終點時收斂到同一條線，判定距離仍由伺服器管理。 */
export function playerWorldZ(
  index: number,
  distance: number,
  finishDistanceM = FINISH_DISTANCE_M,
): number {
  const progress = Math.min(1, Math.max(0, distance / finishDistanceM));
  return (
    progress * FIELD_LENGTH - Math.floor(index / 14) * 1.1 * (1 - progress)
  );
}
