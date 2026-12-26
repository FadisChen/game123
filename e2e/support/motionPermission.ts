import type { Page } from "@playwright/test";

/**
 * 模擬 iOS 的 DeviceMotionEvent.requestPermission()：
 * 只有在 click／touchend 事件處理中「同步」呼叫才有效，pointerdown 或 await 之後呼叫一律拒絕。
 * results 依序是每次有效請求的回應，用完後重複最後一個。
 */
export async function mockIosMotionPermission(
  page: Page,
  results: PermissionState[] = ["granted"],
): Promise<void> {
  await page.addInitScript((responses) => {
    let calls = 0;
    class MockDeviceMotionEvent {}
    Object.assign(MockDeviceMotionEvent, {
      requestPermission: async () => {
        if (!["click", "touchend"].includes(window.event?.type ?? ""))
          throw new DOMException(
            "Requesting device motion access requires a user gesture to prompt",
            "NotAllowedError",
          );
        return responses[Math.min(calls++, responses.length - 1)];
      },
    });
    Object.defineProperty(window, "DeviceMotionEvent", {
      configurable: true,
      value: MockDeviceMotionEvent,
    });
  }, results);
}
