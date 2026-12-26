// 在瀏覽器裡執行（由 index.mjs 注入）：用 3D 場景離線算出 2D 畫面的圖。
import * as THREE from "three";
import {
  buildFieldEnvironment,
  lightScene,
} from "/src/game/fieldEnvironment.ts";
import { GhostVisual } from "/src/game/ghostVisual.ts";
import { loadBlenderPlayerGeometry } from "/src/game/blenderAssets.ts";
import { FIELD_LENGTH } from "/src/game/trackLayout.ts";
import {
  DOLL_TURN_FRAMES,
  FLAT_CAMERAS,
  RUNNER_GRID,
} from "/src/view/flat/cameras.ts";

const SUN = new THREE.Vector3(-18, 28, -21);

const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: true,
  preserveDrawingBuffer: true,
});
renderer.setPixelRatio(1);
const scene = new THREE.Scene();
lightScene(scene, renderer);
buildFieldEnvironment(scene);
const ghost = new GhostVisual(scene, new THREE.Vector3(0, 0, FIELD_LENGTH + 1));
const doll = scene.children.at(-1);
const dollBaseScale = doll.scale.x;
decorate();
const hemisphere = scene.children.find((o) => o.isHemisphereLight);
const sun = scene.children.find((o) => o.isDirectionalLight);
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.radius = 2;

