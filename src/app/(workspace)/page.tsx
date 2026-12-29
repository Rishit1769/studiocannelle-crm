import { getCalendar } from "@/server/services/work/events";
import { HomeUpcoming } from "@/components/work/HomeUpcoming";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { requireActiveAdmin } from "@/server/permissions";
import { getPrismaClient } from "@/server/db";
import {
  clientStageLabel,
  clientFilterHref,
  getHomeOverview,
  type HomeActivityItem,
  type HomeFollowUpItem,
} from "@/server/services/workspace";

export const dynamic = "force-dynamic";

const ACTIVITY_LABELS: Record<string, string> = {
  "client.created": "created a client",
  "enquiry.received": "received a website enquiry",
  "client.updated": "updated a client",
  "client.stage_changed": "moved a client stage",
  "client.primary_contact_changed": "changed a primary contact",
  "client.do_not_contact_changed": "updated do-not-contact",
  "client.call_note_applied": "applied call note follow-up",
  "client.last_contacted_changed": "updated last contacted",
  "client.deleted": "moved a client to Trash",
  "client.restored": "restored a client",
  "contact.created": "added a contact",
  "contact.updated": "updated a contact",
  "contact.deleted": "removed a contact",
  "contact.restored": "restored a contact",
  "call_log.created": "logged a call note",
  "call_log.deleted": "moved a call note to Trash",
  "call_log.restored": "restored a call note",
  "comment.created": "commented on a call note",
  "comment.deleted": "removed a comment",
  "comment.restored": "restored a comment",
};

function formatDateTime(iso: string | null, timeZone: string): string {
  if (!iso) return "No date";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "No date";
  return new Intl.DateTimeFormat("en-IN", {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  }).format(date);
}

function activityLabel(item: HomeActivityItem): string {
  if (ACTIVITY_LABELS[item.action]) return ACTIVITY_LABELS[item.action];
  if (item.entityType === "Client") return item.action.replace(/[._]/g, " ");
  if (item.entityType === "CallLog") return item.action.replace(/[._]/g, " ");
  return item.action.replace(/[._]/g, " ");
}

