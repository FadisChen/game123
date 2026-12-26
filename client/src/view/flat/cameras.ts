/**
 * 2D 畫面的固定機位。算圖工具（scripts/bake-flat-view）與執行時的投影共用同一份，
 * 改了這裡一定要重新執行 `npm run bake:flat`，否則角色會跟背景對不起來。
 */
export interface FlatCamera {
  position: readonly [number, number, number];
  target: readonly [number, number, number];
  /** 垂直視角（度）。 */
  fov: number;
  /** 背景圖尺寸（px）。 */
  width: number;
  height: number;
  /** 娃娃相對 3D 場景的放大倍率：手機畫面小，稍微放大才看得清有沒有轉頭。 */
  dollScale: number;
}

export const FLAT_CAMERAS = {
  /** 跟 3D 主控台的鳥瞰機位完全相同。 */
  host: {
    position: [0, 26, -23],
    target: [0, 0, 15],
    fov: 50,
    width: 2560,
    height: 1280,
    dollScale: 1.2,
  },
  /** 起點後方的低角度，看得到自己、整條賽道與娃娃。 */
  player: {
    position: [0, 9, -19],
    target: [0, 1.1, 12],
    fov: 34,
    width: 2208,
    height: 960,
    dollScale: 1.3,
  },
} as const satisfies Record<string, FlatCamera>;

export type FlatCameraName = keyof typeof FLAT_CAMERAS;

/** 角色圖依場上位置分格算好（透視角度才會對），執行時取最近的一格。 */
export const RUNNER_GRID = {
  xs: [-9.5, -4.75, 0, 4.75, 9.5],
  zs: [0, 10, 20, 30],
  /** 站立、左腳在前、右腳在前。 */
  poses: 3,
  /** 每格涵蓋的寬高（公尺）與像素；腳底在水平中央、離下緣 footM。 */
  widthM: 1.5,
  heightM: 2,
  footM: 0.3,
  cellWidth: 144,
  cellHeight: 192,
} as const;

/** 娃娃從背對（0）轉到正面（1）的分格數，最後再加一格「正在看」。 */
export const DOLL_TURN_FRAMES = 15;
