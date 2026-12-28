"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  CLIENT_STAGES,
  LOST_REASONS,
  PRIORITIES,
  type ServiceKey,
} from "@/lib/validation/clients/constants";
import type { ClientDetail, OwnerSummary } from "@/server/services/clients";
import {
  clientGet,
  clientSend,
  describeClientApiError,
  duplicateWarningLabel,
  duplicateWarningsFromError,
  isDuplicateWarningError,
  type DuplicateWarningView,
} from "./api";
import {
  clientDraftKey,
  readSessionValue,
  removeSessionValue,
  writeSessionValue,
} from "./draft";
import {
  DEFAULT_PRIORITY,
  isServiceKey,
  isValidLostReason,
  lostReasonLabel,
  parseSocialLinksText,
  priorityLabel,
  resolveTimeZone,
  safeHttpUrl,
  stageLabel,
  validateStageSchedule,
} from "./format";
import { ServiceSelector } from "./ServiceSelector";

type LeadFormState = {
  brandName: string;
  contactName: string;
  contactTitle: string;
  contactPhone: string;
  contactEmail: string;
  services: ServiceKey[];
  otherServiceDetail: string;
  ownerId: string;
  priority: string;
  stage: string;
  nextAction: string;
  nextActionLocal: string;
  lostReason: string;
  lostReasonDetail: string;
  website: string;
  industry: string;
  city: string;
  source: string;
  estimatedValue: string;
  currency: string;
  expectedCloseMonth: string;
  socialLinksText: string;
};

const DEFAULT_FORM: LeadFormState = {
  brandName: "",
  contactName: "",
  contactTitle: "",
  contactPhone: "",
  contactEmail: "",
  services: [],
  otherServiceDetail: "",
  ownerId: "",
  priority: DEFAULT_PRIORITY,
  stage: "NEW",
  nextAction: "",
  nextActionLocal: "",
  lostReason: "",
  lostReasonDetail: "",
  website: "",
  industry: "",
  city: "",
  source: "",
  estimatedValue: "",
  currency: "INR",
  expectedCloseMonth: "",
  socialLinksText: "",
};

function pickString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

function normalizeForm(raw: unknown, defaultOwnerId: string | null): LeadFormState {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_FORM, ownerId: defaultOwnerId ?? "" };
  }
  const record = raw as Record<string, unknown>;
  const rawServices = Array.isArray(record.services) ? record.services : [];
  const services = rawServices.filter(
    (key): key is ServiceKey => typeof key === "string" && isServiceKey(key),
  );
  const rawStage = pickString(record.stage, DEFAULT_FORM.stage);
  const rawPriority = pickString(record.priority, DEFAULT_FORM.priority);
  const rawLost = pickString(record.lostReason, "");
  return {
    brandName: pickString(record.brandName, DEFAULT_FORM.brandName),
    contactName: pickString(record.contactName, ""),
    contactTitle: pickString(record.contactTitle, ""),
    contactPhone: pickString(record.contactPhone, ""),
    contactEmail: pickString(record.contactEmail, ""),
    services,
    otherServiceDetail: pickString(record.otherServiceDetail, ""),
    ownerId: pickString(record.ownerId, "") || defaultOwnerId || "",
    priority: (PRIORITIES as readonly string[]).includes(rawPriority)
      ? rawPriority
      : DEFAULT_FORM.priority,
    stage: (CLIENT_STAGES as readonly string[]).includes(rawStage)
      ? rawStage
      : DEFAULT_FORM.stage,
    nextAction: pickString(record.nextAction, ""),
    nextActionLocal: pickString(record.nextActionLocal, ""),
    lostReason: isValidLostReason(rawLost) ? rawLost : "",
    lostReasonDetail: pickString(record.lostReasonDetail, ""),
    website: pickString(record.website, ""),
    industry: pickString(record.industry, ""),
    city: pickString(record.city, ""),
    source: pickString(record.source, ""),
    estimatedValue: pickString(record.estimatedValue, ""),
    currency: pickString(record.currency, "INR") || "INR",
    expectedCloseMonth: pickString(record.expectedCloseMonth, ""),
    socialLinksText: pickString(record.socialLinksText, ""),
  };
}

