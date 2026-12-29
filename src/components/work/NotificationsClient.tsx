"use client";

import { Button } from "@/components/ui/button";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { showPhoneNotification } from "@/components/pwa-registration";
import { API, Empty, Loading, PageHeader, Status, buttonClass, formatWhen, send, useAction, useLive } from "./ui";

type Inbox = {
  items: { id: string; title: string; href: string; readAt: string | null; createdAt: string }[];
  unread: number;
  timeZone: string;
};

export function NotificationBell() {
  const inbox = useLive<Inbox>(`${API}/notifications`, 30_000);
  const unread = inbox.data?.unread ?? 0;
  const previous = useRef<number | null>(null);
  useEffect(() => {
    if (!inbox.data) return;
    if (previous.current !== null && unread > previous.current) {
      const latest = inbox.data.items[0];
      if (latest) void showPhoneNotification(latest.title, "New activity in Studio CRM", latest.href);
    }
    previous.current = unread;
  }, [inbox.data, unread]);
  return (
    <Link href="/notifications" className={buttonClass}>
      Inbox
      {unread ? (
        <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
          {unread > 99 ? "99+" : unread}
          <span className="sr-only"> unread</span>
        </span>
      ) : null}
    </Link>
  );
}

export function NotificationsClient() {
  const router = useRouter();
  const inbox = useLive<Inbox>(`${API}/notifications`);
  const action = useAction(inbox.refresh);
  const mark = (id: string | null, read: boolean) => action.run(() => send("notifications/read", "POST", { id, read }));
  if (!inbox.data) return <Loading error={inbox.error} />;
  return (
    <div className="space-y-4">
      <PageHeader title="Notifications" hint={`${inbox.data.unread} unread`}>
        <Link href="/settings/notifications" className={buttonClass}>Preferences</Link>
        <Button variant="outline" size="sm" type="button" onClick={() => void mark(null, true)}>Mark all read</Button>
      </PageHeader>
      <Status error={action.error} />
      {inbox.data.items.length === 0 ? <Empty>Nothing yet. Mentions, assignments and reminders appear here.</Empty> : null}
      <ul className="space-y-2">
        {inbox.data.items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3">
            <Button variant="unstyled" size="none"
              type="button"
              className={`flex-1 text-left text-sm hover:underline ${item.readAt ? "text-muted-foreground" : "font-semibold"}`}
              onClick={async () => {
                await mark(item.id, true);
                router.push(item.href);
              }}
            >
              {item.readAt ? "" : "Unread: "}{item.title}
            </Button>
            <span className="text-xs text-muted-foreground">{formatWhen(item.createdAt, inbox.data!.timeZone)}</span>
            <Button variant="outline" size="sm" type="button" onClick={() => void mark(item.id, !item.readAt)}>
              {item.readAt ? "Mark unread" : "Mark read"}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
