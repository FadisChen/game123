import type { HostView, PlayerView } from "./types";
import type { ViewMode } from "./viewMode";

let webglSupported: boolean | undefined;

function supportsWebGL(): boolean {
  if (webglSupported === undefined) {
    const gl = document.createElement("canvas").getContext("webgl2");
    webglSupported = gl !== null;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }
  return webglSupported;
}

/** 用動態載入分開打包：選 2D 的裝置完全不必下載 three.js。 */
async function load<T>(
  mode: ViewMode,
  load3d: () => Promise<T>,
  load2d: () => Promise<T>,
): Promise<T> {
  if (mode === "2d") return load2d();
  if (!supportsWebGL()) {
    console.warn("此裝置不支援 WebGL2，改用 2D 畫面");
    return load2d();
  }
  return load3d();
}

export function loadPlayerView(
  mode: ViewMode,
): Promise<(container: HTMLElement) => PlayerView> {
  return load<(container: HTMLElement) => PlayerView>(
    mode,
    async () => {
      const { GameScene } = await import("../game/Scene");
      return (container) => new GameScene(container);
    },
    async () => {
      const [{ FlatPlayerView }, { loadFlatAssets }] = await Promise.all([
        import("./flat/FlatPlayerView"),
        import("./flat/assets"),
      ]);
      // 圖要先載好再進場，否則第一眼會是空白。
      const assets = await loadFlatAssets("player");
      return (container) => new FlatPlayerView(container, assets);
    },
  );
}

export function loadHostView(
  mode: ViewMode,
): Promise<(container: HTMLElement) => HostView> {
  return load<(container: HTMLElement) => HostView>(
    mode,
    async () => {
      const { HostScene } = await import("../host/HostScene");
      return (container) => new HostScene(container);
    },
    async () => {
      const [{ FlatHostView }, { loadFlatAssets }] = await Promise.all([
        import("./flat/FlatHostView"),
        import("./flat/assets"),
      ]);
      // 圖要先載好再進場，否則第一眼會是空白。
      const assets = await loadFlatAssets("host");
      return (container) => new FlatHostView(container, assets);
    },
  );
}