function hasMeaningfulContent(form: LeadFormState): boolean {
  return Boolean(
    form.brandName.trim() ||
      form.contactName.trim() ||
      form.contactTitle.trim() ||
      form.contactPhone.trim() ||
      form.contactEmail.trim() ||
      form.services.length > 0 ||
      form.otherServiceDetail.trim() ||
      form.nextAction.trim() ||
      form.nextActionLocal.trim() ||
      form.lostReason ||
      form.lostReasonDetail.trim() ||
      form.website.trim() ||
      form.industry.trim() ||
      form.city.trim() ||
      form.source.trim() ||
      form.estimatedValue.trim() ||
      form.expectedCloseMonth.trim() ||
      form.socialLinksText.trim(),
  );
}

function validateLeadForm(
  form: LeadFormState,
  timeZone: string,
  members: OwnerSummary[],
): string[] {
  const errors: string[] = [];
  if (!form.brandName.trim()) errors.push("Brand name is required.");
  const contactDetailProvided = Boolean(
    form.contactTitle.trim() || form.contactPhone.trim() || form.contactEmail.trim(),
  );
  if (contactDetailProvided && !form.contactName.trim()) {
    errors.push("Contact name is required when contact details are provided.");
  }
  if (form.contactEmail.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contactEmail.trim())) {
    errors.push("Enter a valid contact email address.");
  }
  if (form.contactPhone.trim()) {
    const digits = form.contactPhone.replace(/\D/g, "");
    if (digits.length < 6 || digits.length > 20) {
      errors.push("Enter a valid contact phone number.");
    }
  }
  if (!form.ownerId.trim()) {
    errors.push(
      members.length === 0
        ? "No active owner is available. Ask an administrator to activate a member."
        : "Owner is required. Select an active owner.",
    );
  } else if (!members.some((member) => member.id === form.ownerId)) {
    errors.push("Owner must be an active member.");
  }
  if (form.services.includes("other") && !form.otherServiceDetail.trim()) {
    errors.push("Other service detail is required when Other is selected.");
  }
  if (form.website.trim() && !safeHttpUrl(form.website.trim())) {
    errors.push("Website must be an http(s) URL.");
  }
  if (form.socialLinksText.trim()) {
    const social = parseSocialLinksText(form.socialLinksText);
    if (social.error) errors.push(social.error);
  }
  if (form.estimatedValue.trim() && !/^\d{1,15}(\.\d{1,4})?$/.test(form.estimatedValue.trim())) {
    errors.push("Estimated value must be a non-negative decimal with up to 4 decimal places.");
  }
  if (form.currency.trim() && !/^[A-Za-z]{3}$/.test(form.currency.trim())) {
    errors.push("Currency must be a 3-letter code.");
  }
  if (
    form.expectedCloseMonth.trim() &&
    !/^\d{4}-(0[1-9]|1[0-2])$/.test(form.expectedCloseMonth.trim())
  ) {
    errors.push("Expected close month must use YYYY-MM.");
  }

  const schedule = validateStageSchedule({
    stage: form.stage,
    nextAction: form.nextAction,
    nextActionAtLocal: form.nextActionLocal,
    lostReason: form.lostReason,
    lostReasonDetail: form.lostReasonDetail,
    timeZone,
  });
  errors.push(...schedule.errors);
  return [...new Set(errors)];
}

