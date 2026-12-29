"use client";

import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useState } from "react";
import { API, Empty, Loading, Status, buttonClass, inputClass, send, useAction, useLive } from "./ui";

type Item = { entityType: string; id: string; label: string; version: number; deletedAt: string; restorable: boolean };

export function WorkTrash() {
  const data = useLive<{ items: Item[] }>(`${API}/trash`, 20_000);
  const action = useAction(data.refresh);
  const [password, setPassword] = useState("");
  if (!data.data) return <Loading error={data.error} />;
  const target = (item: Item) => ({ entityType: item.entityType, id: item.id, expectedVersion: item.version });
  return (
    <section aria-labelledby="work-trash" className="space-y-3">
      <h2 id="work-trash" className="text-lg font-semibold">Tasks, events, proposals, projects and general notes</h2>
      {data.data.items.length === 0 ? (
        <Empty>Nothing here.</Empty>
      ) : (
        <label className="block max-w-sm text-sm">
          Your password (needed only for permanent deletion)
          <Input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
        </label>
      )}
      <ul className="space-y-2">
        {data.data.items.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3 text-sm">
            <span className="flex-1">
              <span className="font-medium">{item.label}</span>{" "}
              <span className="text-xs text-muted-foreground">
                {item.entityType} · deleted {new Date(item.deletedAt).toLocaleDateString()}
              </span>
            </span>
            <Button variant="outline" size="sm" type="button" disabled={!item.restorable || action.busy}
              onClick={() => void action.run(() => send("trash/restore", "POST", target(item)), "Restored.")}>
              {item.restorable ? "Restore" : "Restore window ended"}
            </Button>
            <Button variant="unstyled" size="none" type="button" className={`${buttonClass} text-destructive`} disabled={!password || action.busy}
              onClick={() => {
                if (!window.confirm(`Permanently delete "${item.label}" and its files? This cannot be undone.`)) return;
                void action.run(() => send("trash/purge", "POST", { ...target(item), password }), "Deleted permanently.");
              }}>
              Delete permanently
            </Button>
          </li>
        ))}
      </ul>
      <Status error={action.error} message={action.message} />
    </section>
  );
}
