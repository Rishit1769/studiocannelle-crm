"use client";

import { stageName } from "@/lib/workspace-general";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiError, apiGet, apiMutation, describeApiError } from "./api";
import {
  DEFAULT_CALL_TIMEZONE,
  OUTCOME_OPTIONS,
  currentLocalInput,
  formatInTimeZone,
  resolveTimeZone,
  timeZoneShortLabel,
  utcIsoToZonedLocalInput,
  zonedLocalInputToUtcIso,
} from "./format";
import { usePolling } from "./usePolling";
import type {
  CallContext,
  CallDraftResponse,
  CallMembers,
  CallOutcome,
  CallSettingsResponse,
  ClientSearchResponse,
  PublishCallResult,
} from "./types";

type CallFormState = {
  contactId: string;
  calledAtLocal: string;
  outcome: CallOutcome | "";
  discussion: string;
  businessInfo: string;
  needs: string;
  budgetTimeline: string;
  objections: string;
  nextAction: string;
  nextActionAtLocal: string;
  needsTeamInput: boolean;
};

const EMPTY_FORM: CallFormState = {
  contactId: "",
  calledAtLocal: "",
  outcome: "",
  discussion: "",
  businessInfo: "",
  needs: "",
  budgetTimeline: "",
  objections: "",
  nextAction: "",
  nextActionAtLocal: "",
  needsTeamInput: false,
};

function buildDraftPayload(form: CallFormState, timeZone: string, contactId: string) {
  const calledLocal = form.calledAtLocal || currentLocalInput(timeZone);
  const calledAt = calledLocal ? zonedLocalInputToUtcIso(calledLocal, timeZone) : null;
  const nextActionAt = form.nextActionAtLocal
    ? zonedLocalInputToUtcIso(form.nextActionAtLocal, timeZone)
    : null;
  return {
    contactId: contactId || null,
    calledAt,
    outcome: form.outcome || null,
    discussion: form.discussion || null,
    businessInfo: form.businessInfo || null,
    needs: form.needs || null,
    budgetTimeline: form.budgetTimeline || null,
    objections: form.objections || null,
    nextAction: form.nextAction || null,
    nextActionAt,
    needsTeamInput: form.needsTeamInput,
  };
}

function primaryContactId(context: CallContext | null): string {
  if (!context) return "";
  return (
    context.contacts.find((contact) => contact.isPrimary)?.id ??
    context.contacts[0]?.id ??
    ""
  );
}

/**
 * Stable fresh form values: current local wall-clock time for the call and the
 * client's current next action when present. Using the server context time (or
 * an explicit now) keeps the prefill from drifting between renders.
 */
function freshFormState(
  context: CallContext | null,
  timeZone: string,
  now: Date = new Date(),
): CallFormState {
  if (!context) return { ...EMPTY_FORM };
  return {
    ...EMPTY_FORM,
    contactId: primaryContactId(context),
    calledAtLocal: currentLocalInput(timeZone, now),
    nextAction: context.client.nextAction ?? "",
    nextActionAtLocal: context.client.nextActionAt
      ? utcIsoToZonedLocalInput(context.client.nextActionAt, timeZone)
      : "",
  };
}

type DraftSnapshot = {
  clientId: string;
  generation: number;
  payload: Record<string, unknown>;
};

