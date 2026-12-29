"use client";

import { useEffect } from "react";

export function PwaRegistration() {
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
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
