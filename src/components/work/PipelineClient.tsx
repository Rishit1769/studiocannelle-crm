"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { stageName } from "@/lib/workspace-general";
import {
  API, Field, Loading, Modal, PageHeader, Status, buttonClass, formatWhen, fromLocalInput,
  humanize, inputClass, send, toLocalInput, useAction, useLive, useOptions,
} from "./ui";

type Touch = { kind: string; ticked: boolean; tickedAt: string | null; tickedBy: { id: string; name: string } | null };
type Card = {
  id: string; clientCode?: string; brandName: string; priority: string; estimatedValue: string | null; currency: string;
  nextAction: string | null; nextActionAt: string | null; version: number; doNotContact: boolean;
  owner: { name: string }; stale: boolean; touches?: Touch[];
};
type ColumnData = { stage: string; total: number; offset: number; limit: number; cards: Card[]; timeZone: string };
type StagesData = { stages: string[]; staleDays: number; timeZone: string };

const TOUCHES: Array<[string, string]> = [
  ["MAIL", "Mail"],
  ["DM", "DM"],
  ["CALL", "Call"],
  ["PORTFOLIO_SENT", "Portfolio Sent"],
];
const SORTS: Array<[string, string]> = [
  ["priority", "Priority (follow-up)"],
  ["latest", "Latest"],
  ["oldest", "Oldest"],
  ["az", "A–Z"],
];
const STAGE_STYLES: Record<string, { column: string; badge: string }> = {
  NEW: { column: "border-t-4 border-t-slate-400", badge: "bg-slate-500/15 text-slate-900 dark:text-slate-200" },
  CONTACTED: { column: "border-t-4 border-t-sky-500", badge: "bg-sky-500/15 text-sky-900 dark:text-sky-200" },
  ACTIVE: { column: "border-t-4 border-t-teal-500", badge: "bg-teal-500/15 text-teal-900 dark:text-teal-200" },
  INTERESTED: { column: "border-t-4 border-t-orange-500", badge: "bg-orange-500/15 text-orange-900 dark:text-orange-200" },
  DISCOVERY_SCHEDULED: { column: "border-t-4 border-t-yellow-500", badge: "bg-yellow-500/15 text-yellow-900 dark:text-yellow-200" },
  PROPOSAL_SENT: { column: "border-t-4 border-t-violet-500", badge: "bg-violet-500/15 text-violet-900 dark:text-violet-200" },
  NEGOTIATION: { column: "border-t-4 border-t-amber-500", badge: "bg-amber-500/15 text-amber-900 dark:text-amber-200" },
  NURTURE: { column: "border-t-4 border-t-yellow-400", badge: "bg-yellow-500/10 text-yellow-900 dark:text-yellow-200" },
  WON: { column: "border-t-4 border-t-green-500", badge: "bg-green-500/15 text-green-900 dark:text-green-200" },
  LOST: { column: "border-t-4 border-t-red-500", badge: "bg-red-500/15 text-red-900 dark:text-red-200" },
};
const stageStyle = (stage: string) => STAGE_STYLES[stage] ?? STAGE_STYLES.NEW!;

