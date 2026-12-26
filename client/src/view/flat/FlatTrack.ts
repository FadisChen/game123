import { FINISH_DISTANCE_M, STEP_TWEEN_MS } from "shared";
import {
  COLLAPSE_DURATION_MS,
  playerLaneX,
  playerWorldZ,
} from "../../game/trackLayout";
import type { FlatAssets } from "./assets";
import {
  DOLL_TURN_FRAMES,
  FLAT_CAMERAS,
  RUNNER_GRID,
  type FlatCamera,
} from "./cameras";

/** 角色比 3D 稍大，投影與手機上才看得清楚；車道最窄 1.46m，不會互相重疊。 */
const RUNNER_SCALE = 1.3;
const NAME_HEIGHT_M = 1.72 * RUNNER_SCALE;
const NAME_COLLAPSED_HEIGHT_M = 0.75;
const NUMBER_MIN_PX = 5;
/** 陽光在地面上的投影方向（每公尺身高），跟算圖用的太陽一致。 */
const SHADOW = { x: 18 / 28, z: 21 / 28 };
const GRAVITY = 9.8;
const EFFECTS = {
  step: { durationMs: 420, particles: 5 },
  damage: { durationMs: 700, particles: 18 },
  eliminated: { durationMs: 1100, particles: 22 },
  finished: { durationMs: 1800, particles: 34 },
} as const;
const CONFETTI = ["#ffd35c", "#f5729d", "#7fe3bb", "#6fc3f7", "#fff5de"];
const MOTES = 26;

export type FlatEffect = keyof typeof EFFECTS;

export interface FlatPlayer {
  playerId: string;
  name: string;
  distance: number;
  connected: boolean;
  eliminated: boolean;
  finished: boolean;
  boosted?: boolean;
}

interface Runner {
  player: FlatPlayer;
  number: number;
  x: number;
  z: number;
  fromZ: number;
  targetZ: number;
  stepStartedAt: number;
  /** 每一步換腳，走路姿勢才會左右交替。 */
  stepCount: number;
  collapsedAt: number | null;
}

/** 投影結果：螢幕座標，以及該深度下一公尺等於幾 px。 */
interface Projected {
  x: number;
  y: number;
  ppm: number;
}

