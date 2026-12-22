import { test, expect } from "@playwright/test";

test("host shows the large QR lobby before anyone joins", async ({ page }) => {
  await page.goto("/host");
  const lobby = page.locator(".stage-lobby");
  await expect(lobby).toBeVisible();
  await expect(lobby.locator(".stage-lobby-qr")).toHaveAttribute(
    "src",
    /^data:image/,
  );
  await expect(lobby.locator(".stage-lobby-count strong")).toHaveText("0");

  await page.reload();
  await expect(lobby).toBeVisible();
});
