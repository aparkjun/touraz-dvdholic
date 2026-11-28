import { Capacitor, registerPlugin } from "@capacitor/core";

/** 스토어 일회성 제품 ID — Play/원스토어 콘솔 값과 반드시 같아야 함 */
export const UNLOCK_PRODUCT_ID = "dvdholic_unlock";

export const UNLOCK_PRICE_LABEL = "₩1,000";

const AppUnlock = registerPlugin("AppUnlock", {
  web: {
    async isUnlocked() {
      return { unlocked: false };
    },
    async restore() {
      return { unlocked: false };
    },
    async getProduct() {
      return { productId: UNLOCK_PRODUCT_ID, price: UNLOCK_PRICE_LABEL };
    },
    async purchase() {
      return { unlocked: false };
    },
  },
});

export function isAndroidNative() {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
  } catch {
    return false;
  }
}

/** 브리지가 조금 늦게 붙는 WebView에서도 잠금 여부를 다시 확인한다. */
export function waitForAndroidNative(timeoutMs = 2000) {
  if (isAndroidNative()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      if (isAndroidNative()) {
        resolve(true);
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        resolve(false);
        return;
      }
      setTimeout(tick, 200);
    };
    setTimeout(tick, 200);
  });
}

export async function queryUnlocked() {
  if (!isAndroidNative()) return true;
  try {
    const res = await AppUnlock.isUnlocked();
    return res?.unlocked === true;
  } catch {
    return false;
  }
}

function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export async function restoreUnlock() {
  const res = await withTimeout(
    AppUnlock.restore(),
    20000,
    "스토어 응답이 없어요. 잠시 후 다시 시도해 주세요."
  );
  return !!res?.unlocked;
}

export async function purchaseUnlock() {
  const res = await withTimeout(
    AppUnlock.purchase(),
    90000,
    "결제 화면이 열리지 않았어요. 잠시 후 다시 시도해 주세요."
  );
  return res || { unlocked: false };
}

export async function fetchUnlockProduct() {
  try {
    return await AppUnlock.getProduct();
  } catch {
    return { productId: UNLOCK_PRODUCT_ID, price: UNLOCK_PRICE_LABEL };
  }
}
