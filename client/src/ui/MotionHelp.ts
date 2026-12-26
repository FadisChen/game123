import type { MotionFailure } from "../input/MotionInput";

/** idle：還沒請求過（例如遊戲進行中重新整理，跳過了教學畫面）。 */
export type MotionHelpReason = "idle" | MotionFailure;

const MESSAGES: Record<MotionHelpReason, string> = {
  idle: "動作感應尚未啟用，點一下按鈕並允許權限",
  insecure: "目前不是 HTTPS 安全連線，無法使用動作感應，請改用 https:// 網址",
  unsupported: "這個瀏覽器不支援動作感應，可改用左右腳按鈕",
  denied:
    "動作感應權限未開啟。若點按鈕沒有跳出詢問，請關閉此分頁後重新掃描 QR Code，並選擇「允許」",
  blocked: "瀏覽器沒有完成授權，請再點一次按鈕",
  "no-signal": "收不到感應器訊號，請再試一次，或改用左右腳按鈕",
};

/** LINE、Facebook、Instagram 等 App 內建瀏覽器可能不提供感應權限。 */
function isInAppBrowser(): boolean {
  return /\bLine\/|FBAN|FBAV|Instagram/i.test(navigator.userAgent);
}

/**
 * 感應未啟用時的說明與重試按鈕。
 * 掛在 body 而不是 #app：直向持機時橫向引導遮罩會蓋住並 inert 整個 #app，按鈕仍要點得到。
 */
export class MotionHelp {
  private readonly root = document.createElement("div");
  private readonly message = document.createElement("p");
  private readonly button = document.createElement("button");

  constructor(onEnable: () => void) {
    this.root.className = "motion-help";
    this.root.hidden = true;
    this.message.setAttribute("role", "status");
    this.button.type = "button";
    this.button.className = "primary-button";
    this.button.textContent = "啟用動作感應";
    // 必須用 click：iOS 不把觸控的 pointerdown 當成可以請求感應權限的使用者手勢。
    this.button.addEventListener("click", onEnable);
    this.root.append(this.message, this.button);
    document.body.appendChild(this.root);
  }

  /** null 代表不需要顯示。 */
  show(reason: MotionHelpReason | null): void {
    this.root.hidden = reason === null;
    if (reason === null) return;
    const suggestBrowser =
      reason !== "idle" && reason !== "insecure" && isInAppBrowser();
    this.message.textContent = suggestBrowser
      ? "App 內建瀏覽器可能無法使用動作感應，請改用 Safari 或 Chrome 開啟此頁"
      : MESSAGES[reason];
    // 這兩種情況在同一頁重試不會有不同結果。
    this.button.hidden = reason === "insecure" || reason === "unsupported";
  }
}
