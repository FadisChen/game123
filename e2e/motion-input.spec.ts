import { test, expect, type Page } from "@playwright/test";
import { mockIosMotionPermission } from "./support/motionPermission";

async function emitVerticalMotion(page: Page, y: number): Promise<void> {
  await page.evaluate((value) => {
    const event = new Event("devicemotion");
    Object.defineProperty(event, "acceleration", {
      value: { x: 0, y: value, z: 0 },
    });
    window.dispatchEvent(event);
  }, y);
}

test("switching an existing first-person player to motion hides the canvas and restores it in main mode", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const playerContext = await browser.newContext({
    viewport: { width: 900, height: 420 },
  });
  const host = await hostContext.newPage();
  const player = await playerContext.newPage();
  try {
    await mockIosMotionPermission(player);
    await host.goto("/host.html");
    const room = (await host.locator(".room-code").textContent())!.trim();
    await player.goto(`/join/${room}`);
    await player.getByPlaceholder("你的名字").fill("切換模式");
    await player.getByRole("button", { name: "加入遊戲" }).click();
    await player.getByRole("button", { name: "我知道了" }).click();
    await expect(player.locator(".game-canvas")).toBeVisible();
    await host.getByRole("button", { name: "感應式", exact: true }).click();
    await expect(player.locator(".game-canvas")).toBeHidden();
    await player.getByRole("button", { name: "我知道了" }).click();
    for (let i = 0; i < 7; i++) await emitVerticalMotion(player, 0);
    await host.getByRole("button", { name: "開始遊戲" }).click();
    await expect(player.locator(".motion-prompt")).toBeVisible();
    await expect(player.locator(".game-canvas")).toBeHidden();
    await player.screenshot({
      path: "artifacts/ui-previews/motion-player.png",
    });
    await player.setViewportSize({ width: 390, height: 844 });
    await expect(player.locator(".landscape-guard")).toBeHidden();
    await player.screenshot({
      path: "artifacts/ui-previews/motion-player-portrait.png",
    });
    await host.getByRole("button", { name: "結束遊戲" }).click();
    await expect(player.locator(".motion-prompt")).toBeHidden();
    await host.getByRole("button", { name: "關閉排名" }).click();
    await host.getByRole("button", { name: "重新開始" }).click();
    await host.getByRole("button", { name: "主視角", exact: true }).click();
    await expect(player.locator(".landscape-guard")).toBeVisible();
    await player.setViewportSize({ width: 900, height: 420 });
    await expect(player.locator(".landscape-guard")).toBeHidden();
    await player.getByRole("button", { name: "我知道了" }).click();
    await host.getByRole("button", { name: "開始遊戲" }).click();
    await expect(player.locator(".game-canvas")).toBeVisible();
    await expect(player.locator(".foot-button--left")).toBeVisible();
    await expect(player.locator(".motion-prompt")).toBeHidden();
  } finally {
    await hostContext.close();
    await playerContext.close();
  }
});