/** 只在算圖時加的細節：右側麥田、牆角草叢與碎石、地面的粉筆圖案。 */
function decorate() {
  const wheat = scene.children.find(
    (o) => o.isInstancedMesh && o.count === 6500,
  );
  const mirrored = new THREE.InstancedMesh(
    wheat.geometry,
    wheat.material,
    wheat.count,
  );
  mirrored.instanceMatrix.copy(wheat.instanceMatrix);
  mirrored.instanceColor = wheat.instanceColor;
  mirrored.scale.x = -1;
  mirrored.castShadow = wheat.castShadow = true;
  mirrored.receiveShadow = true;
  mirrored.frustumCulled = false;
  scene.add(mirrored);

  const dummy = new THREE.Object3D();
  const scatter = (geometry, material, count, place) => {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    for (let i = 0; i < count; i++) {
      place(dummy, (n) => halton(i + 11, n));
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.castShadow = mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    scene.add(mesh);
  };
  // 麥子縮小當牆角的雜草，越靠牆越密。
  const weed = wheat.material.clone();
  weed.color.set(0x8c9a4e);
  scatter(wheat.geometry, weed, 420, (o, r) => {
    const side = r(2) < 0.5 ? -1 : 1;
    o.position.set(side * (17.6 - r(3) ** 3 * 5), 0, -8 + r(5) * 40);
    o.rotation.set(0, r(7) * 6.3, 0);
    o.scale.setScalar(0.28 + r(11) * 0.3);
  });
  scatter(
    new THREE.DodecahedronGeometry(0.1),
    new THREE.MeshStandardMaterial({ color: 0xb59f78, roughness: 1 }),
    130,
    (o, r) => {
      o.position.set((r(2) - 0.5) * 34, 0.01, -9 + r(3) * 42);
      o.rotation.set(r(5) * 6, r(7) * 6, 0);
      const size = 0.3 + r(11) ** 3 * 1.3;
      o.scale.set(size, size * 0.55, size);
    },
  );

  const canvas = document.createElement("canvas");
  canvas.width = 1536;
  canvas.height = 512;
  const ctx = canvas.getContext("2d");
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 26;
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.arc(256, 256, 165, 0, 7);
  ctx.moveTo(768, 85);
  ctx.lineTo(950, 405);
  ctx.lineTo(586, 405);
  ctx.closePath();
  ctx.rect(1120, 105, 300, 300);
  ctx.stroke();
  // 擦掉一些顆粒，像粉筆畫在沙地上。
  ctx.globalCompositeOperation = "destination-out";
  for (let i = 1; i < 9000; i++) {
    ctx.globalAlpha = 0.35 + halton(i, 5) * 0.6;
    ctx.fillRect(halton(i, 2) * 1536, halton(i, 3) * 512, 5, 4);
  }
  const chalk = new THREE.Mesh(
    new THREE.PlaneGeometry(13.5, 4.5),
    new THREE.MeshStandardMaterial({
      map: new THREE.CanvasTexture(canvas),
      transparent: true,
      opacity: 0.5,
      roughness: 1,
      depthWrite: false,
    }),
  );
  chalk.rotation.set(-Math.PI / 2, 0, Math.PI);
  chalk.position.set(0, 0.005, 15);
  chalk.receiveShadow = true;
  scene.add(chalk);
}

let runnerGeometry;
export async function ready() {
  runnerGeometry = await loadBlenderPlayerGeometry();
  for (let i = 0; i < 300; i++) {
    let count = 0;
    scene.traverse((o) => {
      if (o.userData.blenderAsset) count++;
    });
    if (count === 8) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Blender 模型沒有全部載入");
}

/**
 * 一次取樣：太陽在小圓盤內抖動，天光則從半球隨機一個方向打一盞有陰影的燈。
 * 多次平均後就是柔邊陰影＋環境光遮蔽，這是即時 3D 做不到的。
 */
const sky = sun.clone();
sky.color.set(0xdbe9ff);
sky.shadow = sun.shadow.clone();
sky.shadow.mapSize.set(1024, 1024);
scene.add(sky, sky.target);

function halton(index, base) {
  let result = 0;
  let f = 1;
  for (let i = index; i > 0; i = Math.floor(i / base)) {
    f /= base;
    result += f * (i % base);
  }
  return result;
}

function setLights(sample, focus) {
  const a = halton(sample + 1, 2) * Math.PI * 2;
  const r = Math.sqrt(halton(sample + 1, 3)) * 2.2;
  sun.target.position.copy(focus);
  sun.position
    .copy(SUN)
    .add(new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r))
    .add(focus);
  const b = halton(sample + 1, 5) * Math.PI * 2;
  const up = Math.sqrt(0.08 + 0.92 * halton(sample + 1, 7));
  const flat = Math.sqrt(1 - up * up);
  sky.target.position.copy(focus);
  sky.position
    .set(Math.cos(b) * flat, up, Math.sin(b) * flat)
    .multiplyScalar(45)
    .add(focus);
  hemisphere.intensity = 0.7;
  sky.intensity = 1.35;
  sun.intensity = 2.6;
}

function makeCamera(config) {
  const camera = new THREE.PerspectiveCamera(
    config.fov,
    config.width / config.height,
    0.1,
    260,
  );
  camera.position.set(...config.position);
  camera.lookAt(...config.target);
  camera.updateMatrixWorld();
  return camera;
}

/** 平均多次取樣（含次像素抖動當抗鋸齒）。回傳含透明度的 canvas；rect 是 plate 座標裡要算的區域。 */
function accumulate(camera, full, rect, out, samples, focus, plate = false) {
  renderer.setSize(out.width, out.height, false);
  const gl = renderer.getContext();
  const sum = new Float32Array(out.width * out.height * 4);
  const buffer = new Uint8Array(sum.length);
  for (let s = 0; s < samples; s++) {
    setLights(s, focus);
    const jitter = [halton(s + 1, 2) - 0.5, halton(s + 1, 3) - 0.5];
    camera.setViewOffset(
      full.width,
      full.height,
      rect.x + (jitter[0] * rect.width) / out.width,
      rect.y + (jitter[1] * rect.height) / out.height,
      rect.width,
      rect.height,
    );
    renderer.render(scene, camera);
    gl.readPixels(
      0,
      0,
      out.width,
      out.height,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      buffer,
    );
    for (let i = 0; i < sum.length; i++) sum[i] += buffer[i];
  }
  const canvas = document.createElement("canvas");
  canvas.width = out.width;
  canvas.height = out.height;
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(out.width, out.height);
  for (let y = 0; y < out.height; y++)
    for (let x = 0; x < out.width; x++) {
      const from = ((out.height - 1 - y) * out.width + x) * 4;
      const to = (y * out.width + x) * 4;
      const alpha = sum[from + 3];
      // WebGL 輸出是預乘 alpha，ImageData 要的是未預乘。
      for (let c = 0; c < 3; c++)
        image.data[to + c] = alpha ? (sum[from + c] / alpha) * 255 : 0;
      image.data[to + 3] = alpha / samples;
    }
  grade(image.data, plate);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** 調色：加對比與飽和、亮部偏暖暗部偏冷。背景與角色用同一套，疊起來才像同一張圖。 */
function grade(data, mutedSand) {
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i] / 255;
    let g = data[i + 1] / 255;
    let b = data[i + 2] / 255;
    const luma = r * 0.3 + g * 0.59 + b * 0.11;
    const curve = (v) => v + (v * v * (3 - 2 * v) - v) * 0.35;
    // 沙地本來就黃，只降黃色的飽和，天空、衣服與樹維持鮮豔。
    const yellow = mutedSand ? Math.max(0, Math.min(r, g) - b) : 0;
    const saturation = 1.14 - Math.min(0.42, yellow * 1.15);
    r = curve(luma + (r - luma) * saturation);
    g = curve(luma + (g - luma) * saturation);
    b = curve(luma + (b - luma) * saturation);
    const warm = (luma - 0.45) * 0.04;
    data[i] = Math.max(0, Math.min(1, r + warm)) * 255;
    data[i + 1] = Math.max(0, Math.min(1, g + warm * 0.35)) * 255;
    data[i + 2] = Math.max(0, Math.min(1, b - warm)) * 255;
  }
}