export function PipelineClient() {
  const [ownerId, setOwner] = useState("");
  const [staleOnly, setStale] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const stagesFeed = useLive<StagesData>(`${API}/pipeline/stages`, 30_000);
  const options = useOptions();
  const [pending, setPending] = useState<{ card: Card; stage: string } | null>(null);
  const pendingAction = useAction(() => setRefreshKey((n) => n + 1));
  const stages = stagesFeed.data?.stages ?? [];
  const timeZone = stagesFeed.data?.timeZone ?? "Asia/Kolkata";

  async function move(card: Card, stage: string, extra: Record<string, unknown> = {}) {
    const ok = await pendingAction.run(
      () => send(`pipeline/${card.id}/move`, "POST", { expectedVersion: card.version, stage, ...extra }),
      `${card.brandName} moved to ${stageName(stage)}.`,
    );
    if (ok) setPending(null);
    return ok;
  }

  if (!stagesFeed.data) return <Loading error={stagesFeed.error} />;

  return (
    <div className="space-y-4">
      <PageHeader title="Pipeline" hint={`Leads with no contact, note or stage change for ${stagesFeed.data.staleDays} days are flagged.`}>
        <NativeSelect aria-label="Owner" className={`${inputClass} !w-auto`} value={ownerId} onChange={(e) => setOwner(e.target.value)}>
          <option value="">All owners</option>
          {options?.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </NativeSelect>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={staleOnly} onChange={(e) => setStale(e.target.checked)} />
          Stale only
        </label>
        <Link href="/clients/new" className={buttonClass}>New lead</Link>
      </PageHeader>
      <Status error={pendingAction.error} message={pendingAction.message} />
      <div className="flex flex-col gap-3 md:flex-row md:overflow-x-auto md:pb-2" aria-label="Pipeline board">
        {stages.map((stage) => (
          <PipelineColumn
            key={stage}
            stage={stage}
            stages={stages}
            ownerId={ownerId}
            staleOnly={staleOnly}
            refreshKey={refreshKey}
            onMove={(card, target, index) => {
              if (target === stage) {
                void pendingAction.run(
                  () => send(`pipeline/${card.id}/reorder`, "POST", { expectedVersion: card.version, index }),
                  "Order updated.",
                ).then((ok) => ok && setRefreshKey((n) => n + 1));
                return;
              }
              const needsInput =
                target === "LOST" || target === "NURTURE" || (target !== "WON" && (!card.nextAction || !card.nextActionAt));
              if (needsInput) setPending({ card, stage: target });
              else void move(card, target);
            }}
          />
        ))}
      </div>
      {stages.length === 0 ? <p className="text-sm text-muted-foreground">No pipeline stages are available for this account.</p> : null}

      {pending ? (
        <Modal title={`Move ${pending.card.brandName} to ${stageName(pending.stage)}`} onClose={() => setPending(null)}>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const value = (name: string) => String(form.get(name) ?? "").trim();
              const extra =
                pending.stage === "LOST"
                  ? { lostReason: value("lostReason"), ...(value("lostReasonDetail") ? { lostReasonDetail: value("lostReasonDetail") } : {}) }
                  : { nextAction: value("nextAction"), nextActionAt: fromLocalInput(value("nextActionAt"), timeZone) };
              void move(pending.card, pending.stage, extra);
            }}
          >
            {pending.stage === "LOST" ? (
              <>
                <Field label="Reason">
                  <NativeSelect name="lostReason" required className={inputClass} defaultValue="">
                    <option value="" disabled>Choose a reason</option>
                    {["BUDGET", "TIMING", "CHOSE_ANOTHER", "NO_RESPONSE", "NOT_A_FIT", "OTHER"].map((r) => (
                      <option key={r} value={r}>{humanize(r)}</option>
                    ))}
                  </NativeSelect>
                </Field>
                <Field label="Details (required for Other)"><Textarea name="lostReasonDetail" className={inputClass} /></Field>
              </>
            ) : (
              <>
                <Field label="Next action"><Input name="nextAction" required defaultValue={pending.card.nextAction ?? ""} className={inputClass} /></Field>
                <Field label={pending.stage === "NURTURE" ? "Check back on (future date)" : "Follow-up date"}>
                  <Input type="datetime-local" name="nextActionAt" required defaultValue={toLocalInput(pending.card.nextActionAt, timeZone)} className={inputClass} />
                </Field>
              </>
            )}
            <Button size="sm" disabled={pendingAction.busy}>Move</Button>
            <Status error={pendingAction.error} />
          </form>
        </Modal>
      ) : null}
    </div>
  );
}