function FollowUpList({
  items,
  timeZone,
  emptyMessage,
  stageLabels,
}: {
  items: HomeFollowUpItem[];
  timeZone: string;
  emptyMessage: string;
  stageLabels: Record<string, string>;
}) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{emptyMessage}</p>;
  }
  return (
    <ul className="divide-y divide-border">
      {items.map((item) => (
        <li key={item.id} className="py-2.5 first:pt-0 last:pb-0">
          <Link
            href={`/clients/${item.id}`}
            className="group flex items-start justify-between gap-3 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium text-foreground group-hover:underline">
                {item.brandName}
              </span>
              <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                {item.clientCode} · {clientStageLabel(item.stage, stageLabels)} · {item.ownerName}
                {item.nextAction ? ` · ${item.nextAction}` : ""}
              </span>
            </span>
            <span className="shrink-0 text-right text-xs whitespace-nowrap text-muted-foreground">
              {formatDateTime(item.nextActionAt, timeZone)}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default async function WorkspaceHomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  const admin = requireActiveAdmin(session);
  const params = await searchParams;
  const scopeParam = Array.isArray(params.scope) ? params.scope[0] : params.scope;
  const scope = scopeParam === "mine" ? "mine" : "shared";

  const prisma = await getPrismaClient();
  const overview = await getHomeOverview(
    prisma,
    { userId: admin.userId },
    { scope, now: new Date() },
  );

  const stageLabels = Object.fromEntries(overview.stageSnapshot.map((row) => [row.stage, row.label]));

  const now = new Date();
  const upcoming = await getCalendar(prisma, { userId: admin.userId }, {
    // Look back two weeks so unfinished overdue tasks stay visible.
    from: new Date(now.getTime() - 14 * 86_400_000),
    to: new Date(now.getTime() + 7 * 86_400_000),
    ...(scope === "mine" ? { memberId: admin.userId } : {}),
  });
  upcoming.items = upcoming.items.filter((item) => item.kind !== "event" || item.startsAt >= now);

  const stats: Array<{
    label: string;
    value: number;
    hint: string;
    href: string;
    tone?: "danger";
  }> = [
    ...([
      ["Total clients", "total", "all", "Active client records"],
      ["Clients attended", "attended", "contacted", "At least one logged call"],
      ["Yet to be contacted", "uncontacted", "uncontacted", "No logged calls"],
      ["Pending follow-ups", "pending", "pending", "Open clients with a due date"],
      ["Upcoming follow-ups", "upcoming", "upcoming", "Due after today"],
    ] as const).map(([label, key, view, hint]) => ({ label, value: overview.contactOverview[key], hint, href: clientFilterHref({ view, ownerId: scope === "mine" ? admin.userId : undefined }) })),
    { label: "Completed follow-ups", value: overview.contactOverview.completed, hint: "Recorded completions", href: `/follow-ups${scope === "mine" ? `?ownerId=${encodeURIComponent(admin.userId)}` : ""}` },
    {
      label: "Follow-ups today",
      value: overview.counts.followUpsToday,
      hint: "Open clients due today",
      href: overview.links.today,
    },
    {
      label: "Overdue",
      value: overview.counts.overdue,
      hint: "Open clients past due",
      href: overview.links.overdue,
      tone: overview.counts.overdue > 0 ? "danger" : undefined,
    },
    {
      label: "Open leads",
      value: overview.counts.openLeads,
      hint: "Excludes won and lost",
      href: overview.links.openLeads,
    },
    {
      label: "Unread call notes",
      value: overview.counts.unreadCallNotes,
      hint: "Personal to your account",
      href: overview.links.unreadCallNotes,
    },
    {
      label: "Needs team input",
      value: overview.counts.needsTeamInput,
      hint: "Clients with a flagged note",
      href: overview.links.needsTeamInput,
    },
  ];

  return (
    <div className="space-y-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Home</h1>
          <p className="text-sm text-muted-foreground">
            Actionable follow-ups, unread call notes and shared activity. Times shown in{" "}
            {overview.timeZone}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
        <Link href="/onboarding" className="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-muted">
          Onboarding · 6 steps
        </Link>
        <nav
          aria-label="Home assignment scope"
          className="inline-flex rounded-md border border-border bg-card p-0.5"
        >
          <Link
            href="/"
            aria-current={scope === "shared" ? "page" : undefined}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              scope === "shared"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Shared
          </Link>
          <Link
            href="/?scope=mine"
            aria-current={scope === "mine" ? "page" : undefined}
            className={`rounded px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
              scope === "mine"
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            Assigned to me
          </Link>
        </nav>
        </div>
      </div>

      <section aria-label="Key counts">
        <ul className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          {stats.map((stat) => (
            <li key={stat.label}>
              <Link
                href={stat.href}
                className="flex h-full flex-col rounded-lg border border-border bg-card p-4 transition-colors hover:border-foreground/25 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="text-xs font-medium text-muted-foreground">{stat.label}</span>
                <span
                  className={`mt-1.5 text-2xl font-semibold tracking-tight tabular-nums ${
                    stat.tone === "danger" && stat.value > 0
                      ? "text-destructive"
                      : "text-foreground"
                  }`}
                >
                  {stat.value}
                </span>
                <span className="mt-1 text-xs text-muted-foreground">{stat.hint}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <HomeUpcoming items={upcoming.items} timeZone={upcoming.timeZone} />

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <section
            aria-labelledby="today-heading"
            className="rounded-lg border border-border bg-card p-5"
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 id="today-heading" className="text-sm font-semibold text-foreground">
                Today&apos;s follow-ups
              </h2>
              <Link
                href={overview.links.today}
                className="text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                View today
              </Link>
            </div>
            <FollowUpList stageLabels={stageLabels}
              items={overview.todayItems}
              timeZone={overview.timeZone}
              emptyMessage={`No follow-ups due today in ${overview.timeZone}.`}
            />
          </section>

          <section
            aria-labelledby="overdue-heading"
            className="rounded-lg border border-border bg-card p-5"
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 id="overdue-heading" className="text-sm font-semibold text-foreground">
                Overdue
              </h2>
              <Link
                href={overview.links.overdue}
                className="text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                View overdue
              </Link>
            </div>
            <FollowUpList stageLabels={stageLabels}
              items={overview.overdueItems}
              timeZone={overview.timeZone}
              emptyMessage="No overdue follow-ups."
            />
          </section>
        </div>

        <div className="space-y-6">
          <section
            aria-labelledby="stages-heading"
            className="rounded-lg border border-border bg-card p-5"
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 id="stages-heading" className="text-sm font-semibold text-foreground">
                Stage snapshot
              </h2>
              <Link
                href={clientFilterHref({ ownerId: scope === "mine" ? admin.userId : undefined })}
                className="text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                View all clients
              </Link>
            </div>
            <ul className="divide-y divide-border">
              {overview.stageSnapshot.map((entry) => (
                <li key={entry.stage}>
                  <Link
                    href={entry.href}
                    className="flex items-center justify-between gap-3 rounded-md py-2 text-sm outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className={entry.count > 0 ? "text-foreground" : "text-muted-foreground"}>
                      {entry.label}
                    </span>
                    <span
                      className={`text-sm tabular-nums ${
                        entry.count > 0
                          ? "font-medium text-foreground"
                          : "text-muted-foreground"
                      }`}
                    >
                      {entry.count}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>

          <section
            aria-labelledby="activity-heading"
            className="rounded-lg border border-border bg-card p-5"
          >
            <h2 id="activity-heading" className="mb-3 text-sm font-semibold text-foreground">
              Recent shared activity
            </h2>
            {overview.recentActivity.length === 0 ? (
              <p className="text-sm text-muted-foreground">No shared activity yet.</p>
            ) : (
              <ul className="divide-y divide-border">
                {overview.recentActivity.map((item) => (
                  <li key={item.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                    <span className="min-w-0 text-sm">
                      <span className="font-medium text-foreground">
                        {item.actorName ?? "System"}
                      </span>{" "}
                      {item.href ? (
                        <Link
                          href={item.href}
                          className="text-muted-foreground underline hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          {activityLabel(item)}
                        </Link>
                      ) : (
                        <span className="text-muted-foreground">{activityLabel(item)}</span>
                      )}
                    </span>
                    <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">
                      {formatDateTime(item.createdAt, overview.timeZone)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
