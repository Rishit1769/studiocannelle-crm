"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useState, type FormEvent } from "react";
import {
  CLIENT_STAGES,
  LOST_REASONS,
  PRIORITIES,
  type ServiceKey,
} from "@/lib/validation/clients/constants";
import type { ClientDetail, OwnerSummary } from "@/server/services/clients";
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
  isServiceKey,
  lostReasonLabel,
  parseSocialLinksText,
  priorityLabel,
  safeHttpUrl,
  socialLinksToText,
  stageLabel,
  validateStageSchedule,
} from "./format";
import { ServiceSelector, type ServiceSelection } from "./ServiceSelector";

type OverviewFormState = {
  brandName: string;
  website: string;
  industry: string;
  city: string;
  source: string;
  ownerId: string;
  stage: string;
  priority: string;
  estimatedValue: string;
  currency: string;
  expectedCloseMonth: string;
  nextAction: string;
  nextActionLocal: string;
  lostReason: string;
  lostReasonDetail: string;
  socialLinksText: string;
  services: ServiceSelection[];
};

function initialForm(client: ClientDetail, timeZone: string): OverviewFormState {
  const services: ServiceSelection[] = [];
  for (const service of client.services) {
    if (!isServiceKey(service.key)) continue;
    services.push({
      key: service.key as ServiceKey,
      otherDetail: service.otherDetail,
    });
  }
  return {
    brandName: client.brandName,
    website: client.website ?? "",
    industry: client.industry ?? "",
    city: client.city ?? "",
    source: client.source ?? "",
    ownerId: client.ownerId,
    stage: client.stage,
    priority: client.priority,
    estimatedValue: client.estimatedValue ?? "",
    currency: client.currency,
    expectedCloseMonth: client.expectedCloseMonth ?? "",
    nextAction: client.nextAction ?? "",
    nextActionLocal: formatLocalInputForInstant(client.nextActionAt, timeZone),
    lostReason: client.lostReason ?? "",
    lostReasonDetail: client.lostReasonDetail ?? "",
    socialLinksText: socialLinksToText(client.socialLinks),
    services,
  };
}

const INPUT_CLASS =
  "min-h-9 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LABEL_CLASS = "block text-sm font-medium text-foreground";