function easeOut(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** 用索引產生固定的假亂數，粒子方向每一幀都要一樣。 */
function noise(seed: number): number {
  const value = Math.sin(seed * 127.1) * 43758.5453;
  return value - Math.floor(value);
}

function nearestIndex(values: readonly number[], value: number): number {
  let best = 0;
  for (let i = 1; i < values.length; i++)
    if (Math.abs(values[i] - value) < Math.abs(values[best] - value)) best = i;
  return best;
}

/** 固定機位的透視投影，跟算圖用的 three.js 相機等價。 */
class Projection {
  private readonly position: FlatCamera["position"];
  private readonly focal: number;
  private readonly forward: readonly [number, number, number];
  private readonly up: readonly [number, number, number];
  private readonly camera: FlatCamera;
  /** 背景圖座標→螢幕座標。 */
  scale = 1;
  offsetX = 0;
  offsetY = 0;

  constructor(camera: FlatCamera) {
    this.camera = camera;
    this.position = camera.position;
    this.focal = camera.height / 2 / Math.tan((camera.fov * Math.PI) / 360);
    const dy = camera.target[1] - camera.position[1];
    const dz = camera.target[2] - camera.position[2];
    const length = Math.hypot(dy, dz);
    // 兩個機位都在賽道中線上直視前方，所以畫面右方固定是 -x，不需要通用的外積。
    this.forward = [0, dy / length, dz / length];
    this.up = [0, dz / length, -dy / length];
  }

  /** 跟 3D 一樣以高度為準，寬度多的裁掉；超寬螢幕才改成填滿寬度。 */
  fit(width: number, height: number): void {
    const { camera } = this;
    this.scale = Math.max(height / camera.height, width / camera.width);
    this.offsetX = (width - camera.width * this.scale) / 2;
    // 超寬時裁掉上方的天空，保留下方的起點線。
    this.offsetY = height - camera.height * this.scale;
  }

  project(x: number, y: number, z: number): Projected {
    const dy = y - this.position[1];
    const dz = z - this.position[2];
    const depth = dy * this.forward[1] + dz * this.forward[2];
    const ppm = (this.focal / depth) * this.scale;
    return {
      x:
        this.offsetX +
        (this.camera.width / 2) * this.scale -
        (x - this.position[0]) * ppm,
      y:
        this.offsetY +
        (this.camera.height / 2) * this.scale -
        (dy * this.up[1] + dz * this.up[2]) * ppm,
      ppm,
    };
  }
}

/**
 * 2D 賽道：把 3D 場景離線算好的背景、娃娃與角色圖，用同一個透視疊在一般 2D 畫布上。
 * 鏡頭固定，只負責畫，不做任何判定。時間一律由 animate(now) 傳入，
 * 相容伺服器時間（玩家端）與 performance.now()（主控台）。
 */
export class FlatTrack {
  readonly canvas = document.createElement("canvas");
  ownId: string | null = null;
  labelFocus: ReadonlySet<string> | null = null;

  private readonly background = document.createElement("canvas");
  private readonly container: HTMLElement;
  private readonly assets: FlatAssets;
  private readonly projection: Projection;
  private readonly ctx = this.canvas.getContext("2d")!;
  private readonly runners = new Map<string, Runner>();
  private readonly effects: {
    kind: FlatEffect;
    x: number;
    z: number;
    startedAt: number;
  }[] = [];
  private readonly calm = window.matchMedia("(prefers-reduced-motion: reduce)");
  private width = 1;
  private height = 1;
  private finishDistanceM = FINISH_DISTANCE_M;
  private facing = 0;
  private looking = false;
  private now = 0;

  constructor(container: HTMLElement, assets: FlatAssets) {
    this.container = container;
    this.assets = assets;
    this.projection = new Projection(FLAT_CAMERAS[assets.name]);
    this.canvas.className = "game-canvas";
    this.canvas.style.display = "block";
    container.appendChild(this.canvas);
    this.resize();
    new ResizeObserver(() => this.resize()).observe(container);
  }

  private resize(): void {
    // 隱藏或尚未排版時尺寸是 0，保留 1px 避免縮放算出 0。
    this.width = Math.max(1, this.container.clientWidth);
    this.height = Math.max(1, this.container.clientHeight);
    const ratio = Math.min(window.devicePixelRatio, 2);
    this.canvas.width = Math.round(this.width * ratio);
    this.canvas.height = Math.round(this.height * ratio);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.ctx.imageSmoothingQuality = "high";
    this.projection.fit(this.width, this.height);
    this.drawBackground(ratio);
  }

  /** 背景只在尺寸改變時縮放一次，之後每幀直接貼上。 */
  private drawBackground(ratio: number): void {
    const { background, projection } = this;
    const camera = FLAT_CAMERAS[this.assets.name];
    background.width = this.canvas.width;
    background.height = this.canvas.height;
    const ctx = background.getContext("2d")!;
    ctx.imageSmoothingQuality = "high";
    ctx.scale(ratio, ratio);
    ctx.drawImage(
      this.assets.field,
      projection.offsetX,
      projection.offsetY,
      camera.width * projection.scale,
      camera.height * projection.scale,
    );
  }

  setFinishDistance(distance: number): void {
    this.finishDistanceM = distance;
  }

  setGhost(facing: number, looking: boolean): void {
    this.facing = facing;
    this.looking = looking;
  }

  setPlayers(players: readonly FlatPlayer[]): void {
    const seen = new Set<string>();
    players.forEach((player, index) => {
      seen.add(player.playerId);
      const x = playerLaneX(index, players.length);
      const z = playerWorldZ(index, player.distance, this.finishDistanceM);
      const runner = this.runners.get(player.playerId);
      if (!runner) {
        this.runners.set(player.playerId, {
          player: { ...player },
          number: index + 1,
          x,
          z,
          fromZ: z,
          targetZ: z,
          stepStartedAt: -Infinity,
          stepCount: 0,
          // 重新整理後才看到的出局玩家直接躺著，不補播動畫。
          collapsedAt: player.eliminated ? -Infinity : null,
        });
        return;
      }
      if (z < runner.targetZ) {
        // 新回合回到起點：直接歸位，不要倒著跑。
        runner.z = runner.fromZ = runner.targetZ = z;
        runner.stepStartedAt = -Infinity;
      } else if (z > runner.targetZ) {
        runner.fromZ = runner.z;
        runner.targetZ = z;
        runner.stepStartedAt = this.now;
        runner.stepCount++;
        this.playEffect(player.playerId, "step");
      }
      if (!player.eliminated) runner.collapsedAt = null;
      else runner.collapsedAt ??= this.now;
      runner.x = x;
      runner.number = index + 1;
      // 呼叫端會就地修改玩家物件，這裡要存自己的副本。
      runner.player = { ...player };
    });
    for (const id of this.runners.keys())
      if (!seen.has(id)) this.runners.delete(id);
  }

  positionOf(playerId: string): { x: number; z: number } | null {
    const runner = this.runners.get(playerId);
    return runner ? { x: runner.x, z: runner.z } : null;
  }

  /** 賽道座標（公尺）→畫布上的位置（CSS px）。 */
  project(x: number, y: number, z: number): Projected {
    return this.projection.project(x, y, z);
  }

  playEffect(playerId: string, kind: FlatEffect): void {
    const at = this.positionOf(playerId);
    if (at) this.effects.push({ kind, ...at, startedAt: this.now });
  }

  animate(now: number): void {
    this.now = now;
    for (const runner of this.runners.values())
      runner.z =
        runner.fromZ +
        (runner.targetZ - runner.fromZ) * easeOut(this.stepProgress(runner));
    for (let i = this.effects.length - 1; i >= 0; i--)
      if (
        now - this.effects[i].startedAt >
        EFFECTS[this.effects[i].kind].durationMs
      )
        this.effects.splice(i, 1);
  }

  private stepProgress(runner: Runner): number {
    return clamp01((this.now - runner.stepStartedAt) / STEP_TWEEN_MS);
  }

  render(): void {
    this.ctx.drawImage(this.background, 0, 0, this.width, this.height);
    this.drawCloudShadows();
    this.drawDoll();
    // 遠的先畫，近的蓋在前面。
    const runners = [...this.runners.values()].sort((a, b) => b.z - a.z);
    for (const runner of runners) this.drawShadow(runner);
    for (const effect of this.effects) this.drawGroundRing(effect);
    for (const runner of runners) this.drawRunner(runner);
    for (const effect of this.effects) this.drawParticles(effect);
    this.drawMotes();
    // 名牌最後畫，才不會被前面的人蓋住。
    for (const runner of runners) this.drawName(runner);
  }

  /** 緩慢飄過場地的雲影，讓固定的背景有生氣。 */
  private drawCloudShadows(): void {
    if (this.calm.matches) return;
    const { ctx } = this;
    for (let i = 0; i < 3; i++) {
      const travel = (performance.now() / 1000 / 70 + i / 3) % 1;
      const at = this.project(34 - travel * 68, 0, 5 + i * 11);
      const rx = 9 * at.ppm;
      const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
      gradient.addColorStop(0, "rgb(48 38 62 / .17)");
      gradient.addColorStop(1, "rgb(48 38 62 / 0)");
      ctx.save();
      ctx.translate(at.x, at.y);
      ctx.scale(1, 0.36);
      ctx.fillStyle = gradient;
      ctx.fillRect(-rx, -rx, rx * 2, rx * 2);
      ctx.restore();
    }
  }

  private drawDoll(): void {
    const { ctx, projection } = this;
    const { rect, cell } = this.assets.dollLayout;
    const frame = this.looking
      ? DOLL_TURN_FRAMES
      : Math.round(clamp01(this.facing) * (DOLL_TURN_FRAMES - 1));
    const x = projection.offsetX + rect.x * projection.scale;
    const y = projection.offsetY + rect.y * projection.scale;
    const width = rect.width * projection.scale;
    const height = rect.height * projection.scale;
    if (this.looking) {
      // 正在看的時候背後泛紅光，投影在遠處也看得出來。
      const cx = x + width / 2;
      const cy = y + height * 0.3;
      const radius = height * 0.95;
      const pulse = this.calm.matches
        ? 0.5
        : 0.42 + Math.sin(performance.now() / 130) * 0.1;
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
      glow.addColorStop(0, `rgb(255 44 58 / ${pulse})`);
      glow.addColorStop(1, "rgb(255 44 58 / 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    }
    ctx.drawImage(
      this.assets.doll,
      frame * cell.width,
      0,
      cell.width,
      cell.height,
      x,
      y,
      width,
      height,
    );
  }

  private collapseOf(runner: Runner): number {
    return runner.collapsedAt === null
      ? 0
      : easeOut(
          clamp01((this.now - runner.collapsedAt) / COLLAPSE_DURATION_MS),
        );
  }

  private drawShadow(runner: Runner): void {
    const { ctx } = this;
    const collapse = this.collapseOf(runner);
    const own = runner.player.playerId === this.ownId;
    const foot = this.project(runner.x, 0, runner.z);
    if (own && collapse === 0) {
      ctx.fillStyle = "rgb(160 237 195 / .5)";
      ctx.strokeStyle = "#f4fff0";
      ctx.lineWidth = Math.max(1.5, foot.ppm * 0.045);
      this.groundEllipse(runner.x, runner.z, 0.72);
      ctx.fill();
      ctx.stroke();
    }
    // 兩層半透明橢圓：長影子加腳邊的接觸陰影。
    const length = 1.35 * RUNNER_SCALE * (1 - collapse);
    const tip = this.project(
      runner.x + SHADOW.x * length - collapse * 0.75 * RUNNER_SCALE,
      0,
      runner.z + SHADOW.z * length,
    );
    const angle = Math.atan2(tip.y - foot.y, tip.x - foot.x);
    const reach = Math.hypot(tip.x - foot.x, tip.y - foot.y);
    ctx.fillStyle = "rgb(58 38 30 / .3)";
    ctx.beginPath();
    ctx.ellipse(
      (foot.x + tip.x) / 2,
      (foot.y + tip.y) / 2,
      reach / 2 + foot.ppm * 0.26,
      foot.ppm * 0.26,
      angle,
      0,
      Math.PI * 2,
    );
    ctx.fill();
    ctx.fillStyle = "rgb(48 30 26 / .28)";
    this.groundEllipse(runner.x, runner.z, 0.35);
    ctx.fill();
  }

  /** 貼在地面上的圓（透視下近似橢圓）；只建立路徑，由呼叫端決定填色或描邊。 */
  private groundEllipse(x: number, z: number, radius: number): void {
    const center = this.project(x, 0.02, z);
    const near = this.project(x, 0.02, z - radius);
    const far = this.project(x, 0.02, z + radius);
    this.ctx.beginPath();
    this.ctx.ellipse(
      center.x,
      (near.y + far.y) / 2,
      radius * center.ppm,
      Math.max(0.5, Math.abs(near.y - far.y) / 2),
      0,
      0,
      Math.PI * 2,
    );
  }

  private drawRunner(runner: Runner): void {
    const { ctx } = this;
    const grid = RUNNER_GRID;
    const { player } = runner;
    const collapse = this.collapseOf(runner);
    const progress = this.stepProgress(runner);
    const stride = Math.sin(progress * Math.PI);
    const side = runner.stepCount % 2 ? 1 : -1;
    const pose = collapse === 0 && stride > 0.35 ? (side > 0 ? 1 : 2) : 0;
    const column = pose * grid.xs.length + nearestIndex(grid.xs, runner.x);
    const row = nearestIndex(grid.zs, runner.z);
    const jump =
      player.finished && !this.calm.matches
        ? Math.abs(Math.sin(performance.now() / 210 + runner.number)) * 0.22
        : 0;
    const foot = this.project(runner.x, stride * 0.05 + jump, runner.z);
    const ppm = foot.ppm * RUNNER_SCALE;

    ctx.save();
    ctx.translate(foot.x, foot.y);
    if (player.boosted && !player.eliminated && !player.finished) {
      const glow = ctx.createRadialGradient(
        0,
        -ppm * 0.7,
        0,
        0,
        -ppm * 0.7,
        ppm * 1.15,
      );
      glow.addColorStop(0, "rgb(255 214 74 / .85)");
      glow.addColorStop(1, "rgb(255 190 40 / 0)");
      ctx.fillStyle = glow;
      ctx.fillRect(-ppm * 1.2, -ppm * 1.9, ppm * 2.4, ppm * 2.4);
    }
    // 倒下時以腳為軸往畫面右側倒，躺平後往上抬一點，身體才會貼在地面而不是陷進去。
    ctx.translate(0, -collapse * ppm * 0.2);
    ctx.rotate((Math.PI / 2) * collapse + stride * 0.05 * side);
    const draw = (source: CanvasImageSource, alpha: number): void => {
      ctx.globalAlpha = alpha;
      ctx.drawImage(
        source,
        column * grid.cellWidth,
        row * grid.cellHeight,
        grid.cellWidth,
        grid.cellHeight,
        (-grid.widthM / 2) * ppm,
        (grid.footM - grid.heightM) * ppm,
        grid.widthM * ppm,
        grid.heightM * ppm,
      );
    };
    const { normal, offline, out } = this.assets.runner;
    if (collapse < 1) draw(player.connected ? normal : offline, 1);
    if (collapse > 0) draw(out, collapse);
    ctx.globalAlpha = 1;
    ctx.restore();

    const size = ppm * 0.13;
    if (collapse === 0 && size >= NUMBER_MIN_PX) {
      const back = this.project(
        runner.x,
        0.66 * RUNNER_SCALE + stride * 0.05 + jump,
        runner.z - 0.24 * RUNNER_SCALE,
      );
      ctx.fillStyle = "#f7f4e4";
      ctx.font = `700 ${size}px Arial, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(runner.number).padStart(3, "0"), back.x, back.y);
    }
  }

  private drawName(runner: Runner): void {
    const { player } = runner;
    const own = player.playerId === this.ownId;
    if (!own && this.labelFocus && !this.labelFocus.has(player.playerId))
      return;
    const { ctx } = this;
    const collapse = this.collapseOf(runner);
    const at = this.project(
      runner.x,
      NAME_HEIGHT_M + (NAME_COLLAPSED_HEIGHT_M - NAME_HEIGHT_M) * collapse,
      runner.z,
    );
    const status = player.finished
      ? " 🏆"
      : player.eliminated
        ? " 💀"
        : !player.connected
          ? " 📴"
          : player.boosted
            ? " ⚡"
            : "";
    const text = `${own ? "你" : player.name}${status}`;
    const size = Math.min(15, Math.max(10, at.ppm * 0.34)) + (own ? 2 : 0);
    ctx.font = `600 ${size}px system-ui, "Microsoft JhengHei", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const boxWidth = ctx.measureText(text).width + size * 1.1;
    const boxHeight = size * 1.6;
    const y = at.y - boxHeight / 2;
    ctx.globalAlpha = player.eliminated ? 0.7 : 1;
    ctx.fillStyle = own ? "#a0edc3" : "#1b2f33c7";
    ctx.strokeStyle = own ? "#f4fff0" : "#fff5de38";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(
      at.x - boxWidth / 2,
      y - boxHeight / 2,
      boxWidth,
      boxHeight,
      boxHeight / 2,
    );
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = own ? "#143029" : "#fff5de";
    ctx.fillText(text, at.x, y + size * 0.06);
    ctx.globalAlpha = 1;
  }

  private effectProgress(effect: (typeof this.effects)[number]): number {
    return clamp01(
      (this.now - effect.startedAt) / EFFECTS[effect.kind].durationMs,
    );
  }

  private drawGroundRing(effect: (typeof this.effects)[number]): void {
    if (effect.kind === "step") return;
    const { ctx } = this;
    const t = this.effectProgress(effect);
    const reach = { damage: 1, eliminated: 2.4, finished: 1.8 }[effect.kind];
    const unit = this.project(effect.x, 0, effect.z).ppm;
    ctx.globalAlpha = 1 - t;
    ctx.strokeStyle = effect.kind === "finished" ? "#ffd35c" : "#f0384d";
    ctx.lineWidth = Math.max(1.5, unit * 0.14 * (1 - t));
    this.groundEllipse(effect.x, effect.z, 0.25 + reach * easeOut(t));
    ctx.stroke();
    if (effect.kind === "finished") this.drawBeam(effect.x, effect.z, 1 - t);
    ctx.globalAlpha = 1;
  }

  /** 抵達終點的金色光柱。 */
  private drawBeam(x: number, z: number, strength: number): void {
    const { ctx } = this;
    const foot = this.project(x, 0, z);
    const top = this.project(x, 5.5, z);
    const half = foot.ppm * 0.62;
    const gradient = ctx.createLinearGradient(0, foot.y, 0, top.y);
    gradient.addColorStop(0, "rgb(255 217 102 / .75)");
    gradient.addColorStop(1, "rgb(255 217 102 / 0)");
    ctx.globalAlpha = strength;
    ctx.fillStyle = gradient;
    ctx.fillRect(foot.x - half, top.y, half * 2, foot.y - top.y);
  }

  private drawParticles(effect: (typeof this.effects)[number]): void {
    const { ctx } = this;
    const { kind } = effect;
    const t = this.effectProgress(effect);
    const seconds = (t * EFFECTS[kind].durationMs) / 1000;
    for (let i = 0; i < EFFECTS[kind].particles; i++) {
      const angle = noise(i + 3) * Math.PI * 2;
      if (kind === "step") {
        // 腳邊揚起的沙塵。
        const at = this.project(
          effect.x + Math.cos(angle) * (0.15 + t * 0.4),
          0.05 + t * 0.22 * noise(i + 20),
          effect.z + Math.sin(angle) * (0.1 + t * 0.25),
        );
        ctx.fillStyle = `rgb(243 226 182 / ${0.5 * (1 - t)})`;
        ctx.beginPath();
        ctx.arc(at.x, at.y, at.ppm * (0.06 + t * 0.14), 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      const festive = kind === "finished";
      const speed = 0.9 + noise(i + 50) * 1.6;
      const lift = (festive ? 4.6 : 2.3) + noise(i + 90) * 2.4;
      const height = Math.max(
        0.05,
        0.5 +
          lift * seconds -
          0.5 * (festive ? 6 : GRAVITY) * seconds * seconds,
      );
      const at = this.project(
        effect.x + Math.cos(angle) * speed * seconds,
        height,
        effect.z + Math.sin(angle) * speed * seconds,
      );
      ctx.globalAlpha = 1 - t * t;
      ctx.fillStyle = festive ? CONFETTI[i % CONFETTI.length] : "#e5344a";
      const size = at.ppm * (festive ? 0.17 : 0.08 + noise(i + 7) * 0.07);
      if (festive) {
        ctx.save();
        ctx.translate(at.x, at.y);
        ctx.rotate(seconds * 7 + i);
        ctx.fillRect(
          -size / 2,
          -size / 2,
          size,
          size * Math.abs(Math.cos(seconds * 9 + i)),
        );
        ctx.restore();
      } else {
        ctx.beginPath();
        ctx.arc(at.x, at.y, size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }

  /** 空中飄浮、會反光的細小麥絮。 */
  private drawMotes(): void {
    if (this.calm.matches) return;
    const { ctx } = this;
    const time = performance.now() / 1000;
    for (let i = 0; i < MOTES; i++) {
      const drift = (noise(i + 1) + time * (0.006 + noise(i + 2) * 0.01)) % 1;
      const at = this.project(
        20 - drift * 40,
        0.8 + noise(i + 8) * 4 + Math.sin(time * 0.6 + i) * 0.4,
        -4 + noise(i + 5) * 32,
      );
      const twinkle = 0.25 + 0.3 * Math.sin(time * 1.4 + i * 2.1) ** 2;
      ctx.fillStyle = `rgb(255 247 214 / ${twinkle * Math.sin(drift * Math.PI)})`;
      ctx.beginPath();
      ctx.arc(at.x, at.y, Math.max(0.8, at.ppm * 0.045), 0, Math.PI * 2);
      ctx.fill();
    }
  }
}