function buildLeadPayload(
  form: LeadFormState,
  timeZone: string,
  confirmDuplicate: boolean,
): Record<string, unknown> {
  const schedule = validateStageSchedule({
    stage: form.stage,
    nextAction: form.nextAction,
    nextActionAtLocal: form.nextActionLocal,
    lostReason: form.lostReason,
    lostReasonDetail: form.lostReasonDetail,
    timeZone,
  });
  const payload: Record<string, unknown> = {
    brandName: form.brandName.trim(),
    ownerId: form.ownerId,
    stage: form.stage,
    priority: form.priority,
    nextAction: form.nextAction.trim() || null,
    nextActionAt: schedule.nextActionAtIso,
  };
  if (form.contactName.trim()) {
    payload.contacts = [
      {
        name: form.contactName.trim(),
        isPrimary: true,
        ...(form.contactTitle.trim() ? { title: form.contactTitle.trim() } : {}),
        ...(form.contactPhone.trim() ? { phone: form.contactPhone.trim() } : {}),
        ...(form.contactEmail.trim() ? { email: form.contactEmail.trim() } : {}),
      },
    ];
  }
  if (form.services.length > 0) {
    payload.services = form.services.map((key) =>
      key === "other"
        ? { key: "other" as const, otherDetail: form.otherServiceDetail.trim() }
        : { key },
    );
  }
  if (form.website.trim()) payload.website = form.website.trim();
  if (form.industry.trim()) payload.industry = form.industry.trim();
  if (form.city.trim()) payload.city = form.city.trim();
  if (form.source.trim()) payload.source = form.source.trim();
  if (form.estimatedValue.trim()) payload.estimatedValue = form.estimatedValue.trim();
  if (form.currency.trim()) payload.currency = form.currency.trim().toUpperCase();
  if (form.expectedCloseMonth.trim()) {
    payload.expectedCloseMonth = form.expectedCloseMonth.trim();
  }
  if (form.socialLinksText.trim()) {
    const social = parseSocialLinksText(form.socialLinksText);
    if (social.links.length > 0) payload.socialLinks = social.links;
  }
  if (form.stage === "LOST") {
    payload.lostReason = form.lostReason;
    payload.lostReasonDetail = form.lostReasonDetail.trim() || null;
  }
  if (confirmDuplicate) payload.confirmDuplicate = true;
  return payload;
}

const INPUT_CLASS =
  "min-h-9 w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const LABEL_CLASS = "block text-sm font-medium text-foreground";

