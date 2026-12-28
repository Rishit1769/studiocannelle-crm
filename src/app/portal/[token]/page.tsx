import type { Metadata } from "next";
import { headers } from "next/headers";
import { getClientIp } from "@/server/auth/http";
import { consumeRateLimit } from "@/server/auth/rate-limit";
import { getPrismaClient } from "@/server/db";
import { getPortalView } from "@/server/services/portal";
import { getGeneral } from "@/server/services/workspace/general";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Project status", robots: { index: false, follow: false } };

const words = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replaceAll("_", " ");
const date = (value: Date | null) =>
  value ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "UTC" }).format(value) : "No date set";

export default async function PortalPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const db = await getPrismaClient();
  const ip = getClientIp(new Request("http://portal", { headers: await headers() }));
  const rate = await consumeRateLimit(db, { scope: "portal", identifier: ip, limit: 60, windowMs: 15 * 60_000 });
  const project = rate.allowed ? await getPortalView(db, token) : null;

  if (!project) {
    return (
      <main className="mx-auto max-w-xl space-y-2 p-6">
        <h1 className="text-2xl font-semibold">This link is not available</h1>
        <p className="text-sm text-muted-foreground">It may have expired or been withdrawn. Ask your studio contact for a new one.</p>
      </main>
    );
  }
  const { studioName } = await getGeneral(db);
  return (
    <main className="mx-auto max-w-xl space-y-6 p-6">
      <header className="space-y-1">
        <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">{studioName}</p>
        <h1 className="text-2xl font-semibold tracking-tight">{project.name}</h1>
        <p className="text-sm text-muted-foreground">{project.client.brandName}</p>
      </header>
      <dl className="grid grid-cols-3 gap-3 text-sm">
        {[
          ["Project", words(project.status)],
          ["Delivery", words(project.deliveryStatus)],
          ["Deadline", date(project.deadline)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg border border-border bg-card p-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium">{value}</dd>
          </div>
        ))}
      </dl>
      <section aria-label="Milestones" className="space-y-2">
        <h2 className="text-sm font-semibold">Milestones</h2>
        {project.milestones.length === 0 ? <p className="text-sm text-muted-foreground">No milestones yet.</p> : null}
        <ul className="divide-y divide-border">
          {project.milestones.map((milestone, index) => (
            <li key={index} className="flex justify-between gap-3 py-2 text-sm">
              <span>{milestone.title}</span>
              <span className="text-muted-foreground">{words(milestone.state)} · {date(milestone.dueAt)}</span>
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
