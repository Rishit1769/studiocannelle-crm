"use client";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { API, Empty, Loading, PageHeader, useLive } from "./ui";

type Completion = { id: string; action: string; dueAt: string; completedAt: string; client: { id: string; brandName: string }; actor: { name: string } | null };
export function FollowUpsClient({ ownerId }: { ownerId?: string }) {
  const [page, setPage] = useState(1);
  const query = new URLSearchParams({ page: String(page), ...(ownerId ? { ownerId } : {}) });
  const feed = useLive<{ items: Completion[]; total: number; timeZone: string }>(`${API}/followups/completed?${query}`);
  const format = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: feed.data?.timeZone ?? "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
  return <div className="space-y-5">
    <PageHeader title="Follow-ups" hint="Review due actions and recorded completions." />
    <nav aria-label="Follow-up views" className="flex flex-wrap gap-2">{[["pending", "Pending"], ["today", "Today"], ["overdue", "Overdue"], ["upcoming", "Upcoming"]].map(([value, label]) => <Link key={value} className="rounded-md border border-border px-4 py-2 text-sm hover:bg-muted" href={`/clients?${new URLSearchParams({ view: value, ...(ownerId ? { ownerId } : {}) })}`}>{label}</Link>)}<Link href="/calendar" className="rounded-md border border-border px-4 py-2 text-sm hover:bg-muted">Calendar</Link></nav>
    <h2 className="text-lg font-semibold">Completed follow-ups</h2>
    {!feed.data ? <Loading error={feed.error} /> : feed.data.items.length === 0 ? <Empty>No completed follow-ups yet.</Empty> : <ul className="space-y-2">{feed.data.items.map((item) => <li key={item.id} className="rounded-lg border border-border bg-card p-4 space-y-1"><Link href={`/clients/${item.client.id}`} className="font-medium text-accent underline">{item.client.brandName}</Link><p className="break-words whitespace-pre-wrap text-sm">{item.action}</p><p className="text-xs text-muted-foreground">Due {format(item.dueAt)} · Completed {format(item.completedAt)} by {item.actor?.name ?? "Former member"}</p></li>)}</ul>}
    <div className="flex items-center gap-3"><Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button><span className="text-sm">Page {page}</span><Button variant="outline" disabled={!feed.data || page * 50 >= feed.data.total} onClick={() => setPage(page + 1)}>Next</Button></div>
  </div>;
}
