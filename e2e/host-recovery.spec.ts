import { test, expect, type Page } from "@playwright/test";

/** 擋掉 Socket.IO，模擬伺服器沒有回應；回傳解除函式。 */
async function blockSocket(page: Page): Promise<() => Promise<void>> {
  await page.route("**/socket.io/**", (route) => route.abort());
  return () => page.unroute("**/socket.io/**");
}

test("host keeps retrying until the server answers, then resumes the same room", async ({
  page,
}) => {
  let unblock = await blockSocket(page);
  await page.goto("/host");
  await expect(page.getByText("重試中")).toBeVisible();
  await unblock();
  const code = page.locator(".room-code");
  await expect(code).toHaveText(/\w{4}/, { timeout: 30_000 });
  const room = (await code.textContent())!;

  unblock = await blockSocket(page);
  await page.reload();
  await expect(page.getByText("重試中")).toBeVisible();
  await unblock();
  await expect(code).toHaveText(room, { timeout: 30_000 });
});

test("a dead stored session produces a new room with a notice", async ({
  page,
}) => {
  await page.goto("/host");
  await expect(page.locator(".room-code")).toBeVisible();
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      const value = JSON.parse(localStorage.getItem(key)!);
      localStorage.setItem(key, JSON.stringify({ ...value, roomCode: "ZZZZ" }));
    }
  });
  await page.reload();
  await expect(page.getByText("原房間已失效")).toBeVisible();
  await expect(page.locator(".stage-lobby")).toBeVisible();
});

test("new room button closes the old room and tells its players", async ({
  browser,
}) => {
  const hostContext = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });
  const playerContext = await browser.newContext({
    viewport: { width: 960, height: 540 },
  });
  await hostContext.addInitScript(() => {
    const w = window as unknown as { wakeLockRequests: number };
    w.wakeLockRequests = 0;
    Object.defineProperty(navigator, "wakeLock", {
      value: {
        request: async () => (w.wakeLockRequests++, { released: false }),
      },
    });
  });
  const host = await hostContext.newPage();
  const player = await playerContext.newPage();
  try {
    await host.goto("/host");
    const code = host.locator(".room-code");
    const room = (await code.textContent())!;
    expect(
      await host.evaluate(() => (window as any).wakeLockRequests),
    ).toBeGreaterThan(0);

    await player.goto(`/join/${room}`);
    await player.getByPlaceholder("你的名字").fill("舊房玩家");
    await player.getByRole("button", { name: "加入遊戲" }).click();
    await player.getByRole("button", { name: "我知道了" }).click();

    // 進行中重新整理主控台後，不展開任何區塊就要能換房。
    await host.getByRole("button", { name: "開始遊戲" }).click();
    await host.getByRole("button", { name: "暫停遊戲" }).click();
    await host.reload();
    await host.getByRole("button", { name: "建立新房間" }).click();
    await expect(code).toHaveText(room);
    await host.getByRole("button", { name: /再按一次/ }).click();

    await expect(code).not.toHaveText(room);
    await expect(host.locator(".stage-lobby-count strong")).toHaveText("0");
    await expect(player.getByText("房間已關閉")).toBeVisible();
    await expect(player.getByText("請重新掃描 QR Code")).toBeVisible();
  } finally {
    await hostContext.close();
    await playerContext.close();
  }
});
