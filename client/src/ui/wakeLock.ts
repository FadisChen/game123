/**
 * 讓投影電腦與玩家手機在活動中不要自己熄屏。不支援或被系統拒絕時就算了。
 * 切到背景會自動釋放，回到前景要重新要；部分瀏覽器需要使用者手勢，所以點擊時也再試一次。
 */
export function keepScreenAwake(): void {
  if (!("wakeLock" in navigator)) return;
  let sentinel: WakeLockSentinel | null = null;
  let pending = false;
  const request = async (): Promise<void> => {
    if (pending || document.visibilityState !== "visible") return;
    if (sentinel && !sentinel.released) return;
    pending = true;
    try {
      sentinel = await navigator.wakeLock.request("screen");
    } catch {
      sentinel = null;
    }
    pending = false;
  };
  document.addEventListener("visibilitychange", () => void request());
  document.addEventListener("pointerdown", () => void request());
  void request();
}
