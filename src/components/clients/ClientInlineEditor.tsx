"use client";

import { Button } from "@/components/ui/button";
import { NativeSelect } from "@/components/ui/native-select";
import { Input } from "@/components/ui/input";
import { useState, type FormEvent } from "react";
import {
  CLIENT_STAGES,
  LOST_REASONS,
  PRIORITIES,
} from "@/lib/validation/clients/constants";
import type { ClientDetail, ClientSummary } from "@/server/services/clients";
import {
  clientSend,
  describeClientApiError,
  duplicateWarningLabel,
  duplicateWarningsFromError,
  isDuplicateWarningError,
  isStaleVersionError,
  type DuplicateWarningView,
} from "./api";
import {
  formatLocalInputForInstant,
  isOpenStageValue,
  lostReasonLabel,
  priorityLabel,
  stageLabel,
  validateStageSchedule,
} from "./format";

export function ClientInlineEditor({
  client,
  timeZone,
  onSaved,
  onCancel,
  onReload,
}: {
  client: ClientSummary;
  timeZone: string;
  onSaved: (client: ClientDetail) => void;
  onCancel: () => void;
  onReload: () => void;
}) {
  const [stage, setStage] = useState(client.stage);
  const [priority, setPriority] = useState(client.priority);
  const [nextAction, setNextAction] = useState(client.nextAction ?? "");
  const [nextActionLocal, setNextActionLocal] = useState(
    formatLocalInputForInstant(client.nextActionAt, timeZone),
  );
  const [lostReason, setLostReason] = useState("");
  const [lostReasonDetail, setLostReasonDetail] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [submitError, setSubmitError] = useState("");
  const [stale, setStale] = useState(false);
  const [duplicateWarnings, setDuplicateWarnings] = useState<DuplicateWarningView[]>([]);
  const [pending, setPending] = useState(false);
  const prefix = `inline-${client.id}`;

  const stageChanged = stage !== client.stage;

  async function save(confirmDuplicate: boolean) {
    const schedule = validateStageSchedule({
      stage,
      nextAction,
      nextActionAtLocal: nextActionLocal,
      lostReason,
      lostReasonDetail,
      timeZone,
      preserveExistingLostReason: stage === "LOST" && !stageChanged,
    });
    if (schedule.errors.length > 0) {
      setErrors(schedule.errors);
      return;
    }
    setErrors([]);
    setSubmitError("");
    setStale(false);
    const payload: Record<string, unknown> = {
      expectedVersion: client.version,
      stage,
      priority,
      nextAction: nextAction.trim() ? nextAction.trim() : null,
      nextActionAt: schedule.nextActionAtIso,
    };
    if (stage === "LOST") {
      const reason = lostReason.trim();
      if (reason) payload.lostReason = reason;
      const detail = lostReasonDetail.trim();
      if (reason === "OTHER") payload.lostReasonDetail = detail || null;
    }
    if (confirmDuplicate) payload.confirmDuplicate = true;

    setPending(true);
    try {
      const response = await clientSend<{ client: ClientDetail }>(
        `/api/clients/${encodeURIComponent(client.id)}`,
        "PATCH",
        payload,
      );
      setDuplicateWarnings([]);
      onSaved(response.client);
    } catch (error) {
      if (isDuplicateWarningError(error)) {
        setDuplicateWarnings(duplicateWarningsFromError(error));
        setSubmitError("Possible duplicate client found. Confirm to save anyway.");
      } else if (isStaleVersionError(error)) {
        setStale(true);
        setSubmitError("This client changed by someone else. Reload the latest data and try again.");
      } else {
        setSubmitError(describeClientApiError(error));
      }
    } finally {
      setPending(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save(false);
  }

  return (
    <form
      onSubmit={handleSubmit}
      aria-label={`Quick edit ${client.brandName}`}
      className="space-y-3 rounded-md border border-border bg-muted/30 p-3"
    >
      {errors.length > 0 ? (
        <div role="alert" className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
          {errors.map((message) => (
            <p key={message}>{message}</p>
          ))}
        </div>
      ) : null}
      {submitError ? (
        <div role="alert" className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-sm text-destructive">
          <p>{submitError}</p>
          {duplicateWarnings.length > 0 ? (
            <div className="space-y-1">
              <ul className="list-disc space-y-0.5 pl-5">
                {duplicateWarnings.map((warning, index) => (
                  <li key={`${warning.type}-${warning.normalizedValue}-${index}`}>
                    {duplicateWarningLabel(warning)}
                  </li>
                ))}
              </ul>
              <Button variant="unstyled" size="none"
                type="button"
                disabled={pending}
                onClick={() => void save(true)}
                className="rounded-md bg-destructive px-3 py-1.5 text-xs font-medium text-white disabled:opacity-60"
              >
                Save anyway with duplicate override
              </Button>
            </div>
          ) : null}
          {stale ? (
            <Button variant="outline" size="none"
              type="button"
              onClick={onReload}
              className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
            >
              Reload latest
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1">
          <label htmlFor={`${prefix}-stage`} className="block text-xs font-medium text-foreground">
            Stage
          </label>
          <NativeSelect
            id={`${prefix}-stage`}
            value={stage}
            disabled={pending}
            onChange={(event) => setStage(event.target.value)}
            className="min-h-9 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {CLIENT_STAGES.map((option) => (
              <option key={option} value={option}>
                {stageLabel(option)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1">
          <label htmlFor={`${prefix}-priority`} className="block text-xs font-medium text-foreground">
            Priority
          </label>
          <NativeSelect
            id={`${prefix}-priority`}
            value={priority}
            disabled={pending}
            onChange={(event) => setPriority(event.target.value)}
            className="min-h-9 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {PRIORITIES.map((option) => (
              <option key={option} value={option}>
                {priorityLabel(option)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1 sm:col-span-2">
          <label htmlFor={`${prefix}-next-action`} className="block text-xs font-medium text-foreground">
            Next action
          </label>
          <Input
            id={`${prefix}-next-action`}
            type="text"
            value={nextAction}
            disabled={pending}
            maxLength={2000}
            onChange={(event) => setNextAction(event.target.value)}
            className="min-h-9 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          {!isOpenStageValue(stage) ? (
            <p className="text-xs text-muted-foreground">
              Next action is optional for closed stages.
            </p>
          ) : null}
        </div>
        <div className="space-y-1 sm:col-span-2">
          <label htmlFor={`${prefix}-next-action-at`} className="block text-xs font-medium text-foreground">
            Next action date ({timeZone})
          </label>
          <Input
            id={`${prefix}-next-action-at`}
            type="datetime-local"
            value={nextActionLocal}
            disabled={pending}
            onChange={(event) => setNextActionLocal(event.target.value)}
            className="min-h-9 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
        {stage === "LOST" ? (
          <>
            <div className="space-y-1">
              <label htmlFor={`${prefix}-lost-reason`} className="block text-xs font-medium text-foreground">
                Lost reason
              </label>
              <NativeSelect
                id={`${prefix}-lost-reason`}
                value={lostReason}
                disabled={pending}
                onChange={(event) => setLostReason(event.target.value)}
                className="min-h-9 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <option value="">
                  {stageChanged ? "Select a reason…" : "Keep current reason"}
                </option>
                {LOST_REASONS.map((option) => (
                  <option key={option} value={option}>
                    {lostReasonLabel(option)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            {lostReason === "OTHER" ? (
              <div className="space-y-1">
                <label htmlFor={`${prefix}-lost-detail`} className="block text-xs font-medium text-foreground">
                  Lost reason details
                </label>
                <Input
                  id={`${prefix}-lost-detail`}
                  type="text"
                  value={lostReasonDetail}
                  disabled={pending}
                  maxLength={2000}
                  onChange={(event) => setLostReasonDetail(event.target.value)}
                  className="min-h-9 w-full rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="none"
          type="submit"
          disabled={pending}
          className="min-h-9 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          {pending ? "Saving…" : "Save quick edit"}
        </Button>
        <Button variant="outline" size="none"
          type="button"
          disabled={pending}
          onClick={onCancel}
          className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