function toWebp(canvas, quality) {
  return canvas.toDataURL("image/webp", quality).split(",")[1];
}

/** 投影到 plate 像素座標。 */
function project(camera, config, x, y, z) {
  camera.clearViewOffset();
  const p = new THREE.Vector3(x, y, z).project(camera);
  return {
    x: (p.x * 0.5 + 0.5) * config.width,
    y: (-p.y * 0.5 + 0.5) * config.height,
  };
}

const CENTER = new THREE.Vector3(0, 0, 15);

export function bakePlate(name, samples) {
  const config = FLAT_CAMERAS[name];
  doll.scale.setScalar(dollBaseScale * config.dollScale);
  const camera = makeCamera(config);
  // 娃娃另外疊上去，但影子留在背景裡。
  const materials = [];
  doll.traverse((o) => {
    if (o.isMesh) materials.push(...[o.material].flat());
  });
  for (const m of materials) m.colorWrite = m.depthWrite = false;
  const canvas = accumulate(
    camera,
    config,
    { x: 0, y: 0, width: config.width, height: config.height },
    config,
    samples,
    CENTER,
    true,
  );
  for (const m of materials) m.colorWrite = m.depthWrite = true;
  return toWebp(canvas, 0.86);
}

function isolate(objects, work) {
  const background = scene.background;
  const hidden = scene.children.filter(
    (o) => !o.isLight && !objects.includes(o) && o.visible,
  );
  for (const o of hidden) o.visible = false;
  scene.background = null;
  try {
    return work();
  } finally {
    scene.background = background;
    for (const o of hidden) o.visible = true;
  }
}

