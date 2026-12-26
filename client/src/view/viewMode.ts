/** 畫面版本：3D（WebGL）或 2D（Canvas 2D，省電、適合較舊的裝置）。只影響本機顯示，跟伺服器判定無關。 */
export type ViewMode = "3d" | "2d";
export const VIEW_MODE_OPTIONS: readonly ViewMode[] = ["3d", "2d"];

const STORAGE_KEY = "game123.viewMode";

function parse(value: string | null): ViewMode | null {
  return value === "2d" || value === "3d" ? value : null;
}

/** 網址 ?view= 優先（主控台的 QR Code 會帶），其次是這台裝置上次的選擇。 */
export function getViewMode(): ViewMode {
  const fromUrl = parse(new URLSearchParams(location.search).get("view"));
  if (fromUrl) return fromUrl;
  try {
    return parse(localStorage.getItem(STORAGE_KEY)) ?? "3d";
  } catch {
    return "3d";
  }
}

/** 記住使用者自己的選擇，並同步網址，避免 QR Code 帶的 ?view= 之後又把它蓋掉。 */
export function setViewMode(mode: ViewMode): void {
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // 無痕模式等情況存不了，網址參數仍然有效。
  }
  const url = new URL(location.href);
  url.searchParams.set("view", mode);
  history.replaceState(history.state, "", url);
}
