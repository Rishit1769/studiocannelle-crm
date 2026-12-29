"use client";

import { PageHeader } from "./ui";

export function IntegrationSettings() {
  return (
    <div className="max-w-2xl space-y-4">
      <PageHeader title="Integrations" hint="The CRM uses its own built-in calendar and tasks." />
      <p className="rounded-lg border border-border bg-muted/40 p-4 text-sm text-muted-foreground">
        External calendar and email integrations are disabled. The CRM calendar, tasks and notifications run inside this app.
      </p>
    </div>
  );
}
