"use client";

import { useEffect } from "react";

function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const base64 = (value + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

async function postSubscription(subscription: PushSubscription): Promise<void> {
  const json = subscription.toJSON();
  const response = await fetch("/api/work/push/subscribe", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      endpoint: subscription.endpoint,
      keys: { p256dh: json.keys?.p256dh ?? "", auth: json.keys?.auth ?? "" },
      expirationTime: subscription.expirationTime ? new Date(subscription.expirationTime).getTime() : null,
      userAgent: navigator.userAgent.slice(0, 300),
    }),
  });
  if (!response.ok) throw new Error("Could not register this device for push notifications.");
}

export async function subscribeToPush(publicKey: string): Promise<void> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    throw new Error("This browser does not support push notifications.");
  }
  const registration = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    try {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });
    } catch (error) {
      throw new Error(error instanceof Error && error.name === "NotAllowedError" ? "Notification permission was blocked." : "Could not subscribe this device for push notifications.");
    }
  }
  await postSubscription(subscription);
}

export async function unsubscribeFromPush(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  await fetch("/api/work/push/unsubscribe", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => undefined);
  await subscription.unsubscribe().catch(() => undefined);
}

export function PwaRegistration() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    let active = true;
    void (async () => {
      await navigator.serviceWorker.register("/sw.js").catch(() => undefined);
      try {
        const response = await fetch("/api/work/push/config", { credentials: "same-origin" });
        if (!response.ok || !active) return;
        const config = (await response.json()) as { enabled?: boolean; publicKey?: string | null };
        if (!config.enabled || !config.publicKey || typeof Notification === "undefined" || Notification.permission !== "granted") return;
        await subscribeToPush(config.publicKey);
      } catch {
        // Push subscription is optional and must never break page render.
      }
    })();
    return () => { active = false; };
  }, []);
  return null;
}

export async function requestPhoneNotifications(): Promise<NotificationPermission | "unsupported"> {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  const permission = await Notification.requestPermission();
  if (permission === "granted" && "serviceWorker" in navigator) {
    await navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }
  return permission;
}

export async function showPhoneNotification(title: string, body: string, url = "/notifications") {
  if (typeof window === "undefined" || !("Notification" in window) || Notification.permission !== "granted") return;
  try {
    const registration = await navigator.serviceWorker?.ready;
    if (registration) await registration.showNotification(title, { body, icon: "/icon-192.png", badge: "/icon-192.png", data: { url } });
    else new Notification(title, { body, icon: "/icon-192.png" });
  } catch {
    try { new Notification(title, { body, icon: "/icon-192.png" }); } catch { /* ignore */ }
  }
}
