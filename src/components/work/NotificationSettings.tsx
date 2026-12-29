"use client";

import { Input } from "@/components/ui/input";
import { useState } from "react";
import { requestPhoneNotifications } from "@/components/pwa-registration";
import { Button } from "@/components/ui/button";
import { API, Field, Loading, PageHeader, Status, inputClass, send, useAction, useLive } from "./ui";

type Data = {
  preferences: { inApp: boolean; email: boolean; reminders: boolean; digest: boolean; digestTime: string };
  staleDays: number;
  emailConfigured: boolean;
};

export function NotificationSettings() {
  const data = useLive<Data>(`${API}/preferences`, 60_000);
  const action = useAction(data.refresh);
  const [phonePermission, setPhonePermission] = useState<string>(() =>
    typeof window !== "undefined" && "Notification" in window ? Notification.permission : "default",
  );
  if (!data.data) return <Loading error={data.error} />;
  const { preferences, staleDays, emailConfigured } = data.data;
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
        </p>
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={async () => setPhonePermission(await requestPhoneNotifications())}
        >
          Enable phone notifications
        </Button>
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