test("motion mode turns one vertical shake into alternating steps", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const playerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const host = await hostContext.newPage();
  const player = await playerContext.newPage();
  const sent: string[] = [];

  try {
    await host.goto("/host.html");
    const roomCode = (await host.locator(".room-code").textContent())!.trim();
    await host.getByRole("button", { name: "感應式", exact: true }).click();
    await expect(
      host.getByRole("button", { name: "感應式", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");

    await mockIosMotionPermission(player);
    player.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        const text = String(payload);
        if (!text.includes('["player:step",')) return;
        sent.push(JSON.parse(text.slice(text.indexOf("[")))[1].foot);
      });
    });

    await player.goto(`/join/${roomCode}`);
    await expect(player.locator(".landscape-guard")).toBeHidden({ timeout: 2000 });
    await player.getByPlaceholder("你的名字").fill("Motion");
    await player.getByRole("button", { name: "加入遊戲" }).click();
    await expect(player.locator(".landscape-guard")).toBeHidden({ timeout: 2000 });
    await player.getByRole("button", { name: "我知道了" }).click();
    await expect(player.locator(".step-hint")).toHaveText(
      "上下晃動，一次前進一步",
    );

    for (let i = 0; i < 7; i++) await emitVerticalMotion(player, 0);
    await host.getByRole("button", { name: "開始遊戲" }).click();
    await expect(player.locator(".player-controls")).toBeVisible();
    await expect(player.locator(".foot-button--left")).toBeHidden();
    await expect(player.locator(".game-canvas")).toHaveCount(0);
    await expect(player.locator("#app")).toHaveCSS(
      "background-color",
      "rgb(0, 0, 0)",
    );
    await expect(player.locator(".player-hud")).toBeHidden();
    await expect(player.locator(".motion-prompt")).toContainText(
      "請看主辦方畫面",
    );
    await player.setViewportSize({ width: 390, height: 844 });
    await expect(player.locator(".landscape-guard")).toBeHidden();
    await player.keyboard.press("ArrowLeft");
    expect(sent).toEqual([]);

    await emitVerticalMotion(player, 4);
    await emitVerticalMotion(player, 4);
    await expect.poll(() => sent.length).toBe(1);
    await expect.poll(() => sent[0]).toBe("left");

    await player.waitForTimeout(400);
    // 冷卻結束後仍持續收到靜止樣本，才會重新接受下一次晃動。
    await emitVerticalMotion(player, 0);
    await emitVerticalMotion(player, 4);
    await expect.poll(() => sent.length).toBe(2);
    expect(sent).toEqual(["left", "right"]);
    await host.getByRole("button", { name: "暫停遊戲" }).click();
    await expect(player.locator(".motion-prompt")).toContainText("遊戲暫停");
    await player.waitForTimeout(400);
    await emitVerticalMotion(player, 0);
    await emitVerticalMotion(player, 4);
    expect(sent).toHaveLength(2);
    await host.getByRole("button", { name: "繼續遊戲" }).click();
    await expect(player.locator(".motion-prompt")).toContainText(
      "請看主辦方畫面",
    );
  } finally {
    await hostContext.close();
    await playerContext.close();
  }
});

test("motion player vibrates instead of flashing red when a step is caught", async ({ browser }) => {
  const hostContext = await browser.newContext();
  const playerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const host = await hostContext.newPage();
  const player = await playerContext.newPage();

  try {
    await host.goto("/host.html");
    const roomCode = (await host.locator(".room-code").textContent())!.trim();
    await host.getByRole("button", { name: "感應式", exact: true }).click();
    // 關掉判定寬容期，鬼一回頭踩腳就會扣分，不必猜測等待時間。
    const graceOff = host.getByRole("button", { name: "關", exact: true });
    await graceOff.click();
    await expect(graceOff).toHaveAttribute("aria-pressed", "true");
    await player.addInitScript(() => {
      Object.defineProperty(window, "damageVibrations", { value: [] });
      Object.defineProperty(navigator, "vibrate", {
        configurable: true,
        value: () => {
          (window as Window & { damageVibrations: boolean[] }).damageVibrations.push(true);
          return true;
        },
      });
    });
    await mockIosMotionPermission(player);
    await player.goto(`/join/${roomCode}`);
    await player.getByPlaceholder("你的名字").fill("受傷感應玩家");
    await player.getByRole("button", { name: "加入遊戲" }).click();
    await player.getByRole("button", { name: "我知道了" }).click();
    for (let i = 0; i < 7; i++) await emitVerticalMotion(player, 0);

    await host.getByRole("button", { name: "開始遊戲" }).click();
    await expect(host.locator('.game-status[data-status="looking"]')).toBeVisible({ timeout: 20_000 });
    await emitVerticalMotion(player, 0);
    await emitVerticalMotion(player, 4);
    await expect
      .poll(() =>
        player.evaluate(
          () => (window as Window & { damageVibrations: boolean[] }).damageVibrations.length,
        ),
      )
      .toBeGreaterThan(0);
    await expect(player.locator(".damage-flash")).toBeHidden();
  } finally {
    await hostContext.close();
    await playerContext.close();
  }
});