export function bakeDoll(name, samples) {
  const config = FLAT_CAMERAS[name];
  const camera = makeCamera(config);
  doll.scale.setScalar(dollBaseScale * config.dollScale);
  // 轉一圈的包圍範圍，所有分格共用同一塊。
  const bounds = new THREE.Box3().setFromObject(doll);
  const radius = Math.max(bounds.max.x, -bounds.min.x) + 0.3;
  const xs = [];
  const ys = [];
  for (const y of [-0.05, bounds.max.y + 0.15])
    for (const x of [-radius, radius])
      for (const z of [-radius, radius]) {
        const p = project(camera, config, x, y, FIELD_LENGTH + 1 + z);
        xs.push(p.x);
        ys.push(p.y);
      }
  const rect = {
    x: Math.floor(Math.min(...xs)),
    y: Math.floor(Math.min(...ys)),
  };
  rect.width = Math.ceil(Math.max(...xs)) - rect.x;
  rect.height = Math.ceil(Math.max(...ys)) - rect.y;
  const scale = 1.5;
  const cell = {
    width: Math.round(rect.width * scale),
    height: Math.round(rect.height * scale),
  };
  const sheet = document.createElement("canvas");
  const count = DOLL_TURN_FRAMES + 1;
  sheet.width = cell.width * count;
  sheet.height = cell.height;
  const ctx = sheet.getContext("2d");
  isolate([doll], () => {
    for (let i = 0; i < count; i++) {
      ghost.update(Math.min(1, i / (DOLL_TURN_FRAMES - 1)), i === count - 1);
      ctx.drawImage(
        accumulate(camera, config, rect, cell, samples, doll.position),
        i * cell.width,
        0,
      );
    }
  });
  ghost.update(0, false);
  return { rect, cell, image: toWebp(sheet, 0.9) };
}

/** 模型是單一網格沒有骨架，直接依位置把腿和手臂繞關節轉，做出跨步姿勢。 */
function pose(geometry, stride) {
  const result = geometry.clone();
  const position = result.getAttribute("position");
  const v = new THREE.Vector3();
  const swing = (joint, angle, weight) => {
    const a = angle * weight;
    const y = v.y - joint;
    const z = v.z;
    v.y = joint + y * Math.cos(a) - z * Math.sin(a);
    v.z = y * Math.sin(a) + z * Math.cos(a);
  };
  for (let i = 0; i < position.count; i++) {
    v.fromBufferAttribute(position, i);
    const side = Math.sign(v.x);
    const arm = THREE.MathUtils.smoothstep(Math.abs(v.x), 0.2, 0.27);
    if (v.y < 0.9 && v.y > 0.3 && arm > 0)
      swing(0.82, side * stride * 0.4, arm);
    else if (v.y < 0.46)
      swing(
        0.46,
        -side * stride * 0.42,
        1 - THREE.MathUtils.smoothstep(v.y, 0.3, 0.46),
      );
    position.setXYZ(i, v.x, v.y, v.z);
  }
  result.computeVertexNormals();
  return result;
}

export function bakeRunners(name, samples) {
  const config = FLAT_CAMERAS[name];
  const camera = makeCamera(config);
  const grid = RUNNER_GRID;
  const sheet = document.createElement("canvas");
  sheet.width = grid.cellWidth * grid.xs.length * grid.poses;
  sheet.height = grid.cellHeight * grid.zs.length;
  const ctx = sheet.getContext("2d");
  const material = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.62,
  });
  const forward = new THREE.Vector3();
  camera.getWorldDirection(forward);
  const focal = config.height / 2 / Math.tan((config.fov * Math.PI) / 360);
  for (let p = 0; p < grid.poses; p++) {
    const mesh = new THREE.Mesh(pose(runnerGeometry, [0, 1, -1][p]), material);
    mesh.castShadow = mesh.receiveShadow = true;
    scene.add(mesh);
    isolate([mesh], () => {
      grid.zs.forEach((z, row) =>
        grid.xs.forEach((x, column) => {
          mesh.position.set(x, 0, z);
          const foot = project(camera, config, x, 0, z);
          const depth = mesh.position.clone().sub(camera.position).dot(forward);
          const ppm = focal / depth;
          const rect = {
            x: foot.x - (grid.widthM / 2) * ppm,
            y: foot.y - (grid.heightM - grid.footM) * ppm,
            width: grid.widthM * ppm,
            height: grid.heightM * ppm,
          };
          ctx.drawImage(
            accumulate(
              camera,
              config,
              rect,
              { width: grid.cellWidth, height: grid.cellHeight },
              samples,
              mesh.position,
            ),
            (p * grid.xs.length + column) * grid.cellWidth,
            row * grid.cellHeight,
          );
        }),
      );
    });
    scene.remove(mesh);
  }
  return toWebp(sheet, 0.9);
}