export function ClientOverviewForm({
  client,
  members,
  timeZone,
  onSaved,
  onReload,
}: {
  client: ClientDetail;
  members: OwnerSummary[];
  timeZone: string;
  onSaved: (client: ClientDetail) => void;
  onReload: () => void;
}) {
  const [form, setForm] = useState<OverviewFormState>(() => initialForm(client, timeZone));
  const [errors, setErrors] = useState<string[]>([]);
  const [submitError, setSubmitError] = useState("");
  const [stale, setStale] = useState(false);
  const [duplicateWarnings, setDuplicateWarnings] = useState<DuplicateWarningView[]>([]);
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false);
  const [pending, setPending] = useState(false);

  const ownerOptions = [...members];
  if (!ownerOptions.some((member) => member.id === client.ownerId)) {
    ownerOptions.push(client.owner);
  }
  ownerOptions.sort((a, b) => a.name.localeCompare(b.name));

  function update<K extends keyof OverviewFormState>(key: K, value: OverviewFormState[K]) {
    setForm((current) => ({ ...current, [key]: value }));
  }

  function validate(): string[] {
    const found: string[] = [];
    if (!form.brandName.trim()) found.push("Brand name is required.");
    if (form.website.trim() && !safeHttpUrl(form.website.trim())) {
      found.push("Website must be an http(s) URL.");
    }
    if (form.socialLinksText.trim()) {
      const social = parseSocialLinksText(form.socialLinksText);
      if (social.error) found.push(social.error);
    }
    if (!form.ownerId.trim()) {
      found.push("Owner is required.");
    } else if (members.length > 0 && !members.some((member) => member.id === form.ownerId)) {
      found.push("Owner must be an active member.");
    }
    if (
      form.estimatedValue.trim() &&
      !/^\d{1,15}(\.\d{1,4})?$/.test(form.estimatedValue.trim())
    ) {
      found.push("Estimated value must be a non-negative decimal with up to 4 decimal places.");
    }
    if (form.currency.trim() && !/^[A-Za-z]{3}$/.test(form.currency.trim())) {
      found.push("Currency must be a 3-letter code.");
    }
    if (
      form.expectedCloseMonth.trim() &&
      !/^\d{4}-(0[1-9]|1[0-2])$/.test(form.expectedCloseMonth.trim())
    ) {
      found.push("Expected close month must use YYYY-MM.");
    }
    const other = form.services.find((entry) => entry.key === "other");
    if (other && !(other.otherDetail ?? "").trim()) {
      found.push("Other service detail is required when Other is selected.");
    }
    const schedule = validateStageSchedule({
      stage: form.stage,
      nextAction: form.nextAction,
      nextActionAtLocal: form.nextActionLocal,
      lostReason: form.lostReason,
      lostReasonDetail: form.lostReasonDetail,
      timeZone,
    });
    found.push(...schedule.errors);
    return [...new Set(found)];
  }

  async function save(confirmDuplicate: boolean) {
    const found = validate();
    if (found.length > 0) {
      setErrors(found);
      return;
    }
    setErrors([]);
    setSubmitError("");
    setStale(false);
    setPending(true);
    try {
      const schedule = validateStageSchedule({
        stage: form.stage,
        nextAction: form.nextAction,
        nextActionAtLocal: form.nextActionLocal,
        lostReason: form.lostReason,
        lostReasonDetail: form.lostReasonDetail,
        timeZone,
      });
      const social = form.socialLinksText.trim()
        ? parseSocialLinksText(form.socialLinksText)
        : { links: [], error: null };
      const payload: Record<string, unknown> = {
        expectedVersion: client.version,
        brandName: form.brandName.trim(),
        website: form.website.trim() || null,
        socialLinks: social.links,
        industry: form.industry.trim() || null,
        city: form.city.trim() || null,
        source: form.source.trim() || null,
        ownerId: form.ownerId,
        stage: form.stage,
        priority: form.priority,
        estimatedValue: form.estimatedValue.trim() || null,
        currency: form.currency.trim().toUpperCase() || "INR",
        expectedCloseMonth: form.expectedCloseMonth.trim() || null,
        nextAction: form.nextAction.trim() || null,
        nextActionAt: schedule.nextActionAtIso,
        services: form.services.map((entry) =>
          entry.key === "other"
            ? { key: "other" as const, otherDetail: (entry.otherDetail ?? "").trim() }
            : { key: entry.key },
        ),
      };
      if (form.stage === "LOST") {
        payload.lostReason = form.lostReason;
        payload.lostReasonDetail = form.lostReasonDetail.trim() || null;
      }
      if (confirmDuplicate) payload.confirmDuplicate = true;

      const response = await clientSend<{ client: ClientDetail }>(
        `/api/clients/${encodeURIComponent(client.id)}`,
        "PATCH",
        payload,
      );
      setDuplicateWarnings([]);
      setDuplicateConfirmed(false);
      onSaved(response.client);
    } catch (error) {
      if (isDuplicateWarningError(error)) {
        setDuplicateWarnings(duplicateWarningsFromError(error));
        setDuplicateConfirmed(false);
        setSubmitError("Possible duplicate client found. Review the matches and confirm to save anyway.");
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
    <section
      aria-labelledby="overview-details-heading"
      className="space-y-4 rounded-lg border border-border bg-card p-4 sm:p-5"
    >
      <h2 id="overview-details-heading" className="text-lg font-semibold tracking-tight text-foreground">
        Client details
      </h2>

      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        {errors.length > 0 ? (
          <div
            role="alert"
            className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            {errors.map((message) => (
              <p key={message}>{message}</p>
            ))}
          </div>
        ) : null}

        {submitError ? (
          <div
            role="alert"
            className="space-y-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
          >
            <p>{submitError}</p>
            {duplicateWarnings.length > 0 ? (
              <div className="space-y-2 text-foreground">
                <ul className="list-disc space-y-1 pl-5 text-sm">
                  {duplicateWarnings.map((warning, index) => (
                    <li key={`${warning.type}-${warning.normalizedValue}-${index}`}>
                      {duplicateWarningLabel(warning)}
                    </li>
                  ))}
                </ul>
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={duplicateConfirmed}
                    onChange={(event) => setDuplicateConfirmed(event.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-border"
                  />
                  I understand this brand may duplicate an existing client and want to save anyway.
                </label>
                <Button variant="unstyled" size="none"
                  type="button"
                  disabled={pending || !duplicateConfirmed}
                  onClick={() => void save(true)}
                  className="min-h-9 rounded-md bg-destructive px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
                >
                  Confirm duplicate override and save
                </Button>
              </div>
            ) : null}
            {stale ? (
              <Button variant="outline" size="none"
                type="button"
                onClick={onReload}
                className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
              >
                Reload latest
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <label htmlFor="overview-brand" className={LABEL_CLASS}>
              Brand name
            </label>
            <Input
              id="overview-brand"
              type="text"
              required
              value={form.brandName}
              maxLength={200}
              disabled={pending}
              onChange={(event) => update("brandName", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-owner" className={LABEL_CLASS}>
              Owner
            </label>
            <NativeSelect
              id="overview-owner"
              value={form.ownerId}
              disabled={pending}
              onChange={(event) => update("ownerId", event.target.value)}
              className={INPUT_CLASS}
            >
              {ownerOptions.map((member) => (
                <option key={member.id} value={member.id}>
                  {member.name}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-stage" className={LABEL_CLASS}>
              Stage
            </label>
            <NativeSelect
              id="overview-stage"
              value={form.stage}
              disabled={pending}
              onChange={(event) => update("stage", event.target.value)}
              className={INPUT_CLASS}
            >
              {CLIENT_STAGES.map((stage) => (
                <option key={stage} value={stage}>
                  {stageLabel(stage)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-priority" className={LABEL_CLASS}>
              Priority
            </label>
            <NativeSelect
              id="overview-priority"
              value={form.priority}
              disabled={pending}
              onChange={(event) => update("priority", event.target.value)}
              className={INPUT_CLASS}
            >
              {PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {priorityLabel(priority)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-next-action" className={LABEL_CLASS}>
              Next action
            </label>
            <Input
              id="overview-next-action"
              type="text"
              value={form.nextAction}
              maxLength={2000}
              disabled={pending}
              onChange={(event) => update("nextAction", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label htmlFor="overview-next-action-at" className={LABEL_CLASS}>
              Next action date ({timeZone})
            </label>
            <Input
              id="overview-next-action-at"
              type="datetime-local"
              value={form.nextActionLocal}
              disabled={pending}
              onChange={(event) => update("nextActionLocal", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          {form.stage === "LOST" ? (
            <>
              <div className="space-y-1">
                <label htmlFor="overview-lost-reason" className={LABEL_CLASS}>
                  Lost reason
                </label>
                <NativeSelect
                  id="overview-lost-reason"
                  value={form.lostReason}
                  disabled={pending}
                  onChange={(event) => update("lostReason", event.target.value)}
                  className={INPUT_CLASS}
                >
                  <option value="">Select a reason…</option>
                  {LOST_REASONS.map((reason) => (
                    <option key={reason} value={reason}>
                      {lostReasonLabel(reason)}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-1">
                <label htmlFor="overview-lost-detail" className={LABEL_CLASS}>
                  Lost reason details{form.lostReason === "OTHER" ? "" : " (optional)"}
                </label>
                <Input
                  id="overview-lost-detail"
                  type="text"
                  value={form.lostReasonDetail}
                  maxLength={2000}
                  disabled={pending}
                  onChange={(event) => update("lostReasonDetail", event.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
            </>
          ) : null}
        </div>

        <ServiceSelector
          selected={form.services}
          onChange={(next) => update("services", next)}
          disabled={pending}
          idPrefix="overview-service"
        />

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label htmlFor="overview-website" className={LABEL_CLASS}>
              Website
            </label>
            <Input
              id="overview-website"
              type="url"
              value={form.website}
              maxLength={500}
              disabled={pending}
              onChange={(event) => update("website", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-industry" className={LABEL_CLASS}>
              Industry
            </label>
            <Input
              id="overview-industry"
              type="text"
              value={form.industry}
              maxLength={120}
              disabled={pending}
              onChange={(event) => update("industry", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-city" className={LABEL_CLASS}>
              City
            </label>
            <Input
              id="overview-city"
              type="text"
              value={form.city}
              maxLength={120}
              disabled={pending}
              onChange={(event) => update("city", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-source" className={LABEL_CLASS}>
              Lead source
            </label>
            <Input
              id="overview-source"
              type="text"
              value={form.source}
              maxLength={120}
              disabled={pending}
              onChange={(event) => update("source", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-estimated-value" className={LABEL_CLASS}>
              Estimated value
            </label>
            <Input
              id="overview-estimated-value"
              type="text"
              inputMode="decimal"
              value={form.estimatedValue}
              disabled={pending}
              onChange={(event) => update("estimatedValue", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-currency" className={LABEL_CLASS}>
              Currency
            </label>
            <Input
              id="overview-currency"
              type="text"
              maxLength={3}
              value={form.currency}
              disabled={pending}
              onChange={(event) => update("currency", event.target.value.toUpperCase())}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor="overview-expected-close" className={LABEL_CLASS}>
              Expected close month
            </label>
            <Input
              id="overview-expected-close"
              type="month"
              value={form.expectedCloseMonth}
              disabled={pending}
              onChange={(event) => update("expectedCloseMonth", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label htmlFor="overview-social-links" className={LABEL_CLASS}>
              Social links (one per line: Label | https://url)
            </label>
            <Textarea
              id="overview-social-links"
              rows={2}
              value={form.socialLinksText}
              disabled={pending}
              onChange={(event) => update("socialLinksText", event.target.value)}
              className={INPUT_CLASS}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="none"
            type="submit"
            disabled={pending}
            className="min-h-9 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            {pending ? "Saving…" : "Save changes"}
          </Button>
          <Button variant="outline" size="none"
            type="button"
            disabled={pending}
            onClick={() => {
              setForm(initialForm(client, timeZone));
              setErrors([]);
              setSubmitError("");
              setStale(false);
              setDuplicateWarnings([]);
              setDuplicateConfirmed(false);
            }}
            className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            Reset changes
          </Button>
        </div>
      </form>
    </section>
  );
}
