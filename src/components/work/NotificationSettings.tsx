"use client";

import { Input } from "@/components/ui/input";
import { useState } from "react";
import { requestPhoneNotifications, subscribeToPush, unsubscribeFromPush } from "@/components/pwa-registration";
import { Button } from "@/components/ui/button";
import { API, Field, Loading, PageHeader, Status, inputClass, send, useAction, useLive } from "./ui";

type Data = {
  preferences: { inApp: boolean; email: boolean; reminders: boolean; digest: boolean; digestTime: string };
  staleDays: number;
  emailConfigured: boolean;
  pushConfigured: boolean;
  pushPublicKey: string | null;
  pushSubscriptions: number;
};

export function NotificationSettings() {
  const data = useLive<Data>(`${API}/preferences`, 60_000);
  const action = useAction(data.refresh);
  const [phonePermission, setPhonePermission] = useState<string>(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "default",
  );
  const [phoneBusy, setPhoneBusy] = useState(false);
  const [phoneNote, setPhoneNote] = useState<string | null>(null);
  if (!data.data) return <Loading error={data.error} />;
  const { preferences, staleDays, emailConfigured, pushConfigured, pushPublicKey, pushSubscriptions } = data.data;
  const enablePhonePush = async () => {
    setPhoneBusy(true);
    setPhoneNote(null);
    try {
      const permission = await requestPhoneNotifications();
      setPhonePermission(permission);
      if (permission === "unsupported") { setPhoneNote("This browser does not support notifications."); return; }
      if (permission !== "granted") { setPhoneNote("Notification permission was not granted."); return; }
      if (!pushConfigured || !pushPublicKey) { setPhoneNote("Server push keys are not configured yet."); return; }
      await subscribeToPush(pushPublicKey);
      setPhoneNote("This device is subscribed to push notifications.");
      data.refresh();
    } catch (caught) {
      setPhoneNote(caught instanceof Error ? caught.message : "Could not enable push notifications.");
    } finally {
      setPhoneBusy(false);
    }
  };
  const disablePhonePush = async () => {
    setPhoneBusy(true);
    setPhoneNote(null);
    try {
      await unsubscribeFromPush();
      setPhoneNote("This device is no longer subscribed.");
      data.refresh();
    } catch (caught) {
      setPhoneNote(caught instanceof Error ? caught.message : "Could not disable push notifications.");
    } finally {
      setPhoneBusy(false);
    }
  };
  return (
    <div className="max-w-xl space-y-6">
      <PageHeader title="Notification preferences" hint="These apply to your account only." />
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          void action.run(() =>
            send("preferences", "PUT", {
              inApp: form.has("inApp"),
              email: form.has("email"),
              reminders: form.has("reminders"),
              digest: form.has("digest"),
              digestTime: String(form.get("digestTime")),
            }),
          );
        }}
      >
        {(
          [
            ["inApp", "Show notifications in the app"],
            ["email", emailConfigured ? "Also send by email" : "Also send by email (email delivery is not configured yet)"],
            ["reminders", "Remind me 1 day and 1 hour before"],
            ["digest", "Morning digest"],
          ] as const
        ).map(([name, label]) => (
          <label key={name} className="flex items-center gap-2 text-sm">
            <input type="checkbox" name={name} defaultChecked={preferences[name]} />
            {label}
          </label>
        ))}
        <Field label="Digest time (your time zone)">
          <Input type="time" name="digestTime" required defaultValue={preferences.digestTime} className={`${inputClass} !w-auto`} />
        </Field>
        <Button size="sm" disabled={action.busy}>Save preferences</Button>
      </form>
      <section className="space-y-2 rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold">Phone notifications</h2>
        <p className="text-sm text-muted-foreground">
          Install this CRM from your browser menu (&quot;Add to Home Screen&quot;) for app-like notifications. Permission status: {phonePermission}.
          {" "}Server push: {pushConfigured ? `configured (${pushSubscriptions} device${pushSubscriptions === 1 ? "" : "s"} subscribed for this account)` : "not configured"}.
        </p>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" type="button" disabled={phoneBusy} onClick={() => void enablePhonePush()}>
            {phoneBusy ? "Working…" : "Enable phone notifications"}
          </Button>
          {pushSubscriptions > 0 ? (
            <Button variant="ghost" size="sm" type="button" disabled={phoneBusy} onClick={() => void disablePhonePush()}>
              Disable on this device
            </Button>
          ) : null}
        </div>
        {phoneNote ? <p role="status" className="text-sm text-muted-foreground">{phoneNote}</p> : null}
      </section>
      <form
        className="space-y-2"
        onSubmit={(event) => {
          event.preventDefault();
          const value = Number(new FormData(event.currentTarget).get("staleDays"));
          void action.run(() => send("stale-days", "PUT", { staleDays: value }));
        }}
      >
        <Field label="Flag leads as stale after this many days without activity (whole workspace)">
          <Input type="number" name="staleDays" min={1} max={365} required defaultValue={staleDays} className={`${inputClass} !w-32`} />
        </Field>
        <Button size="sm" disabled={action.busy}>Save</Button>
      </form>
      <Status error={action.error} message={action.message} />
    </div>
  );
}
