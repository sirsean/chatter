import { api, type PushRegistration } from "./api";

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try {
    return await navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" });
  } catch {
    return null;
  }
}

export type PushStatus =
  | { status: "unsupported" | "denied" | "off" }
  | { status: "on"; subscriptions: PushRegistration[] };

/** A local subscription can outlive its registration on the signed-in account. */
export async function getPushStatus(): Promise<PushStatus> {
  if (!("Notification" in window) || !("PushManager" in window) || !navigator.serviceWorker) {
    return { status: "unsupported" };
  }
  if (Notification.permission === "denied") return { status: "denied" };

  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return { status: "off" };
  return checkRegistration(sub.endpoint);
}

async function checkRegistration(endpoint: string): Promise<PushStatus> {
  const { subscriptions } = await api.pushSubscriptions(endpoint);
  return subscriptions.some((s) => s.current) ? { status: "on", subscriptions } : { status: "off" };
}

export async function enablePush(): Promise<PushStatus> {
  if (!("Notification" in window) || !("PushManager" in window)) return { status: "unsupported" };
  const reg = await registerServiceWorker();
  if (!reg) return { status: "unsupported" };

  const permission = await Notification.requestPermission();
  if (permission === "denied") return { status: "denied" };
  if (permission !== "granted") return { status: "off" };

  const { publicKey } = await api.vapidKey();
  if (!publicKey) return { status: "unsupported" };

  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey) as BufferSource,
    });
  }
  await api.pushSubscribe(sub.toJSON());
  return checkRegistration(sub.endpoint);
}
