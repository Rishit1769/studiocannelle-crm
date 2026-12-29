import Link from "next/link";
import type { CalendarItem } from "@/server/services/work/events";

export function HomeUpcoming({ items, timeZone }: { items: CalendarItem[]; timeZone: string }) {
  const format = new Intl.DateTimeFormat("en-IN", { timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const sections = [
    { id: "meetings", title: "Meetings in the next 7 days", href: "/calendar", rows: items.filter((i) => i.kind === "event" && i.type === "MEETING") },
    { id: "due", title: "Tasks and deadlines due", href: "/tasks", rows: items.filter((i) => i.kind !== "event" && i.kind !== "followup" && !i.title.startsWith("Done")) },
  ];
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      {sections.map((section) => (
        <section key={section.id} aria-labelledby={`${section.id}-heading`} className="rounded-lg border border-border bg-card p-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 id={`${section.id}-heading`} className="text-sm font-semibold">{section.title}</h2>
            <Link href={section.href} className="text-xs font-medium text-accent hover:underline">Open</Link>
          </div>
          {section.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nothing scheduled.</p>
          ) : (
            <ul className="divide-y divide-border">
              {section.rows.slice(0, 8).map((row) => (
                <li key={row.key} className="flex justify-between gap-3 py-2 text-sm">
                  <Link href={row.href} className="truncate hover:underline">{row.title}</Link>
                  <span className={`shrink-0 text-xs ${row.startsAt < new Date() ? "text-destructive" : "text-muted-foreground"}`}>
                    {row.startsAt < new Date() ? "Past due · " : ""}{format.format(row.startsAt)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}
