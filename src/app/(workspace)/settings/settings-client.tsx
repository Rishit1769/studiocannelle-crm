"use client";

import { useMemo, useState, type FormEvent } from "react";
import type { WorkspaceSettingsView } from "@/server/services/workspace";

const STATE_LABELS: Record<string, string> = {
  ACTIVE: "Active",
  PENDING: "Pending activation",
  INACTIVE: "Inactive",
};

function timezoneOptions(current: string): string[] {
  const values = new Set<string>(["UTC", "Asia/Kolkata", current]);
  try {
    const supported = Intl.supportedValuesOf("timeZone");
    for (const zone of supported) values.add(zone);
  } catch {
    // Older runtimes may not expose the enumeration; the current value and
    // server-side validation remain authoritative.
  }
  return [...values].filter(Boolean).sort((a, b) => a.localeCompare(b));
}

export function SettingsClient({ initial }: { initial: WorkspaceSettingsView }) {
  const [user, setUser] = useState(initial.user);
  const [timezoneDraft, setTimezoneDraft] = useState(initial.user.timezone);
  const [timezonePending, setTimezonePending] = useState(false);
  const [timezoneMessage, setTimezoneMessage] = useState("");
  const [timezoneError, setTimezoneError] = useState("");

  const [workspace, setWorkspace] = useState(initial.workspace);
  const [scriptDraft, setScriptDraft] = useState(initial.workspace.introCallScript);
  const [checklistDraft, setChecklistDraft] = useState(
    initial.workspace.discoveryChecklist.join("\n"),
  );
  const [workspacePending, setWorkspacePending] = useState(false);
  const [workspaceMessage, setWorkspaceMessage] = useState("");
  const [workspaceError, setWorkspaceError] = useState("");
  const [workspaceStale, setWorkspaceStale] = useState(false);

  const zones = useMemo(() => timezoneOptions(user.timezone), [user.timezone]);

  async function handleTimezoneSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setTimezonePending(true);
    setTimezoneMessage("");
    setTimezoneError("");
    try {
      const response = await fetch("/api/settings/timezone", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ timezone: timezoneDraft, expectedVersion: user.version }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: unknown;
        timezone?: string;
        version?: number;
        changed?: boolean;
      };
      if (!response.ok || typeof data.timezone !== "string" || typeof data.version !== "number") {
        setTimezoneError(
          typeof data.error === "string"
            ? data.error
            : "Unable to save your time zone. Please try again.",
        );
        return;
      }
      setUser((current) => ({
        ...current,
        timezone: data.timezone as string,
        version: data.version as number,
      }));
      setTimezoneDraft(data.timezone);
      setTimezoneMessage(data.changed ? "Time zone saved." : "Time zone is unchanged.");
    } catch {
      setTimezoneError("Unable to save your time zone right now.");
    } finally {
      setTimezonePending(false);
    }
  }

  async function handleWorkspaceSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setWorkspaceMessage("");
    setWorkspaceError("");
    setWorkspaceStale(false);

    const checklist = checklistDraft
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (scriptDraft.length > 8000) {
      setWorkspaceError("The intro-call script is limited to 8000 characters.");
      return;
    }
    if (checklist.length > 30) {
      setWorkspaceError("Keep the discovery checklist to 30 items or fewer.");
      return;
    }
    if (checklist.some((item) => item.length > 300)) {
      setWorkspaceError("Each checklist item is limited to 300 characters.");
      return;
    }

    setWorkspacePending(true);
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({
          expectedVersion: workspace.version,
          introCallScript: scriptDraft,
          discoveryChecklist: checklist,
        }),
      });
      const data = (await response.json().catch(() => ({}))) as {
        error?: unknown;
        code?: unknown;
        workspace?: WorkspaceSettingsView["workspace"];
      };
      if (!response.ok || !data.workspace) {
        if (response.status === 409) setWorkspaceStale(true);
        setWorkspaceError(
          typeof data.error === "string"
            ? data.error
            : "Unable to save workspace settings. Please try again.",
        );
        return;
      }
      setWorkspace(data.workspace);
      setScriptDraft(data.workspace.introCallScript);
      setChecklistDraft(data.workspace.discoveryChecklist.join("\n"));
      setWorkspaceMessage(`Workspace settings saved (version ${data.workspace.version}).`);
    } catch {
      setWorkspaceError("Unable to save workspace settings right now.");
    } finally {
      setWorkspacePending(false);
    }
  }

  return (
    <div className="space-y-8">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Settings</h1>
        <p className="text-sm text-muted-foreground">
          Personal display preferences and shared call playbook for the studio workspace.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section
          aria-labelledby="timezone-heading"
          className="rounded-lg border border-border bg-card p-5"
        >
          <h2 id="timezone-heading" className="text-sm font-semibold text-foreground">
            Your time zone
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Dates are stored in UTC and shown in this time zone. Follow-up day boundaries on Home
            use it too.
          </p>
          <form onSubmit={handleTimezoneSubmit} className="mt-4 space-y-3" noValidate>
            <div className="space-y-1">
              <label htmlFor="settings-timezone" className="text-sm font-medium text-foreground">
                Time zone
              </label>
              <select
                id="settings-timezone"
                name="timezone"
                value={timezoneDraft}
                onChange={(event) => setTimezoneDraft(event.target.value)}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {zones.map((zone) => (
                  <option key={zone} value={zone}>
                    {zone}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">
                Signed in as {user.name} ({user.email}) · profile version {user.version}
              </p>
            </div>
            {timezoneError ? (
              <p role="alert" className="text-sm text-destructive">
                {timezoneError}
              </p>
            ) : null}
            {timezoneMessage ? (
              <p role="status" className="text-sm text-success">
                {timezoneMessage}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={timezonePending}
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
            >
              {timezonePending ? "Saving…" : "Save time zone"}
            </button>
          </form>
        </section>

        <section
          aria-labelledby="members-heading"
          className="rounded-lg border border-border bg-card p-5"
        >
          <h2 id="members-heading" className="text-sm font-semibold text-foreground">
            Workspace members
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            All active members share equal administrator access.
          </p>
          <ul className="mt-4 divide-y divide-border">
            {initial.members.map((member) => (
              <li key={member.id} className="flex items-start justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-foreground">{member.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{member.email}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium tracking-wide text-muted-foreground uppercase">
                    {member.role === "ADMIN" ? "Admin" : member.role}
                  </span>
                  <span
                    className={`text-[11px] ${
                      member.state === "ACTIVE" ? "text-success" : "text-muted-foreground"
                    }`}
                  >
                    {STATE_LABELS[member.state] ?? member.state}
                  </span>
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
            Account management is deliberately offline. Administrators add, invite, recover, reset
            or deactivate members and revoke sessions with the runbook at{" "}
            <code className="font-mono text-[11px]">docs/runbooks/auth-setup.md</code> using{" "}
            <code className="font-mono text-[11px]">pnpm auth:admin</code>.
          </p>
        </section>
      </div>

      <section
        aria-labelledby="playbook-heading"
        className="rounded-lg border border-border bg-card p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 id="playbook-heading" className="text-sm font-semibold text-foreground">
              Call playbook
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Shared intro-call script and discovery checklist for the whole studio. Any active
              admin can edit this workspace setting.
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            Version {workspace.version}
            {workspace.updatedBy ? ` · last edited by ${workspace.updatedBy.name}` : ""}
          </p>
        </div>

        <form onSubmit={handleWorkspaceSubmit} className="mt-4 space-y-4" noValidate>
          <div className="space-y-1">
            <label htmlFor="settings-script" className="text-sm font-medium text-foreground">
              Intro-call script
            </label>
            <textarea
              id="settings-script"
              name="introCallScript"
              rows={6}
              maxLength={8000}
              value={scriptDraft}
              onChange={(event) => setScriptDraft(event.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="text-xs text-muted-foreground">
              {scriptDraft.length} / 8000 characters
            </p>
          </div>

          <div className="space-y-1">
            <label htmlFor="settings-checklist" className="text-sm font-medium text-foreground">
              Discovery checklist
            </label>
            <textarea
              id="settings-checklist"
              name="discoveryChecklist"
              rows={6}
              value={checklistDraft}
              onChange={(event) => setChecklistDraft(event.target.value)}
              className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="text-xs text-muted-foreground">One checklist item per line (up to 30).</p>
          </div>

          {workspaceError ? (
            <div role="alert" className="space-y-1 text-sm text-destructive">
              <p>{workspaceError}</p>
              {workspaceStale ? (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="text-xs font-medium underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Reload latest settings
                </button>
              ) : null}
            </div>
          ) : null}
          {workspaceMessage ? (
            <p role="status" className="text-sm text-success">
              {workspaceMessage}
            </p>
          ) : null}

          <button
            type="submit"
            disabled={workspacePending}
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
          >
            {workspacePending ? "Saving…" : "Save call playbook"}
          </button>
        </form>
      </section>
    </div>
  );
}