test("motion mode falls back to foot buttons when the sensor never reports data", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const playerContext = await browser.newContext({
    viewport: { width: 900, height: 420 },
  });
  const host = await hostContext.newPage();
  const player = await playerContext.newPage();
  const sent: string[] = [];

  try {
    await host.goto("/host.html");
    const roomCode = (await host.locator(".room-code").textContent())!.trim();
    await host.getByRole("button", { name: "感應式", exact: true }).click();

    await mockIosMotionPermission(player);
    player.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        const text = String(payload);
        if (!text.includes('["player:step",')) return;
        sent.push(JSON.parse(text.slice(text.indexOf("[")))[1].foot);
      });
    });
    await player.goto(`/join/${roomCode}`);
    await player.getByPlaceholder("你的名字").fill("Fallback");
    await player.getByRole("button", { name: "加入遊戲" }).click();
    await player.getByRole("button", { name: "我知道了" }).click();
    await host.getByRole("button", { name: "開始遊戲" }).click();
    await player.waitForTimeout(1600);
    // 感應逾時後改用按鈕：本機沒有真正的感應器，其他玩家若有感應器仍可正常使用直式晃動操作。
    await expect(player.locator(".foot-button--left")).toBeVisible();
    await expect(player.locator(".step-hint")).toHaveText(
      "感應器無法使用，請改用下方左右腳按鈕",
    );
    await expect(player.locator(".motion-help")).toContainText(
      "收不到感應器訊號",
    );
    await expect(player.locator(".game-canvas")).toHaveCount(0);
    await expect(player.locator(".motion-prompt")).toBeVisible();
    await expect(player.locator(".landscape-guard")).toBeHidden();
    await player.setViewportSize({ width: 390, height: 844 });
    await expect(player.locator(".landscape-guard")).toBeVisible();
    await player.setViewportSize({ width: 900, height: 420 });
    await expect(player.locator(".landscape-guard")).toBeHidden();
    await player.locator(".foot-button--left").click();
    await expect.poll(() => sent).toEqual(["left"]);
  } finally {
    await hostContext.close();
    await playerContext.close();
  }
});

test("a denied motion permission can be retried from the waiting screen, even in portrait", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const playerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const host = await hostContext.newPage();
  const player = await playerContext.newPage();
  try {
    await host.goto("/host.html");
    const room = (await host.locator(".room-code").textContent())!.trim();
    await host.getByRole("button", { name: "感應式", exact: true }).click();
    await mockIosMotionPermission(player, ["denied", "granted"]);
    await player.goto(`/join/${room}`);
    await player.getByPlaceholder("你的名字").fill("重試授權");
    await player.getByRole("button", { name: "加入遊戲" }).tap();
    await player.getByRole("button", { name: "我知道了" }).tap();

    const help = player.locator(".motion-help");
    await expect(help).toContainText("權限未開啟");
    await help.getByRole("button", { name: "啟用動作感應" }).tap();
    await expect(help).toBeHidden();
    await expect(player.locator("#app")).toHaveClass(/motion-mode/);
    await expect(player.locator(".landscape-guard")).toBeHidden();
  } finally {
    await hostContext.close();
    await playerContext.close();
  }
});

test("a player who reloads mid-game can enable motion again and keep stepping", async ({
  browser,
}) => {
  const hostContext = await browser.newContext();
  const playerContext = await browser.newContext({
    viewport: { width: 390, height: 844 },
  });
  const host = await hostContext.newPage();
  const player = await playerContext.newPage();
  const sent: string[] = [];
  try {
    await host.goto("/host.html");
    const room = (await host.locator(".room-code").textContent())!.trim();
    await host.getByRole("button", { name: "感應式", exact: true }).click();
    await mockIosMotionPermission(player);
    player.on("websocket", (socket) => {
      socket.on("framesent", ({ payload }) => {
        if (String(payload).includes('["player:step",'))
          sent.push(String(payload));
      });
    });
    await player.goto(`/join/${room}`);
    await player.getByPlaceholder("你的名字").fill("重新整理");
    await player.getByRole("button", { name: "加入遊戲" }).click();
    await player.getByRole("button", { name: "我知道了" }).click();
    await expect(player.locator("#app")).toHaveClass(/motion-mode/);
    await host.getByRole("button", { name: "開始遊戲" }).click();
    await expect(player.locator(".motion-prompt")).toBeVisible();

    await player.reload();
    const help = player.locator(".motion-help");
    await expect(help).toContainText("尚未啟用");
    await help.getByRole("button", { name: "啟用動作感應" }).click();
    await expect(help).toBeHidden();
    for (let i = 0; i < 7; i++) await emitVerticalMotion(player, 0);
    await emitVerticalMotion(player, 4);
    await expect.poll(() => sent.length).toBe(1);
  } finally {
    await hostContext.close();
    await playerContext.close();
  }
});