export function NewClientForm() {
  const router = useRouter();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [hydrated, setHydrated] = useState(false);
  const [userId, setUserId] = useState("");
  const [timeZone, setTimeZone] = useState("Asia/Kolkata");
  const [members, setMembers] = useState<OwnerSummary[]>([]);
  const [defaultOwnerId, setDefaultOwnerId] = useState<string | null>(null);
  const [form, setForm] = useState<LeadFormState>(DEFAULT_FORM);
  const [draftRestored, setDraftRestored] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);
  const [submitError, setSubmitError] = useState("");
  const [duplicateWarnings, setDuplicateWarnings] = useState<DuplicateWarningView[]>([]);
  const [duplicateConfirmed, setDuplicateConfirmed] = useState(false);
  const suppressSaveRef = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    try {
      const [settingsRes, membersRes] = await Promise.all([
        clientGet<{ user: { id: string; timezone: string } }>("/api/settings"),
        clientGet<{ members: OwnerSummary[]; defaultOwnerId: string | null }>(
          "/api/clients/members",
        ),
      ]);
      const resolvedZone = resolveTimeZone(settingsRes.user?.timezone);
      const activeMembers = Array.isArray(membersRes.members) ? membersRes.members : [];
      const defaultOwner = membersRes.defaultOwnerId ?? null;
      setUserId(settingsRes.user.id);
      setTimeZone(resolvedZone);
      setMembers(activeMembers);
      setDefaultOwnerId(defaultOwner);

      const draftKey = clientDraftKey("lead-draft-v1", settingsRes.user.id);
      const draft = readSessionValue<{ form?: unknown }>(draftKey);
      if (draft?.form) {
        const restored = normalizeForm(draft.form, defaultOwner);
        suppressSaveRef.current = false;
        setForm(restored);
        setDraftRestored(hasMeaningfulContent(restored));
      } else {
        setForm({ ...DEFAULT_FORM, ownerId: defaultOwner ?? "" });
      }
      setHydrated(true);
    } catch (error) {
      setLoadError(describeClientApiError(error));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void load();
    }, 0);
    return () => window.clearTimeout(handle);
  }, [load]);

  useEffect(() => {
    if (!hydrated || !userId || suppressSaveRef.current) return;
    const handle = window.setTimeout(() => {
      if (suppressSaveRef.current) return;
      const key = clientDraftKey("lead-draft-v1", userId);
      if (hasMeaningfulContent(form)) {
        writeSessionValue(key, { version: 1, savedAt: new Date().toISOString(), form });
      } else {
        removeSessionValue(key);
      }
    }, 250);
    return () => window.clearTimeout(handle);
  }, [form, hydrated, userId]);

  function handleDiscardDraft() {
    if (userId) removeSessionValue(clientDraftKey("lead-draft-v1", userId));
    setForm({ ...DEFAULT_FORM, ownerId: defaultOwnerId ?? "" });
    setDraftRestored(false);
    setFieldErrors([]);
    setSubmitError("");
    setDuplicateWarnings([]);
    setDuplicateConfirmed(false);
  }

  async function submit(confirmDuplicate: boolean) {
    if (!userId) return;
    setSubmitting(true);
    setSubmitError("");
    setFieldErrors([]);
    try {
      const payload = buildLeadPayload(form, timeZone, confirmDuplicate);
      const response = await clientSend<{ client: ClientDetail }>(
        "/api/clients",
        "POST",
        payload,
      );
      suppressSaveRef.current = true;
      removeSessionValue(clientDraftKey("lead-draft-v1", userId));
      router.push(`/clients/${response.client.id}`);
      router.refresh();
    } catch (error) {
      if (isDuplicateWarningError(error)) {
        setDuplicateWarnings(duplicateWarningsFromError(error));
        setDuplicateConfirmed(false);
        setSubmitError("Possible duplicate client found. Review the matches and confirm to save anyway.");
      } else {
        setSubmitError(describeClientApiError(error));
      }
      setSubmitting(false);
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const errors = validateLeadForm(form, timeZone, members);
    if (errors.length > 0) {
      setFieldErrors(errors);
      setSubmitError("");
      return;
    }
    setFieldErrors([]);
    setDuplicateWarnings([]);
    setDuplicateConfirmed(false);
    void submit(false);
  }

  const servicesSelection = form.services.map((key) => ({
    key,
    otherDetail: key === "other" ? form.otherServiceDetail : null,
  }));

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <Link
          href="/clients"
          className="text-sm font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          ← Back to clients
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">New lead</h1>
        <p className="text-sm text-muted-foreground">
          Quick-add a lead on any device. Dates use your selected time zone.
        </p>
      </div>

      {loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading lead form…
        </p>
      ) : null}

      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
        >
          <span>{loadError}</span>
          <Button variant="outline" size="none"
            type="button"
            onClick={() => void load()}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
          >
            Retry
          </Button>
        </div>
      ) : null}

      {hydrated && !loadError ? (
        <form
          onSubmit={handleSubmit}
          noValidate
          className="space-y-6 rounded-lg border border-border bg-card p-4 sm:p-5"
        >
          {draftRestored ? (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-accent/40 bg-accent-soft p-3 text-sm text-foreground"
            >
              <span>Unsaved draft restored from this browser session.</span>
              <Button variant="outline" size="none"
                type="button"
                onClick={handleDiscardDraft}
                className="min-h-9 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
              >
                Discard draft
              </Button>
            </div>
          ) : null}

          {fieldErrors.length > 0 ? (
            <div
              role="alert"
              className="space-y-1 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive"
            >
              {fieldErrors.map((message) => (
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
                    I understand this may duplicate an existing client and want to save anyway.
                  </label>
                  <Button variant="unstyled" size="none"
                    type="button"
                    disabled={submitting || !duplicateConfirmed}
                    onClick={() => void submit(true)}
                    className="min-h-9 rounded-md bg-destructive px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
                  >
                    {submitting ? "Saving…" : "Confirm duplicate override and save"}
                  </Button>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-2">
            <label htmlFor="client-brand" className={LABEL_CLASS}>
              Brand name
            </label>
            <Input
              id="client-brand"
              type="text"
              required
              autoComplete="organization"
              value={form.brandName}
              maxLength={200}
              onChange={(event) => setForm((current) => ({ ...current, brandName: event.target.value }))}
              className={INPUT_CLASS}
            />
          </div>

          <fieldset className="space-y-3">
            <legend className="text-base font-semibold text-foreground">Primary contact</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="client-contact-name" className={LABEL_CLASS}>
                  Contact name
                </label>
                <Input
                  id="client-contact-name"
                  type="text"
                  autoComplete="name"
                  value={form.contactName}
                  maxLength={200}
                  onChange={(event) => setForm((current) => ({ ...current, contactName: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-contact-title" className={LABEL_CLASS}>
                  Contact title (optional)
                </label>
                <Input
                  id="client-contact-title"
                  type="text"
                  value={form.contactTitle}
                  maxLength={120}
                  onChange={(event) => setForm((current) => ({ ...current, contactTitle: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-contact-phone" className={LABEL_CLASS}>
                  Contact phone
                </label>
                <Input
                  id="client-contact-phone"
                  type="tel"
                  inputMode="tel"
                  autoComplete="tel"
                  value={form.contactPhone}
                  maxLength={40}
                  onChange={(event) => setForm((current) => ({ ...current, contactPhone: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-contact-email" className={LABEL_CLASS}>
                  Contact email
                </label>
                <Input
                  id="client-contact-email"
                  type="email"
                  inputMode="email"
                  autoComplete="email"
                  value={form.contactEmail}
                  maxLength={320}
                  onChange={(event) => setForm((current) => ({ ...current, contactEmail: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
            </div>
          </fieldset>

          <ServiceSelector
            selected={servicesSelection}
            onChange={(next) =>
              setForm((current) => ({
                ...current,
                services: next.map((entry) => entry.key),
                otherServiceDetail:
                  next.find((entry) => entry.key === "other")?.otherDetail ?? "",
              }))
            }
            disabled={submitting}
            idPrefix="new-client-service"
          />

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="client-owner" className={LABEL_CLASS}>
                Owner
              </label>
              <NativeSelect
                id="client-owner"
                required
                value={form.ownerId}
                onChange={(event) => setForm((current) => ({ ...current, ownerId: event.target.value }))}
                className={INPUT_CLASS}
              >
                <option value="">
                  {defaultOwnerId ? "Select an active owner…" : "Select an active owner…"}
                </option>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                    {member.id === defaultOwnerId ? " (default)" : ""}
                  </option>
                ))}
              </NativeSelect>
              {!defaultOwnerId && members.length > 0 ? (
                <p className="text-xs text-muted-foreground">
                  Navleen is not an active member, so choose an active owner explicitly.
                </p>
              ) : null}
            </div>
            <div className="space-y-1">
              <label htmlFor="client-priority" className={LABEL_CLASS}>
                Priority
              </label>
              <NativeSelect
                id="client-priority"
                value={form.priority}
                onChange={(event) => setForm((current) => ({ ...current, priority: event.target.value }))}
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
              <label htmlFor="client-stage" className={LABEL_CLASS}>
                Stage
              </label>
              <NativeSelect
                id="client-stage"
                value={form.stage}
                onChange={(event) => setForm((current) => ({ ...current, stage: event.target.value }))}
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
              <label htmlFor="client-next-action" className={LABEL_CLASS}>
                Next action
              </label>
              <Input
                id="client-next-action"
                type="text"
                value={form.nextAction}
                maxLength={2000}
                onChange={(event) => setForm((current) => ({ ...current, nextAction: event.target.value }))}
                className={INPUT_CLASS}
              />
            </div>
            <div className="space-y-1 sm:col-span-2">
              <label htmlFor="client-next-action-at" className={LABEL_CLASS}>
                Next action date ({timeZone})
              </label>
              <Input
                id="client-next-action-at"
                type="datetime-local"
                value={form.nextActionLocal}
                onChange={(event) => setForm((current) => ({ ...current, nextActionLocal: event.target.value }))}
                className={INPUT_CLASS}
              />
              <p className="text-xs text-muted-foreground">
                No date is pre-filled. Open stages require a specific action and date.
              </p>
            </div>
            {form.stage === "LOST" ? (
              <>
                <div className="space-y-1">
                  <label htmlFor="client-lost-reason" className={LABEL_CLASS}>
                    Lost reason
                  </label>
                  <NativeSelect
                    id="client-lost-reason"
                    value={form.lostReason}
                    onChange={(event) => setForm((current) => ({ ...current, lostReason: event.target.value }))}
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
                {form.lostReason === "OTHER" ? (
                  <div className="space-y-1">
                    <label htmlFor="client-lost-detail" className={LABEL_CLASS}>
                      Lost reason details
                    </label>
                    <Input
                      id="client-lost-detail"
                      type="text"
                      value={form.lostReasonDetail}
                      maxLength={2000}
                      onChange={(event) => setForm((current) => ({ ...current, lostReasonDetail: event.target.value }))}
                      className={INPUT_CLASS}
                    />
                  </div>
                ) : null}
              </>
            ) : null}
          </div>

          <details className="rounded-md border border-border p-3">
            <summary className="cursor-pointer text-sm font-medium text-foreground">
              Business details (optional)
            </summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="client-website" className={LABEL_CLASS}>
                  Website
                </label>
                <Input
                  id="client-website"
                  type="url"
                  value={form.website}
                  maxLength={500}
                  placeholder="https://example.com"
                  onChange={(event) => setForm((current) => ({ ...current, website: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-industry" className={LABEL_CLASS}>
                  Industry
                </label>
                <Input
                  id="client-industry"
                  type="text"
                  value={form.industry}
                  maxLength={120}
                  onChange={(event) => setForm((current) => ({ ...current, industry: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-city" className={LABEL_CLASS}>
                  City
                </label>
                <Input
                  id="client-city"
                  type="text"
                  value={form.city}
                  maxLength={120}
                  onChange={(event) => setForm((current) => ({ ...current, city: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-source" className={LABEL_CLASS}>
                  Lead source
                </label>
                <Input
                  id="client-source"
                  type="text"
                  value={form.source}
                  maxLength={120}
                  onChange={(event) => setForm((current) => ({ ...current, source: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-estimated-value" className={LABEL_CLASS}>
                  Estimated value
                </label>
                <Input
                  id="client-estimated-value"
                  type="text"
                  inputMode="decimal"
                  value={form.estimatedValue}
                  onChange={(event) => setForm((current) => ({ ...current, estimatedValue: event.target.value }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-currency" className={LABEL_CLASS}>
                  Currency
                </label>
                <Input
                  id="client-currency"
                  type="text"
                  maxLength={3}
                  value={form.currency}
                  onChange={(event) => setForm((current) => ({ ...current, currency: event.target.value.toUpperCase() }))}
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="client-expected-close" className={LABEL_CLASS}>
                  Expected close month
                </label>
                <Input
                  id="client-expected-close"
                  type="month"
                  value={form.expectedCloseMonth}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, expectedCloseMonth: event.target.value }))
                  }
                  className={INPUT_CLASS}
                />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <label htmlFor="client-social-links" className={LABEL_CLASS}>
                  Social links (one per line: Label | https://url)
                </label>
                <Textarea
                  id="client-social-links"
                  rows={2}
                  value={form.socialLinksText}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, socialLinksText: event.target.value }))
                  }
                  className={INPUT_CLASS}
                />
              </div>
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-3">
            <Button size="none"
              type="submit"
              disabled={submitting}
              className="min-h-10 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              {submitting ? "Saving lead…" : "Save lead"}
            </Button>
            <Link
              href="/clients"
              className="inline-flex min-h-10 items-center rounded-md border border-border bg-background px-4 py-2 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Cancel
            </Link>
            {hasMeaningfulContent(form) ? (
              <Button variant="unstyled" size="none"
                type="button"
                onClick={handleDiscardDraft}
                className="text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Discard draft
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">
            Drafts stay in this browser session only and are cleared on sign-out or after the lead
            is saved.
          </p>
        </form>
      ) : null}
    </div>
  );
}
