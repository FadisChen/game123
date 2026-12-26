import { test, expect } from "@playwright/test";

test("host switches to 2D, players inherit it, and a full 2D round never loads three.js", async ({
  browser,
}) => {
  const hostContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const playerContext = await browser.newContext({
    viewport: { width: 844, height: 390 },
  });
  const host = await hostContext.newPage();
  const player = await playerContext.newPage();
  const errors: string[] = [];
  const threeRequests: string[] = [];
  for (const page of [host, player])
    page.on("pageerror", (error) => errors.push(error.message));
  player.on("request", (request) => {
    if (/three(\.module|\.js|_)|\/game\/Scene\.ts/.test(request.url()))
      threeRequests.push(request.url());
  });
  try {
    // 從 3D 主控台切過去，同一間房要接得回來。
    await host.goto("/host");
    const room = (await host.locator(".room-code").textContent())!.trim();
    await host.getByRole("button", { name: "2D", exact: true }).click();
    await expect(
      host.getByRole("button", { name: "2D", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(host.locator(".room-code")).toHaveText(room);

    host.on("request", (request) => {
      if (/\/host\/HostScene\.ts/.test(request.url()))
        threeRequests.push(request.url());
    });
    // 固定鏡頭：不顯示鏡頭模式按鈕。
    await expect(
      host.getByRole("button", { name: "領先者", exact: true }),
    ).toHaveCount(0);
    const joinUrl = await host
      .getByRole("link", { name: /開啟玩家加入頁/ })
      .getAttribute("href");
    expect(new URL(joinUrl!).searchParams.get("view")).toBe("2d");

    await player.goto(joinUrl!);
    await expect(player.getByRole("checkbox")).toBeChecked();
    await player.getByPlaceholder("你的名字").fill("平面玩家");
    await player.getByRole("button", { name: "加入遊戲" }).click();
    await player.getByRole("button", { name: "我知道了" }).click();
    await host.getByRole("button", { name: "開始遊戲" }).click();
    await expect(
      host.getByRole("button", { name: "2D", exact: true }),
    ).toBeHidden();
    await expect(player.locator(".foot-button--left")).toBeVisible();
    await player.keyboard.press("ArrowLeft");
    await player.waitForTimeout(400);
    await player.keyboard.press("ArrowRight");
    await expect(
      host.locator('.game-status[data-status="looking"]'),
    ).toBeVisible({ timeout: 20_000 });
    await expect(player.locator(".game-canvas")).toBeVisible();

    // 畫面切換不影響重新連線。
    await player.reload();
    await expect(player.locator(".foot-button--left")).toBeVisible();
    await expect(player.locator(".game-canvas")).toBeVisible();
    expect(threeRequests).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await hostContext.close();
    await playerContext.close();
  }
});

test("a player's own view choice overrides the QR code and is remembered", async ({
  page,
}) => {
  await page.goto("/join/ABCD?view=2d");
  const toggle = page.getByRole("checkbox");
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await page.goto("/join/ABCD");
  await expect(toggle).not.toBeChecked();
});

test("2D host keeps a fixed 3D-like angle: runners shrink toward the doll and the intro never blocks the start", async ({
  page,
}) => {
  await page.route("**/flat-preview", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<body style='margin:0'><div id='stage' style='width:1000px;height:640px'></div></body>",
    }),
  );
  await page.goto("/flat-preview");
  const result = await page.evaluate(async () => {
    const path = "/src/view/loadView.ts";
    const { loadHostView } = await import(path);
    const view = (await loadHostView("2d"))(document.getElementById("stage")!);
    const make = (id: string, distance: number) => ({
      playerId: id,
      name: id,
      distance,
      score: 3,
      connected: true,
      eliminated: false,
      finished: false,
    });
    const settle = async (ms: number) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        view.render();
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
    };
    view.setFinishDistance(30);
    view.updateAvatars([make("a", 0), make("b", 0)]);
    await settle(50);
    const start = view.screenPositionOf("a");
    const startB = view.screenPositionOf("b");
    view.setCameraMode("leader");
    view.setDirectionPressed("ArrowRight", true);
    await settle(300);
    const untouched = view.screenPositionOf("a");
    view.updateAvatars([make("a", 30), make("b", 0)]);
    await settle(600);
    const finish = view.screenPositionOf("a");
    let started = false;
    view.playStartCinematic(() => (started = true));
    return { start, startB, untouched, finish, started };
  });
  expect(result.untouched).toEqual(result.start);
  // 遠處在畫面上方，而且兩側車道往中央收攏（透視）。
  expect(result.finish.y).toBeLessThan(result.start.y - 150);
  expect(Math.abs(result.finish.x - 500)).toBeLessThan(
    Math.abs(result.start.x - 500) * 0.75,
  );
  expect(result.start.x).toBeGreaterThan(result.startB.x);
  expect(result.started).toBe(true);
});
