"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Link from "next/link";
import { useEffect, useState } from "react";
import { apiGet, describeApiError } from "./api";
import { CallNoteCard } from "./CallNoteCard";
import { DEFAULT_CALL_TIMEZONE, resolveTimeZone } from "./format";
import { usePolling } from "./usePolling";
import type { CallMembers, CallNoteList, ClientSearchResponse } from "./types";

export function CallsListClient({
  initialClientId = "",
  initialUnseen = false,
  initialPage = 1,
}: {
  initialClientId?: string;
  initialUnseen?: boolean;
  initialPage?: number;
}) {
  const [clientId, setClientId] = useState(initialClientId);
  const [unseen, setUnseen] = useState(initialUnseen);
  const [page, setPage] = useState(initialPage);
  const [clientSearch, setClientSearch] = useState("");
  const [clientResults, setClientResults] = useState<
    Array<{ id: string; brandName: string; clientCode: string; doNotContact: boolean }>
  >([]);
  const [clientSearchError, setClientSearchError] = useState<string | null>(null);
  const [searchingClients, setSearchingClients] = useState(false);

  const membersPoll = usePolling<CallMembers>("/api/calls/members", { intervalMs: 30000 });
  const timeZone = resolveTimeZone(membersPoll.data?.viewer.timezone ?? DEFAULT_CALL_TIMEZONE);

  const params = new URLSearchParams();
  params.set("page", String(page));
  params.set("pageSize", "20");
  if (clientId) params.set("clientId", clientId);
  if (unseen) params.set("unseen", "true");
  const listUrl = `/api/calls?${params.toString()}`;
  const list = usePolling<CallNoteList>(listUrl, { intervalMs: 4000, realtime: true });

  useEffect(() => {
    const next = new URLSearchParams();
    if (clientId) next.set("clientId", clientId);
    if (unseen) next.set("unseen", "true");
    if (page > 1) next.set("page", String(page));
    const query = next.toString();
    const target = query ? `/calls?${query}` : "/calls";
    window.history.replaceState(null, "", target);
  }, [clientId, unseen, page]);

  useEffect(() => {
    const term = clientSearch.trim();
    if (!term) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchingClients(true);
      try {
        const query = new URLSearchParams();
        query.set("search", term);
        query.set("pageSize", "8");
        query.set("page", "1");
        const result = await apiGet<ClientSearchResponse>(`/api/clients?${query.toString()}`);
        if (cancelled) return;
        setClientResults(
          result.items.map((item) => ({
            id: item.id,
            brandName: item.brandName,
            clientCode: item.clientCode,
            doNotContact: item.doNotContact,
          })),
        );
        setClientSearchError(null);
      } catch (error) {
        if (cancelled) return;
        setClientResults([]);
        setClientSearchError(describeApiError(error));
      } finally {
        if (!cancelled) setSearchingClients(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [clientSearch]);

  const selectClient = (nextId: string) => {
    setClientId(nextId);
    setPage(1);
    setClientSearch("");
    setClientResults([]);
    setClientSearchError(null);
  };

  const applyUnseen = (next: boolean) => {
    setUnseen(next);
    setPage(1);
  };

  const showResults = clientSearch.trim().length > 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Call notes</h1>
          <p className="text-sm text-muted-foreground">
            Shared notes from every administrator. Unread markers are personal to you.
          </p>
        </div>
        <Link
          href={clientId ? `/calls/new?clientId=${encodeURIComponent(clientId)}` : "/calls/new"}
          className="inline-flex min-h-10 items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          Log a call
        </Link>
      </div>

      <section aria-label="Filters" className="space-y-3 rounded-lg border p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              className="h-4 w-4"
              checked={unseen}
              onChange={(event) => applyUnseen(event.target.checked)}
            />
            Unread only
          </label>
          {list.data ? (
            <span className="text-sm text-muted-foreground" aria-live="polite">
              {list.data.unreadCount} unread note{list.data.unreadCount === 1 ? "" : "s"}
              {clientId ? " for this client" : " across all clients"}
            </span>
          ) : null}
          {clientId ? (
            <Button variant="outline" size="none"
              type="button"
              onClick={() => selectClient("")}
              className="min-h-9 rounded-md border px-3 py-1.5 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              Clear client filter
            </Button>
          ) : null}
        </div>

        <div className="space-y-2">
          <label htmlFor="call-client-filter" className="block text-sm font-medium">
            Filter by client
          </label>
          <Input
            id="call-client-filter"
            type="search"
            value={clientSearch}
            onChange={(event) => setClientSearch(event.target.value)}
            placeholder="Search brand name or client code"
            className="min-h-10 w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
          />
          {clientId ? (
            <p className="text-sm text-muted-foreground">
              Filtering to selected client.{" "}
              <span className="font-mono text-xs">{clientId}</span>
            </p>
          ) : null}
          {showResults && searchingClients ? (
            <p className="text-sm text-muted-foreground" role="status">
              Searching clients…
            </p>
          ) : null}
          {showResults && clientSearchError ? (
            <p className="text-sm text-red-600 dark:text-red-400" role="alert">
              {clientSearchError}
            </p>
          ) : null}
          {showResults && clientResults.length > 0 ? (
            <ul className="divide-y rounded-md border" aria-label="Client search results">
              {clientResults.map((client) => (
                <li key={client.id}>
                  <Button variant="unstyled" size="none"
                    type="button"
                    onClick={() => selectClient(client.id)}
                    className="flex min-h-10 w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
                  >
                    <span className="font-medium">{client.brandName}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      {client.clientCode}
                      {client.doNotContact ? " · Do not contact" : ""}
                    </span>
                  </Button>
                </li>
              ))}
            </ul>
          ) : showResults && !searchingClients && !clientSearchError ? (
            <p className="text-sm text-muted-foreground">No active clients matched that search.</p>
          ) : null}
        </div>
      </section>

      {list.stopped ? (
        <div role="alert" className="rounded-lg border border-red-500/40 bg-red-500/5 p-4 text-sm">
          <p>{list.error ?? "Your session is no longer active."}</p>
          {list.authStopped ? (
            <Link href="/sign-in" className="mt-2 inline-block font-medium underline underline-offset-4">
              Go to sign in
            </Link>
          ) : null}
        </div>
      ) : null}

      {list.error && !list.stopped && list.data ? (
        <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
          <p>{list.error}</p>
          <Button variant="outline" size="none"
            type="button"
            onClick={list.refresh}
            className="mt-2 min-h-9 rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
          >
            Retry refresh
          </Button>
        </div>
      ) : null}

      {list.loading ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading call notes">
          {[0, 1, 2].map((index) => (
            <div key={index} className="h-32 animate-pulse rounded-lg border bg-muted/50" />
          ))}
          <p className="text-sm text-muted-foreground" role="status">
            Loading call notes…
          </p>
        </div>
      ) : list.stopped ? null : list.error && !list.data ? (
        <div role="alert" className="rounded-lg border border-red-500/40 p-4 text-sm">
          <p>{list.error}</p>
          <Button variant="outline" size="none"
            type="button"
            onClick={list.refresh}
            className="mt-3 inline-flex min-h-10 items-center rounded-md border px-3 py-1.5 font-medium hover:bg-muted"
          >
            Retry
          </Button>
        </div>
      ) : list.data && list.data.items.length === 0 ? (
        <div className="rounded-lg border border-dashed p-6 text-center text-sm">
          <p className="font-medium">
            {unseen
              ? "You are all caught up — no unread call notes."
              : clientId
                ? "No call notes for this client yet."
                : "No call notes have been logged yet."}
          </p>
          <p className="mt-1 text-muted-foreground">
            Logging a call updates the client&apos;s next action and last contacted time.
          </p>
          <Link
            href={clientId ? `/calls/new?clientId=${encodeURIComponent(clientId)}` : "/calls/new"}
            className="mt-4 inline-flex min-h-10 items-center rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground hover:opacity-90"
          >
            Log a call
          </Link>
        </div>
      ) : list.data ? (
        <>
          <ul className="space-y-3" aria-label="Call notes list">
            {list.data.items.map((note) => (
              <li key={note.id}>
                <CallNoteCard note={note} timeZone={timeZone} />
              </li>
            ))}
          </ul>
          <nav
            className="flex flex-wrap items-center justify-between gap-3 border-t pt-4 text-sm"
            aria-label="Call notes pagination"
          >
            <Button variant="outline" size="none"
              type="button"
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={list.data.page <= 1}
              className="min-h-10 rounded-md border px-3 py-2 font-medium enabled:hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              Previous page
            </Button>
            <span className="text-muted-foreground" aria-live="polite">
              Page {list.data.page} of {Math.max(1, list.data.totalPages)} · {list.data.total} total
            </span>
            <Button variant="outline" size="none"
              type="button"
              onClick={() => setPage((current) => current + 1)}
              disabled={list.data.page >= Math.max(1, list.data.totalPages)}
              className="min-h-10 rounded-md border px-3 py-2 font-medium enabled:hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              Next page
            </Button>
          </nav>
        </>
      ) : null}

      <p className="text-xs text-muted-foreground">
        Times shown in {timeZone}. List refreshes automatically while this tab is visible.
      </p>
    </div>
  );
}
