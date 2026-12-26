/**
 * 用現有的 3D 場景離線算出 2D 畫面的素材（背景、娃娃轉身、角色姿勢）。
 * 改了 3D 場景／模型或 client/src/view/flat/cameras.ts 之後執行：npm run bake:flat
 * 環境變數：BAKE_SAMPLES（背景取樣數，預設 48）、BAKE_ONLY（host 或 player）。
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { createServer } from "vite";

const root = fileURLToPath(new URL("../..", import.meta.url));
const output = path.join(root, "client/src/view/flat/assets");
const samples = Number(process.env.BAKE_SAMPLES ?? 48);
const spriteSamples = Math.max(4, Math.round(samples / 2));

const server = await createServer({
  root: path.join(root, "client"),
  server: { port: 5199 },
  logLevel: "warn",
});
await server.listen();
const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH,
});
try {
  const page = await browser.newPage();
  page.on("pageerror", (error) => console.error(error));
  await page.route("**/bake", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  const { port } = server.httpServer.address();
  await page.goto(`http://localhost:${port}/bake`);
  const module = `/@fs${path.join(root, "scripts/bake-flat-view/page.js")}`;
  await page.evaluate(async (url) => {
    window.bake = await import(url);
    await window.bake.ready();
  }, module);
  const save = (name, base64) =>
    writeFile(path.join(output, name), Buffer.from(base64, "base64"));
  const layoutPath = path.join(output, "layout.json");
  // 只重算其中一個視角時，另一個的版面資料要留著。
  const layout = JSON.parse(
    await readFile(layoutPath, "utf8").catch(() => "{}"),
  );
  for (const view of ["host", "player"]) {
    if (process.env.BAKE_ONLY && process.env.BAKE_ONLY !== view) continue;
    const run = (method, count) =>
      page.evaluate(([m, v, n]) => window.bake[m](v, n), [method, view, count]);
    await save(`${view}-field.webp`, await run("bakePlate", samples));
    const { image, ...doll } = await run("bakeDoll", spriteSamples);
    await save(`${view}-doll.webp`, image);
    layout[view] = doll;
    await save(`${view}-runner.webp`, await run("bakeRunners", spriteSamples));
    console.log(`${view} 完成`);
  }
  await writeFile(layoutPath, `${JSON.stringify(layout, null, 2)}\n`);
} finally {
  await browser.close();
  await server.close();
}