export function NewCallNoteClient({ initialClientId = "" }: { initialClientId?: string }) {
  const [clientId, setClientId] = useState(initialClientId);
  const [clientSearch, setClientSearch] = useState("");
  const [clientResults, setClientResults] = useState<
    Array<{ id: string; brandName: string; clientCode: string; doNotContact: boolean }>
  >([]);
  const [searchingClients, setSearchingClients] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [context, setContext] = useState<CallContext | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<CallFormState>(EMPTY_FORM);
  const [draftRestoredNotice, setDraftRestoredNotice] = useState<string | null>(null);
  const [draftStatus, setDraftStatus] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [draftSavedAt, setDraftSavedAt] = useState<string | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [overrideConfirmed, setOverrideConfirmed] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [staleVersion, setStaleVersion] = useState<number | null>(null);
  const [refreshingContext, setRefreshingContext] = useState(false);
  const [result, setResult] = useState<PublishCallResult | null>(null);
  const [published, setPublished] = useState(false);
  const skipAutosaveRef = useRef(false);

  const clientIdRef = useRef(clientId);
  const generationRef = useRef(0);
  const saveTimerRef = useRef<number | null>(null);
  const saveSnapshotRef = useRef<DraftSnapshot | null>(null);
  const saveInFlightRef = useRef<Promise<void> | null>(null);
  const autosaveSuppressedRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    clientIdRef.current = clientId;
  }, [clientId]);

  const membersPoll = usePolling<CallMembers>("/api/calls/members", { intervalMs: 30000 });
  const timeZone = resolveTimeZone(membersPoll.data?.viewer.timezone ?? DEFAULT_CALL_TIMEZONE);
  const membersReady = membersPoll.data !== null || membersPoll.error !== null || membersPoll.stopped;
  const settingsPoll = usePolling<CallSettingsResponse>("/api/settings", {
    intervalMs: 60000,
    enabled: Boolean(clientId),
  });

  function clearSaveTimer() {
    if (saveTimerRef.current !== null) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
  }

  async function saveDraftSnapshot(snapshot: DraftSnapshot): Promise<boolean> {
    const isCurrentAtStart = () =>
      snapshot.generation === generationRef.current && snapshot.clientId === clientIdRef.current;
    if (isCurrentAtStart()) {
      setDraftStatus("saving");
      setDraftError(null);
    }
    try {
      const saved = await apiMutation<{ draft: { updatedAt: string } | null }>(
        "/api/calls/drafts",
        "PUT",
        { clientId: snapshot.clientId, payload: snapshot.payload },
      );
      if (!mountedRef.current) return true;
      if (isCurrentAtStart() && saveSnapshotRef.current === null) {
        setDraftStatus("saved");
        setDraftSavedAt(saved.draft?.updatedAt ?? new Date().toISOString());
        setDraftError(null);
      }
      return true;
    } catch (error) {
      if (!mountedRef.current) return false;
      if (isCurrentAtStart()) {
        setDraftStatus("error");
        setDraftError(describeApiError(error));
      }
      return false;
    }
  }

  function startDraftSaveLoop(): Promise<void> {
    if (saveInFlightRef.current) return saveInFlightRef.current;
    const loopPromise = (async () => {
      while (true) {
        if (!mountedRef.current || autosaveSuppressedRef.current) break;
        const snapshot = saveSnapshotRef.current;
        if (!snapshot) break;
        saveSnapshotRef.current = null;
        const ok = await saveDraftSnapshot(snapshot);
        if (!ok) break;
      }
    })();
    saveInFlightRef.current = loopPromise;
    void loopPromise.finally(() => {
      if (saveInFlightRef.current === loopPromise) {
        saveInFlightRef.current = null;
        if (mountedRef.current && !autosaveSuppressedRef.current && saveSnapshotRef.current) {
          void startDraftSaveLoop();
        }
      }
    });
    return loopPromise;
  }

  async function suspendAutosave() {
    autosaveSuppressedRef.current = true;
    clearSaveTimer();
    saveSnapshotRef.current = null;
    while (saveInFlightRef.current) {
      try {
        await saveInFlightRef.current;
      } catch {
        // Save errors are already surfaced through draft state.
      }
    }
  }

  function requeueCurrentDraft(delayMs: number) {
    if (!clientIdRef.current || !hydrated || published || submitting) return;
    saveSnapshotRef.current = {
      clientId: clientIdRef.current,
      generation: generationRef.current,
      payload: buildDraftPayload(form, timeZone, form.contactId),
    };
    clearSaveTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void startDraftSaveLoop();
    }, delayMs);
  }

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      autosaveSuppressedRef.current = true;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      saveSnapshotRef.current = null;
      generationRef.current += 1;
    };
  }, []);

  // Client search for quick-add when no client is selected.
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
        const response = await apiGet<ClientSearchResponse>(`/api/clients?${query.toString()}`);
        if (cancelled) return;
        setClientResults(
          response.items.map((item) => ({
            id: item.id,
            brandName: item.brandName,
            clientCode: item.clientCode,
            doNotContact: item.doNotContact,
          })),
        );
        setSearchError(null);
      } catch (error) {
        if (cancelled) return;
        setClientResults([]);
        setSearchError(describeApiError(error));
      } finally {
        if (!cancelled) setSearchingClients(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [clientSearch]);

  // Load context + private draft once per selected client.
  useEffect(() => {
    if (!clientId || hydrated || !membersReady) return;
    let cancelled = false;
    const generation = generationRef.current;
    const load = async () => {
      try {
        const [nextContext, draftResponse] = await Promise.all([
          apiGet<CallContext>(`/api/calls/context?clientId=${encodeURIComponent(clientId)}`),
          apiGet<CallDraftResponse>(`/api/calls/drafts?clientId=${encodeURIComponent(clientId)}`),
        ]);
        if (cancelled || generation !== generationRef.current) return;
        setContext(nextContext);
        const draft = draftResponse.draft;
        if (draft && draft.payload) {
          const payload = draft.payload as Record<string, unknown>;
          const draftContactId =
            typeof payload.contactId === "string" &&
            nextContext.contacts.some((contact) => contact.id === payload.contactId)
              ? payload.contactId
              : primaryContactId(nextContext);
          skipAutosaveRef.current = true;
          setForm({
            contactId: draftContactId,
            calledAtLocal:
              typeof payload.calledAt === "string" && payload.calledAt
                ? utcIsoToZonedLocalInput(payload.calledAt, timeZone)
                : currentLocalInput(timeZone, new Date(nextContext.serverNow)),
            outcome:
              typeof payload.outcome === "string" ? (payload.outcome as CallOutcome) : "",
            discussion: typeof payload.discussion === "string" ? payload.discussion : "",
            businessInfo: typeof payload.businessInfo === "string" ? payload.businessInfo : "",
            needs: typeof payload.needs === "string" ? payload.needs : "",
            budgetTimeline:
              typeof payload.budgetTimeline === "string" ? payload.budgetTimeline : "",
            objections: typeof payload.objections === "string" ? payload.objections : "",
            nextAction: typeof payload.nextAction === "string" ? payload.nextAction : "",
            nextActionAtLocal:
              typeof payload.nextActionAt === "string" && payload.nextActionAt
                ? utcIsoToZonedLocalInput(payload.nextActionAt, timeZone)
                : "",
            needsTeamInput: Boolean(payload.needsTeamInput),
          });
          setDraftRestoredNotice(
            `Draft restored from ${formatInTimeZone(draft.updatedAt, timeZone)}.`,
          );
          setDraftStatus("saved");
          setDraftSavedAt(draft.updatedAt);
        } else {
          skipAutosaveRef.current = true;
          setForm(freshFormState(nextContext, timeZone, new Date(nextContext.serverNow)));
        }
        setLoadError(null);
        setHydrated(true);
      } catch (error) {
        if (cancelled || generation !== generationRef.current) return;
        setLoadError(describeApiError(error));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [clientId, hydrated, membersReady, timeZone]);

  // Debounced private draft autosave, serialized so the newest edit wins.
  useEffect(() => {
    if (!clientId || !hydrated || published || submitting) return;
    if (skipAutosaveRef.current) {
      skipAutosaveRef.current = false;
      return;
    }
    if (autosaveSuppressedRef.current) return;
    saveSnapshotRef.current = {
      clientId,
      generation: generationRef.current,
      payload: buildDraftPayload(form, timeZone, form.contactId),
    };
    clearSaveTimer();
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void startDraftSaveLoop();
    }, 800);
    return () => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
    // startDraftSaveLoop reads only refs, so a new identity each render must not restart the timer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, form, hydrated, published, submitting, timeZone]);

  const changeClient = (nextClientId: string) => {
    // Flush any pending edit for the previous client before switching, while
    // ignoring its late state updates against the new client's generation.
    if (
      saveSnapshotRef.current &&
      saveSnapshotRef.current.clientId === clientIdRef.current &&
      !autosaveSuppressedRef.current
    ) {
      clearSaveTimer();
      void startDraftSaveLoop();
    } else {
      clearSaveTimer();
    }
    clientIdRef.current = nextClientId;
    generationRef.current += 1;
    saveSnapshotRef.current = null;
    autosaveSuppressedRef.current = false;
    skipAutosaveRef.current = false;
    setClientId(nextClientId);
    setClientSearch("");
    setClientResults([]);
    setSearchError(null);
    setContext(null);
    setHydrated(false);
    setLoadError(null);
    setForm(EMPTY_FORM);
    setDraftRestoredNotice(null);
    setDraftStatus("idle");
    setDraftSavedAt(null);
    setDraftError(null);
    setOverrideConfirmed(false);
    setSubmitting(false);
    setSubmitError(null);
    setStaleVersion(null);
    setRefreshingContext(false);
    setResult(null);
    setPublished(false);
  };

  const updateForm = <K extends keyof CallFormState>(key: K, value: CallFormState[K]) => {
    setForm((previous) => ({ ...previous, [key]: value }));
  };

  const effectiveCalledAtLocal = form.calledAtLocal || currentLocalInput(timeZone);
  const effectiveCalledAtIso = zonedLocalInputToUtcIso(effectiveCalledAtLocal, timeZone);
  const calledAtInvalid = Boolean(form.calledAtLocal) && effectiveCalledAtIso === null;
  const nextActionAtIso = form.nextActionAtLocal
    ? zonedLocalInputToUtcIso(form.nextActionAtLocal, timeZone)
    : null;
  const nextActionAtInvalid = Boolean(form.nextActionAtLocal) && nextActionAtIso === null;
  const existingDecision = Boolean(context?.client.nextAction || context?.client.nextActionAt);
  const isLate =
    Boolean(context && existingDecision && effectiveCalledAtIso) &&
    Boolean(
      (context?.latestCalledAt && effectiveCalledAtIso! < context.latestCalledAt) ||
        (context?.client.updatedAt && effectiveCalledAtIso! < context.client.updatedAt),
    );

  const retryDraftSave = async () => {
    if (!clientId) return;
    autosaveSuppressedRef.current = false;
    saveSnapshotRef.current = {
      clientId,
      generation: generationRef.current,
      payload: buildDraftPayload(form, timeZone, form.contactId),
    };
    clearSaveTimer();
    await startDraftSaveLoop();
  };

  const discardDraft = async () => {
    if (!clientId || !context) return;
    if (typeof window !== "undefined" && !window.confirm("Discard the saved draft for this client?")) {
      return;
    }
    const generation = generationRef.current;
    await suspendAutosave();
    try {
      await apiMutation(`/api/calls/drafts`, "DELETE", { clientId });
      if (generation !== generationRef.current || clientId !== clientIdRef.current) {
        autosaveSuppressedRef.current = false;
        return;
      }
      generationRef.current += 1;
      saveSnapshotRef.current = null;
      skipAutosaveRef.current = true;
      setForm(freshFormState(context, timeZone));
      setDraftRestoredNotice(null);
      setDraftStatus("idle");
      setDraftSavedAt(null);
      setDraftError(null);
      setOverrideConfirmed(false);
      autosaveSuppressedRef.current = false;
    } catch (error) {
      if (generation !== generationRef.current || clientId !== clientIdRef.current) {
        autosaveSuppressedRef.current = false;
        return;
      }
      setDraftStatus("error");
      setDraftError(describeApiError(error));
      autosaveSuppressedRef.current = false;
      requeueCurrentDraft(800);
    }
  };

  const refreshContext = async () => {
    if (!clientId) return;
    const generation = generationRef.current;
    const targetClientId = clientId;
    setRefreshingContext(true);
    try {
      const next = await apiGet<CallContext>(
        `/api/calls/context?clientId=${encodeURIComponent(clientId)}`,
      );
      if (generation !== generationRef.current || targetClientId !== clientIdRef.current) return;
      setContext(next);
      setStaleVersion(null);
      setSubmitError(null);
    } catch (error) {
      if (generation !== generationRef.current || targetClientId !== clientIdRef.current) return;
      setSubmitError(describeApiError(error));
    } finally {
      if (generation === generationRef.current && targetClientId === clientIdRef.current) {
        setRefreshingContext(false);
      }
    }
  };

  const performSubmit = async () => {
    if (!clientId || !context || submitting) return;
    if (!context.canInitiateCall) return;
    if (!form.contactId) {
      setSubmitError("Select the contact spoken to.");
      return;
    }
    if (!form.outcome) {
      setSubmitError("Choose a call outcome.");
      return;
    }
    if (!effectiveCalledAtIso) {
      setSubmitError(
        form.calledAtLocal
          ? `The call date and time does not exist in ${timeZone} (daylight saving transition). Choose another local time.`
          : "Enter a valid call date and time.",
      );
      return;
    }
    if (form.outcome !== "NO_ANSWER" && !form.discussion.trim()) {
      setSubmitError("Discussion is required unless the outcome is No answer.");
      return;
    }
    const hasNextAction = Boolean(form.nextAction.trim());
    const hasNextActionAt = Boolean(form.nextActionAtLocal);
    if (hasNextAction !== hasNextActionAt) {
      setSubmitError("Next action and follow-up date must be provided together.");
      return;
    }
    if (hasNextActionAt && !nextActionAtIso) {
      setSubmitError(
        `The next action date and time does not exist in ${timeZone} (daylight saving transition). Choose another local time.`,
      );
      return;
    }
    if (context.nextActionRequired && (!hasNextAction || !hasNextActionAt)) {
      setSubmitError("Next action and date are required for open leads.");
      return;
    }
    const requestGeneration = generationRef.current;
    const requestClientId = clientId;
    setSubmitting(true);
    setSubmitError(null);
    setStaleVersion(null);
    let succeeded = false;
    await suspendAutosave();
    try {
      const payload = {
        clientId,
        contactId: form.contactId,
        expectedClientVersion: context.client.version,
        calledAt: effectiveCalledAtIso,
        outcome: form.outcome,
        discussion: form.discussion || null,
        businessInfo: form.businessInfo || null,
        needs: form.needs || null,
        budgetTimeline: form.budgetTimeline || null,
        objections: form.objections || null,
        nextAction: form.nextAction.trim() || null,
        nextActionAt: nextActionAtIso,
        needsTeamInput: form.needsTeamInput,
        confirmNextActionOverride: isLate && overrideConfirmed,
      };
      const response = await apiMutation<PublishCallResult>("/api/calls", "POST", payload);
      if (requestGeneration !== generationRef.current || requestClientId !== clientIdRef.current) {
        return;
      }
      succeeded = true;
      saveSnapshotRef.current = null;
      setResult(response);
      setPublished(true);
      setDraftRestoredNotice(null);
      setDraftStatus("idle");
      setDraftSavedAt(null);
      setDraftError(null);
    } catch (error) {
      if (requestGeneration !== generationRef.current || requestClientId !== clientIdRef.current) {
        return;
      }
      setSubmitError(describeApiError(error));
      if (error instanceof ApiError && error.code === "STALE_VERSION") {
        const payload = error.payload as { currentVersion?: unknown } | null;
        setStaleVersion(typeof payload?.currentVersion === "number" ? payload.currentVersion : -1);
      }
    } finally {
      if (requestGeneration === generationRef.current && requestClientId === clientIdRef.current) {
        setSubmitting(false);
        if (!succeeded) {
          autosaveSuppressedRef.current = false;
          requeueCurrentDraft(800);
        }
      }
    }
  };

  const startAnotherCall = () => {
    if (!context) return;
    const nextVersion = result?.client.version ?? context.client.version;
    const nextContext: CallContext = {
      ...context,
      client: {
        ...context.client,
        version: nextVersion,
        nextAction: result?.client.nextAction ?? context.client.nextAction,
        nextActionAt: result?.client.nextActionAt ?? context.client.nextActionAt,
        lastContactedAt: result?.client.lastContactedAt ?? context.client.lastContactedAt,
      },
      latestCalledAt: result?.status.latestCalledAt ?? context.latestCalledAt,
    };
    clearSaveTimer();
    generationRef.current += 1;
    saveSnapshotRef.current = null;
    autosaveSuppressedRef.current = false;
    setContext(nextContext);
    skipAutosaveRef.current = true;
    setForm(freshFormState(nextContext, timeZone));
    setOverrideConfirmed(false);
    setResult(null);
    setPublished(false);
    setSubmitError(null);
    setStaleVersion(null);
    setDraftRestoredNotice(null);
    setDraftStatus("idle");
    setDraftSavedAt(null);
    setDraftError(null);
  };

  const showClientSearch = !clientId;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">Log a call</h1>
          <p className="text-sm text-muted-foreground">
            Records the call, updates the client&apos;s next action and last contacted time, and
            shares the note with the team.
          </p>
        </div>
        <Link href="/calls" className="text-sm font-medium underline underline-offset-4">
          All call notes
        </Link>
      </div>

      {showClientSearch ? (
        <section aria-label="Choose a client" className="space-y-3 rounded-lg border p-4">
          <label htmlFor="new-call-client-search" className="block text-sm font-medium">
            Search for a client
          </label>
          <Input
            id="new-call-client-search"
            type="search"
            value={clientSearch}
            onChange={(event) => setClientSearch(event.target.value)}
            placeholder="Search brand name or client code"
            className="min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
          />
          {clientSearch.trim() && searchingClients ? (
            <p className="text-sm text-muted-foreground" role="status">
              Searching clients…
            </p>
          ) : null}
          {clientSearch.trim() && searchError ? (
            <p className="text-sm text-red-600 dark:text-red-400" role="alert">
              {searchError}
            </p>
          ) : null}
          {clientSearch.trim() && clientResults.length > 0 ? (
            <ul className="divide-y rounded-md border" aria-label="Client search results">
              {clientResults.map((client) => (
                <li key={client.id}>
                  <Button variant="unstyled" size="none"
                    type="button"
                    onClick={() => changeClient(client.id)}
                    className="flex min-h-11 w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2"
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
          ) : clientSearch.trim() && !searchingClients && !searchError ? (
            <p className="text-sm text-muted-foreground">No active clients matched that search.</p>
          ) : null}
        </section>
      ) : null}

      {clientId && !hydrated && !loadError ? (
        <div className="space-y-3" aria-busy="true">
          <div className="h-24 animate-pulse rounded-lg border bg-muted/50" />
          <div className="h-64 animate-pulse rounded-lg border bg-muted/50" />
          <p className="text-sm text-muted-foreground" role="status">
            Loading client and draft…
          </p>
        </div>
      ) : null}

      {clientId && loadError ? (
        <div role="alert" className="rounded-lg border border-red-500/40 p-4 text-sm">
          <p>{loadError}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button variant="outline" size="none"
              type="button"
              onClick={() => {
                setLoadError(null);
                setHydrated(false);
              }}
              className="min-h-10 rounded-md border px-3 py-2 font-medium hover:bg-muted"
            >
              Retry
            </Button>
            <Button variant="outline" size="none"
              type="button"
              onClick={() => changeClient("")}
              className="min-h-10 rounded-md border px-3 py-2 font-medium hover:bg-muted"
            >
              Choose another client
            </Button>
          </div>
        </div>
      ) : null}

      {context ? (
        <>
          <section className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold">{context.client.brandName}</h2>
                <span className="font-mono text-xs text-muted-foreground">
                  {context.client.clientCode}
                </span>
              </div>
              <p className="text-sm text-muted-foreground">
                Stage: {stageName(context.client.stage)} · Client version {context.client.version}
                {context.client.lastContactedAt
                  ? ` · Last contacted ${formatInTimeZone(context.client.lastContactedAt, timeZone)}`
                  : ""}
              </p>
              {context.client.nextAction ? (
                <p className="text-sm">
                  <span className="text-muted-foreground">Current next action: </span>
                  {context.client.nextAction}
                  {context.client.nextActionAt
                    ? ` · ${formatInTimeZone(context.client.nextActionAt, timeZone)}`
                    : ""}
                </p>
              ) : null}
            </div>
            <Button variant="outline" size="none"
              type="button"
              onClick={() => changeClient("")}
              className="min-h-10 rounded-md border px-3 py-2 text-sm font-medium hover:bg-muted"
            >
              Change client
            </Button>
          </section>

          {!context.canInitiateCall ? (
            <div
              role="alert"
              className="space-y-1 rounded-lg border border-red-500/50 bg-red-500/5 p-4 text-sm"
            >
              <p className="font-semibold">Do not contact</p>
              <p>
                {context.outreachBlockedReason ??
                  "This client is marked do-not-contact. Call initiation and new call notes are blocked."}
              </p>
              <p className="text-muted-foreground">
                The flag is preserved. Change it explicitly on the client record with a reason
                before logging outreach.
              </p>
            </div>
          ) : null}

          {result && published ? (
            <section
              role="status"
              aria-label="Call note saved"
              className="space-y-3 rounded-lg border border-emerald-500/50 bg-emerald-500/5 p-4 text-sm"
            >
              <h2 className="text-lg font-semibold">Call note saved</h2>
              <p>
                {formatInTimeZone(result.note.calledAt, timeZone)} ·{" "}
                {result.note.contact.name} · {result.note.author.name}
              </p>
              <p>
                {result.status.nextActionDecision === "applied"
                  ? "The client's next action and due date were updated."
                  : result.status.nextActionDecision === "preserved"
                    ? "Older call saved. The client's newer next-action decision was preserved. Update it from the client record if needed."
                    : result.status.nextActionDecision === "override_confirmed"
                      ? "Older call saved. The newer next action was overwritten only because you explicitly confirmed it."
                      : "No next action was included in this note."}
              </p>
              {result.status.lateCall ? (
                <p className="text-amber-800 dark:text-amber-300">
                  Late-entered call detected. Last contacted uses the newest actual call time (
                  {formatInTimeZone(result.status.latestCalledAt, timeZone)}).
                </p>
              ) : null}
              {result.followUp ? (
                <div className="rounded-md border bg-background/60 p-3">
                  <p className="font-medium">Linked follow-up saved on the client</p>
                  <p>
                    {result.followUp.nextAction ?? "Next action"}
                    {result.followUp.nextActionAt
                      ? ` · due ${formatInTimeZone(result.followUp.nextActionAt, timeZone)}`
                      : ""}
                  </p>
                  <p className="text-muted-foreground">
                    This is the same client next action (no duplicate task or event was created).
                  </p>
                </div>
              ) : null}
              {result.meetingFormPrefill ? (
                <div className="rounded-md border bg-background/60 p-3">
                  <p className="font-medium">Meeting booked — meeting form prefill ready</p>
                  <p>
                    {result.meetingFormPrefill.clientName} ·{" "}
                    {result.meetingFormPrefill.contactName}
                  </p>
                  <p className="text-muted-foreground">
                    Start and end times are intentionally empty — an explicit time is required.
                    No calendar event has been created yet.
                  </p>
                  <Link
                    href={`/calendar?${new URLSearchParams({
                      clientId: result.meetingFormPrefill.clientId,
                      callLogId: result.note.id,
                      title: `Meeting with ${result.meetingFormPrefill.contactName}`,
                    })}`}
                    className="mt-2 inline-flex min-h-10 items-center rounded-md border px-4 py-2 font-medium hover:bg-muted"
                  >
                    Schedule the meeting
                  </Link>
                </div>
              ) : null}
              <div className="flex flex-wrap gap-2">
                <Link
                  href={`/calls/${result.note.id}`}
                  className="inline-flex min-h-10 items-center rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground hover:opacity-90"
                >
                  View call note
                </Link>
                <Link
                  href={`/calls?clientId=${encodeURIComponent(clientId)}`}
                  className="inline-flex min-h-10 items-center rounded-md border px-4 py-2 font-medium hover:bg-muted"
                >
                  Client notes
                </Link>
                <Button variant="outline" size="none"
                  type="button"
                  onClick={startAnotherCall}
                  className="inline-flex min-h-10 items-center rounded-md border px-4 py-2 font-medium hover:bg-muted"
                >
                  Log another call
                </Button>
              </div>
            </section>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void performSubmit();
              }}
              className="space-y-5"
              noValidate
            >
              <fieldset
                disabled={submitting || !context.canInitiateCall}
                className="space-y-5 disabled:opacity-70"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <p className="text-muted-foreground">
                    Times entered in {timeZone} ({timeZoneShortLabel(timeZone)}) and saved as UTC.
                  </p>
                  <div className="flex flex-wrap items-center gap-2" aria-live="polite">
                    {draftStatus === "saving" ? <span>Saving draft…</span> : null}
                    {draftStatus === "saved" && draftSavedAt ? (
                      <span>Draft saved {formatInTimeZone(draftSavedAt, timeZone)}</span>
                    ) : null}
                    {draftStatus === "error" ? (
                      <span role="alert" className="text-red-600 dark:text-red-400">
                        {draftError ?? "Draft could not be saved."}{" "}
                        <Button variant="unstyled" size="none"
                          type="button"
                          onClick={() => void retryDraftSave()}
                          className="underline underline-offset-4"
                        >
                          Retry save
                        </Button>
                      </span>
                    ) : null}
                    {hydrated ? (
                      <Button variant="outline" size="none"
                        type="button"
                        onClick={() => void discardDraft()}
                        className="min-h-9 rounded-md border px-3 py-1.5 text-sm hover:bg-muted"
                      >
                        Discard draft
                      </Button>
                    ) : null}
                  </div>
                </div>
                {draftRestoredNotice ? (
                  <p role="status" className="rounded-md border border-sky-500/40 bg-sky-500/5 p-3 text-sm">
                    {draftRestoredNotice}
                  </p>
                ) : null}

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="call-contact" className="block text-sm font-medium">
                      Contact spoken to <span aria-hidden="true">*</span>
                    </label>
                    <NativeSelect
                      id="call-contact"
                      value={
                        context.contacts.some((contact) => contact.id === form.contactId)
                          ? form.contactId
                          : ""
                      }
                      onChange={(event) => updateForm("contactId", event.target.value)}
                      required
                      className="min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                    >
                      <option value="">Select a contact</option>
                      {context.contacts.map((contact) => (
                        <option key={contact.id} value={contact.id}>
                          {contact.name}
                          {contact.isPrimary ? " (Primary)" : ""}
                          {contact.title ? ` — ${contact.title}` : ""}
                        </option>
                      ))}
                    </NativeSelect>
                    {context.contacts.length === 0 ? (
                      <p className="text-sm text-red-600 dark:text-red-400">
                        This client has no active contacts. Add a contact first.
                      </p>
                    ) : null}
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="call-called-at" className="block text-sm font-medium">
                      Call date and time <span aria-hidden="true">*</span>
                    </label>
                    <Input
                      id="call-called-at"
                      type="datetime-local"
                      value={effectiveCalledAtLocal}
                      onChange={(event) => updateForm("calledAtLocal", event.target.value)}
                      required
                      aria-invalid={calledAtInvalid}
                      className="min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                    />
                    {calledAtInvalid ? (
                      <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                        This local time does not exist in {timeZone} (daylight saving transition).
                        Choose another time.
                      </p>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Stored as {effectiveCalledAtIso ?? "—"} (UTC)
                      </p>
                    )}
                  </div>

                  <div className="space-y-1">
                    <label htmlFor="call-outcome" className="block text-sm font-medium">
                      Outcome <span aria-hidden="true">*</span>
                    </label>
                    <NativeSelect
                      id="call-outcome"
                      value={form.outcome}
                      onChange={(event) =>
                        updateForm("outcome", event.target.value as CallOutcome | "")
                      }
                      required
                      className="min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                    >
                      <option value="">Select outcome</option>
                      {OUTCOME_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                </div>

                <div className="space-y-1">
                  <label htmlFor="call-discussion" className="block text-sm font-medium">
                    Discussion{" "}
                    {form.outcome && form.outcome !== "NO_ANSWER" ? (
                      <span aria-hidden="true">*</span>
                    ) : (
                      <span className="font-normal text-muted-foreground">(optional for No answer)</span>
                    )}
                  </label>
                  <Textarea
                    id="call-discussion"
                    value={form.discussion}
                    onChange={(event) => updateForm("discussion", event.target.value)}
                    rows={4}
                    maxLength={4000}
                    required={Boolean(form.outcome && form.outcome !== "NO_ANSWER")}
                    className="w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label htmlFor="call-next-action" className="block text-sm font-medium">
                      Next action{" "}
                      {context.nextActionRequired ? (
                        <span aria-hidden="true">*</span>
                      ) : (
                        <span className="font-normal text-muted-foreground">(optional)</span>
                      )}
                    </label>
                    <Input
                      id="call-next-action"
                      type="text"
                      value={form.nextAction}
                      onChange={(event) => updateForm("nextAction", event.target.value)}
                      maxLength={2000}
                      required={context.nextActionRequired}
                      className="min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                    />
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="call-next-action-at" className="block text-sm font-medium">
                      Next action date and time{" "}
                      {context.nextActionRequired ? (
                        <span aria-hidden="true">*</span>
                      ) : (
                        <span className="font-normal text-muted-foreground">(optional)</span>
                      )}
                    </label>
                    <Input
                      id="call-next-action-at"
                      type="datetime-local"
                      value={form.nextActionAtLocal}
                      onChange={(event) => updateForm("nextActionAtLocal", event.target.value)}
                      required={context.nextActionRequired}
                      aria-invalid={nextActionAtInvalid}
                      className="min-h-11 w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                    />
                    {nextActionAtInvalid ? (
                      <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                        This local time does not exist in {timeZone} (daylight saving transition).
                        Choose another time.
                      </p>
                    ) : nextActionAtIso ? (
                      <p className="text-xs text-muted-foreground">
                        Stored as {nextActionAtIso} (UTC)
                      </p>
                    ) : null}
                  </div>
                </div>

                {isLate ? (
                  <div className="space-y-2 rounded-md border border-amber-500/50 bg-amber-500/5 p-3 text-sm">
                    <p className="font-medium">Older call detected</p>
                    <p>
                      This call time is earlier than the latest call or a newer client update. The
                      client&apos;s current next action will be preserved unless you explicitly
                      confirm overwriting it.
                    </p>
                    <label className="inline-flex cursor-pointer items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-0.5 h-4 w-4"
                        checked={overrideConfirmed}
                        onChange={(event) => setOverrideConfirmed(event.target.checked)}
                      />
                      <span>
                        I explicitly confirm overwriting the newer next action with this older
                        call&apos;s next action.
                      </span>
                    </label>
                  </div>
                ) : null}

                <label className="inline-flex min-h-10 cursor-pointer items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={form.needsTeamInput}
                    onChange={(event) => updateForm("needsTeamInput", event.target.checked)}
                  />
                  Needs team input
                </label>

                <details className="rounded-md border p-3">
                  <summary className="cursor-pointer text-sm font-medium">
                    Optional call detail fields
                  </summary>
                  <div className="mt-4 grid gap-4 sm:grid-cols-2">
                    <div className="space-y-1">
                      <label htmlFor="call-business-info" className="block text-sm font-medium">
                        Business information
                      </label>
                      <Textarea
                        id="call-business-info"
                        value={form.businessInfo}
                        onChange={(event) => updateForm("businessInfo", event.target.value)}
                        rows={3}
                        maxLength={4000}
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="call-needs" className="block text-sm font-medium">
                        Customer&apos;s stated needs
                      </label>
                      <Textarea
                        id="call-needs"
                        value={form.needs}
                        onChange={(event) => updateForm("needs", event.target.value)}
                        rows={3}
                        maxLength={4000}
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="call-budget-timeline" className="block text-sm font-medium">
                        Budget and timeline
                      </label>
                      <Textarea
                        id="call-budget-timeline"
                        value={form.budgetTimeline}
                        onChange={(event) => updateForm("budgetTimeline", event.target.value)}
                        rows={3}
                        maxLength={4000}
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="call-objections" className="block text-sm font-medium">
                        Objections / concerns
                      </label>
                      <Textarea
                        id="call-objections"
                        value={form.objections}
                        onChange={(event) => updateForm("objections", event.target.value)}
                        rows={3}
                        maxLength={4000}
                        className="w-full rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2"
                      />
                    </div>
                  </div>
                </details>

                <details className="rounded-md border p-3">
                  <summary className="cursor-pointer text-sm font-medium">
                    Intro-call script and discovery checklist
                  </summary>
                  <div className="mt-4 space-y-4 text-sm">
                    {settingsPoll.loading ? (
                      <p className="text-muted-foreground" role="status">
                        Loading call playbook…
                      </p>
                    ) : settingsPoll.stopped ? (
                      <p role="alert" className="text-red-600 dark:text-red-400">
                        {settingsPoll.error ?? "Unable to load the call playbook."}
                      </p>
                    ) : settingsPoll.data ? (
                      <>
                        <div className="space-y-1">
                          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                            Intro-call script
                          </h3>
                          <p className="whitespace-pre-wrap break-words">
                            {settingsPoll.data.workspace.introCallScript ||
                              "No intro-call script configured."}
                          </p>
                        </div>
                        <div className="space-y-1">
                          <h3 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
                            Discovery checklist
                          </h3>
                          {settingsPoll.data.workspace.discoveryChecklist.length > 0 ? (
                            <ul className="list-disc space-y-1 pl-5">
                              {settingsPoll.data.workspace.discoveryChecklist.map((item, index) => (
                                <li key={`${index}-${item}`}>{item}</li>
                              ))}
                            </ul>
                          ) : (
                            <p className="text-muted-foreground">No checklist items configured.</p>
                          )}
                        </div>
                      </>
                    ) : (
                      <p className="text-muted-foreground">No call playbook available.</p>
                    )}
                  </div>
                </details>
              </fieldset>

              {submitError ? (
                <div role="alert" className="space-y-2 rounded-md border border-red-500/40 p-3 text-sm">
                  <p>{submitError}</p>
                  {staleVersion !== null ? (
                    <div className="space-y-1">
                      <p>
                        This client was changed by someone else (current version{" "}
                        {staleVersion >= 0 ? staleVersion : "unknown"}). Refresh the latest client
                        state, then retry without losing your note.
                      </p>
                      <Button variant="outline" size="none"
                        type="button"
                        onClick={() => void refreshContext()}
                        disabled={refreshingContext}
                        className="min-h-10 rounded-md border px-3 py-2 font-medium hover:bg-muted disabled:opacity-60"
                      >
                        {refreshingContext ? "Refreshing…" : "Refresh client state"}
                      </Button>
                    </div>
                  ) : (
                    <Button variant="outline" size="none"
                      type="button"
                      onClick={() => void performSubmit()}
                      disabled={submitting || !context.canInitiateCall}
                      className="min-h-10 rounded-md border px-3 py-2 font-medium hover:bg-muted disabled:opacity-60"
                    >
                      Retry
                    </Button>
                  )}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-3">
                <Button size="none"
                  type="submit"
                  disabled={submitting || !context.canInitiateCall}
                  className="inline-flex min-h-11 items-center rounded-md bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {submitting ? "Saving call note…" : "Save call note"}
                </Button>
                {!context.canInitiateCall ? (
                  <p className="text-sm text-muted-foreground">
                    Saving is blocked while do-not-contact is set.
                  </p>
                ) : null}
              </div>
            </form>
          )}
        </>
      ) : null}
    </div>
  );
}
