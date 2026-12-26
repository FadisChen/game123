import type { FlatCameraName } from "./cameras";
import layout from "./assets/layout.json";
import hostField from "./assets/host-field.webp";
import hostDoll from "./assets/host-doll.webp";
import hostRunner from "./assets/host-runner.webp";
import playerField from "./assets/player-field.webp";
import playerDoll from "./assets/player-doll.webp";
import playerRunner from "./assets/player-runner.webp";

/** 圖檔都由 `npm run bake:flat` 產生，不要手動編輯。 */
const URLS = {
  host: { field: hostField, doll: hostDoll, runner: hostRunner },
  player: { field: playerField, doll: playerDoll, runner: playerRunner },
};

type Source = HTMLImageElement | HTMLCanvasElement;

export interface FlatAssets {
  name: FlatCameraName;
  field: Source;
  doll: Source;
  dollLayout: (typeof layout)[FlatCameraName];
  runner: { normal: Source; offline: Source; out: Source };
}

async function loadImage(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/** 整張角色圖乘上一個灰色，跟 3D 版斷線／出局的染色一致。 */
function tint(source: HTMLImageElement, color: string): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = source.naturalWidth;
  canvas.height = source.naturalHeight;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(source, 0, 0);
  ctx.globalCompositeOperation = "saturation";
  ctx.fillStyle = "#808080";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = "multiply";
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(source, 0, 0);
  return canvas;
}

export async function loadFlatAssets(
  name: FlatCameraName,
): Promise<FlatAssets> {
  const urls = URLS[name];
  const [field, doll, runner] = await Promise.all([
    loadImage(urls.field),
    loadImage(urls.doll),
    loadImage(urls.runner),
  ]);
  return {
    name,
    field,
    doll,
    dollLayout: layout[name],
    runner: {
      normal: runner,
      offline: tint(runner, "#f0f0f0"),
      out: tint(runner, "#c8c8c8"),
    },
  };
}
