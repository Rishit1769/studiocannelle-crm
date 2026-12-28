"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { STAGE_DEFAULTS, type General, type StageKey } from "@/lib/workspace-general";
import { Field, Loading, send, Status, useAction, useLive, API } from "./ui";

type Stored = General & { version: number };

export function GeneralSettings() {
  const { data, error } = useLive<Stored>(`${API}/general`);
  // The form keeps the first loaded copy so polling never overwrites typing.
  const [initial, setInitial] = useState<Stored | null>(null);
  if (data && !initial) setInitial(data);
  return (
    <section aria-labelledby="general-heading" className="rounded-lg border border-border bg-card p-5">
      <h2 id="general-heading" className="text-sm font-semibold">Studio and pipeline</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Studio name, what each pipeline stage is called, and how long Trash is kept. Stage rules do not change.
      </p>
      {initial ? <GeneralForm initial={initial} /> : <Loading error={error} />}
    </section>
  );
}

function GeneralForm({ initial }: { initial: Stored }) {
  const [draft, setDraft] = useState(initial);
  const { busy, error, message, run } = useAction();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const { version, ...value } = draft;
      await send("general", "PUT", { ...value, expectedVersion: version });
      // Names are used across the whole shell, so reload to apply them.
      window.location.reload();
    });
  };
  return (
    <form onSubmit={submit} className="mt-4 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Studio name">
          <Input required maxLength={60} value={draft.studioName}
            onChange={(e) => setDraft({ ...draft, studioName: e.target.value })} />
        </Field>
        <Field label="Days kept in Trash (7–365)">
          <Input type="number" required min={7} max={365} value={draft.trashRetentionDays}
            onChange={(e) => setDraft({ ...draft, trashRetentionDays: Number(e.target.value) })} />
        </Field>
      </div>
      <fieldset className="grid gap-3 sm:grid-cols-3">
        <legend className="mb-2 text-sm font-medium">Stage names</legend>
        {(Object.keys(STAGE_DEFAULTS) as StageKey[]).map((stage) => (
          <Field key={stage} label={`Name for “${STAGE_DEFAULTS[stage]}”`}>
            <Input required maxLength={40} value={draft.stageLabels[stage] ?? ""}
              onChange={(e) => setDraft({ ...draft, stageLabels: { ...draft.stageLabels, [stage]: e.target.value } })} />
          </Field>
        ))}
      </fieldset>
      <Status error={error} message={message} />
      <Button type="submit" size="sm" disabled={busy}>{busy ? "Saving…" : "Save studio settings"}</Button>
    </form>
  );
}
