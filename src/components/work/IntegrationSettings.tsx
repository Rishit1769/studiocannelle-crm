"use client";

import { Button } from "@/components/ui/button";
import { API, Loading, PageHeader, Status, buttonClass, send, useAction, useLive } from "./ui";

type Data = {
  configured: boolean;
  providers: { id: string; label: string; scope: string; connectedAt: string | null }[];
  conflicts: { eventId: string; event: { title: string }; conflict: { removed?: boolean; title?: string; startsAt?: string | null } }[];
};

export function IntegrationSettings() {
  const data = useLive<Data>(`${API}/integrations`, 30_000);
  const action = useAction(data.refresh);
  if (!data.data) return <Loading error={data.error} />;
  const { configured, providers, conflicts } = data.data;
  return (
    <div className="max-w-2xl space-y-4">
      <PageHeader title="Integrations" hint="Connections are personal to your account and can be revoked at any time." />
      {!configured ? (
        <p className="rounded-lg border border-border bg-muted/40 p-3 text-sm">
          Google integration is switched off on this server. It needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and
          APP_BASE_URL. See docs/runbooks/integrations.md.
        </p>
      ) : null}
      {providers.map((p) => (
        <section key={p.id} className="space-y-2 rounded-lg border border-border bg-card p-4">
          <h2 className="text-sm font-semibold">{p.label}</h2>
          <p className="break-all text-xs text-muted-foreground">Permission requested: {p.scope}</p>
          <div className="flex flex-wrap gap-2">
            {p.connectedAt ? (
              <>
                {p.id === "calendar" || p.id === "tasks" ? (
                  <Button variant="outline" size="sm" type="button" disabled={action.busy}
                    onClick={() => void action.run(() => send(`integrations/${p.id}/sync`, "POST"), "Synced.")}>
                    Sync now
                  </Button>
                ) : null}
                <Button variant="outline" size="sm" type="button" disabled={action.busy}
                  onClick={() => window.confirm(`Disconnect ${p.label}?`) && void action.run(() => send(`integrations/${p.id}`, "DELETE"), "Disconnected.")}>
                  Disconnect
                </Button>
              </>
            ) : configured ? (
              <a className={buttonClass} href={`/api/integrations/google/start?provider=${p.id}`}>Connect</a>
            ) : (
              <span className="text-sm text-muted-foreground">Not connected</span>
            )}
          </div>
        </section>
      ))}
      {conflicts.length ? (
        <section className="space-y-2">
          <h2 className="text-sm font-semibold">Calendar conflicts</h2>
          {conflicts.map((c) => (
            <div key={c.eventId} className="rounded-lg border border-border p-3 text-sm">
              <p>
                <strong>{c.event.title}</strong>:{" "}
                {c.conflict.removed ? "removed in Google Calendar." : "changed both here and in Google Calendar."}
              </p>
              <div className="mt-2 flex gap-2">
                {(["crm", "google"] as const).map((keep) => (
                  <Button variant="outline" size="sm" key={keep} type="button"
                    onClick={() => void action.run(() => send(`integrations/calendar/conflicts/${c.eventId}`, "POST", { keep }), "Resolved.")}>
                    Keep {keep === "crm" ? "CRM version" : "Google version"}
                  </Button>
                ))}
              </div>
            </div>
          ))}
        </section>
      ) : null}
      <Status error={action.error} message={action.message} />
    </div>
  );
}