function PipelineColumn({
  stage,
  stages,
  ownerId,
  staleOnly,
  refreshKey,
  onMove,
}: {
  stage: string;
  stages: string[];
  ownerId: string;
  staleOnly: boolean;
  refreshKey: number;
  onMove: (card: Card, stage: string, index: number) => void;
}) {
  const title = stageName(stage);
  const style = stageStyle(stage);
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  const [sort, setSort] = useState("priority");
  const [extraState, setExtraState] = useState<{ key: string; cards: Card[] }>({ key: "", cards: [] });
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const lastRefresh = useRef(refreshKey);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(search.trim()), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  const filterKey = `${debounced}|${sort}|${ownerId}|${staleOnly}`;
  const extra = extraState.key === filterKey ? extraState.cards : [];

  const query = new URLSearchParams({
    sort,
    limit: "50",
    ...(ownerId ? { ownerId } : {}),
    ...(staleOnly ? { stale: "1" } : {}),
    ...(debounced ? { q: debounced } : {}),
    ...(refreshKey ? { rev: String(refreshKey) } : {}),
  });
  const feed = useLive<ColumnData>(`${API}/pipeline/column/${encodeURIComponent(stage)}?${query}`, 15_000);
  const touchAction = useAction(() => feed.refresh());

  useEffect(() => {
    if (lastRefresh.current !== refreshKey) {
      lastRefresh.current = refreshKey;
      setExtraState({ key: filterKey, cards: [] });
      feed.refresh();
    }
  }, [refreshKey, feed, filterKey]);

  const first = feed.data?.cards ?? [];
  const seen = new Set(first.map((card) => card.id));
  const cards = [...first, ...extra.filter((card) => !seen.has(card.id))];
  const total = feed.data?.total ?? 0;
  const zone = feed.data?.timeZone ?? "Asia/Kolkata";

  async function loadMore() {
    if (loadingMore) return;
    setLoadingMore(true);
    setLoadError(null);
    try {
      const nextQuery = new URLSearchParams({
        sort,
        limit: "50",
        offset: String(cards.length),
        ...(ownerId ? { ownerId } : {}),
        ...(staleOnly ? { stale: "1" } : {}),
        ...(debounced ? { q: debounced } : {}),
      });
      const response = await fetch(`${API}/pipeline/column/${encodeURIComponent(stage)}?${nextQuery}`, { credentials: "same-origin" });
      if (!response.ok) throw new Error("Could not load more cards.");
      const payload = (await response.json()) as ColumnData;
      setExtraState((current) => {
        const base = current.key === filterKey ? current.cards : [];
        const known = new Set([...first, ...base].map((card) => card.id));
        return { key: filterKey, cards: [...base, ...payload.cards.filter((card) => !known.has(card.id))] };
      });
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not load more cards.");
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section
      aria-label={title}
      className={`flex w-full shrink-0 flex-col gap-2 rounded-lg border border-border bg-card p-2 md:w-80 ${style.column}`}
    >
      <div className="space-y-2 px-1">
        <div className="flex items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${style.badge}`}>{title}</span>
          </h2>
          <span className="text-xs text-muted-foreground">{total}</span>
        </div>
        <Input
          aria-label={`Search ${title} column`}
          placeholder="Search this column"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="h-8"
        />
        <NativeSelect aria-label={`Sort ${title} column`} size="sm" value={sort} onChange={(event) => setSort(event.target.value)}>
          {SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </NativeSelect>
        {stage === "NEW" ? (
          <Link href="/clients/new" className="inline-block text-xs font-medium text-accent hover:underline">Add lead to {title}</Link>
        ) : null}
      </div>

      {!feed.data ? (
        <Loading error={feed.error} />
      ) : cards.length === 0 ? (
        <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
          {debounced ? `No matches for “${debounced}” in ${title}.` : `No leads in ${title}.`}
        </p>
      ) : (
        <ul className="space-y-2">
          {cards.map((card, index) => {
            const overdue = card.nextActionAt && new Date(card.nextActionAt) < new Date();
            const touchByKind = new Map((card.touches ?? []).map((touch) => [touch.kind, touch]));
            return (
              <li key={card.id} className="rounded-md border border-border bg-background p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <Link href={`/clients/${card.id}`} className="text-sm font-medium hover:underline">{card.brandName}</Link>
                  <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${style.badge}`}>{title}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {card.clientCode ? `${card.clientCode} · ` : ""}{card.owner.name} · {humanize(card.priority)}
                  {card.estimatedValue ? ` · ${card.currency} ${Number(card.estimatedValue).toLocaleString("en-IN")}` : ""}
                </p>
                {card.nextAction ? <p className="mt-1 break-words text-xs">{card.nextAction}</p> : null}
                {card.nextActionAt ? (
                  <p className={`mt-0.5 text-xs ${overdue ? "font-medium text-destructive" : "text-muted-foreground"}`}>
                    {overdue ? "Overdue: " : "Follow up: "}{formatWhen(card.nextActionAt, zone)}
                  </p>
                ) : null}
                {card.stale ? <p className="mt-0.5 text-xs font-medium text-warning">Stale: no recent activity</p> : null}
                {card.doNotContact ? <p className="mt-0.5 text-xs font-medium text-destructive">Do not contact</p> : null}

                <fieldset className="mt-2 border-t border-border pt-2">
                  <legend className="sr-only">Outreach checklist for {card.brandName}</legend>
                  <div className="grid grid-cols-2 gap-x-2 gap-y-1">
                    {TOUCHES.map(([kind, label]) => {
                      const touch = touchByKind.get(kind);
                      const who = touch?.ticked && touch.tickedBy ? `${touch.tickedBy.name}${touch.tickedAt ? ` · ${formatWhen(touch.tickedAt, zone)}` : ""}` : null;
                      return (
                        <label key={kind} className="flex items-center gap-1.5 text-xs" title={who ? `${label} ticked by ${who}` : `${label} not ticked`}>
                          <input
                            type="checkbox"
                            checked={Boolean(touch?.ticked)}
                            disabled={touchAction.busy}
                            onChange={(event) =>
                              void touchAction.run(
                                () => send(`clients/${card.id}/touch`, "POST", { kind, checked: event.target.checked }),
                                event.target.checked ? `${label} ticked.` : `${label} cleared.`,
                              )
                            }
                          />
                          <span>{label}</span>
                        </label>
                      );
                    })}
                  </div>
                  {(card.touches ?? []).some((touch) => touch.ticked) ? (
                    <p className="mt-1 text-[10px] leading-tight text-muted-foreground">
                      {(card.touches ?? [])
                        .filter((touch) => touch.ticked && touch.tickedBy)
                        .map((touch) => `${TOUCHES.find(([k]) => k === touch.kind)?.[1] ?? touch.kind}: ${touch.tickedBy!.name}`)
                        .join(" · ")}
                    </p>
                  ) : null}
                </fieldset>

                <NativeSelect
                  aria-label={`Move ${card.brandName} to`}
                  className={`${inputClass} mt-2 !h-8 w-auto text-xs`}
                  value=""
                  disabled={touchAction.busy}
                  onChange={(event) => {
                    const value = event.target.value;
                    if (value === "up") onMove(card, stage, index - 1);
                    else if (value === "down") onMove(card, stage, index + 1);
                    else if (value) onMove(card, value, total);
                  }}
                >
                  <option value="">Move…</option>
                  {index > 0 ? <option value="up">Up</option> : null}
                  {index < cards.length - 1 ? <option value="down">Down</option> : null}
                  {stages.filter((other) => other !== stage).map((other) => (
                    <option key={other} value={other}>To {stageName(other)}</option>
                  ))}
                </NativeSelect>
              </li>
            );
          })}
        </ul>
      )}

      <Status error={loadError ?? feed.error} message={touchAction.message} />
      {cards.length < total ? (
        <div className="flex items-center justify-between gap-2 px-1 pb-1">
          <span className="text-xs text-muted-foreground">Showing {cards.length} of {total}</span>
          <Button variant="outline" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? "Loading…" : "Load more"}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
