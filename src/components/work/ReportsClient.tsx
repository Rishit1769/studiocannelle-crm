"use client";

import { stageName } from "@/lib/workspace-general";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useState, type ReactNode } from "react";
import type { Report } from "@/server/services/work/reports";
import { API, Field, Loading, PageHeader, Status, buttonClass, humanize, inputClass, useLive, useOptions } from "./ui";

const percent = (value: number | null) => (value === null ? "—" : `${(value * 100).toFixed(1)}%`);
const money = (value: string, currency: string) => `${currency} ${Number(value).toLocaleString("en-IN", { maximumFractionDigits: 4 })}`;

function Table({ title, note, head, rows }: { title: string; note?: string; head: string[]; rows: ReactNode[][] }) {
  return (
    <section className="rounded-lg border border-border bg-card p-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      {rows.length === 0 ? (
        <p className="mt-2 text-sm text-muted-foreground">No data in this range.</p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr>{head.map((h) => <th key={h} scope="col" className="border-b border-border py-1 pr-3 text-left font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i}>{row.map((cell, j) => <td key={j} className="border-b border-border py-1 pr-3 tabular-nums">{cell}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function ReportsClient() {
  const [filters, setFilters] = useState({ from: "", to: "", memberId: "" });
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString();
  const report = useLive<Report>(`${API}/reports?${query}`, 60_000);
  const options = useOptions();
  const data = report.data;
  const set = (name: keyof typeof filters, value: string) => setFilters((f) => ({ ...f, [name]: value }));

  return (
    <div className="space-y-4">
      <PageHeader title="Reports" hint={data ? `${data.range.from} to ${data.range.to} · ${data.timeZone}` : undefined}>
        <a className={buttonClass} href={`${API}/reports/export?${query}`}>Export CSV</a>
      </PageHeader>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="From"><Input type="date" className={inputClass} value={filters.from} onChange={(e) => set("from", e.target.value)} /></Field>
        <Field label="To"><Input type="date" className={inputClass} value={filters.to} onChange={(e) => set("to", e.target.value)} /></Field>
        <Field label="Member">
          <NativeSelect className={inputClass} value={filters.memberId} onChange={(e) => set("memberId", e.target.value)}>
            <option value="">Whole team</option>
            {options?.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </NativeSelect>
        </Field>
      </div>
      <Status error={report.error} />
      {!data ? (
        <Loading error={report.error} />
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            {[
              ["Calls", data.totals.calls],
              ["Connect rate", percent(data.totals.connectRate)],
              ["Meetings booked (calls)", data.totals.meetingsBooked],
              ["Meetings scheduled", data.totals.meetingsScheduled],
              ["Avg days to close", data.averageDaysToClose === null ? "—" : data.averageDaysToClose.toFixed(1)],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg border border-border bg-card p-3">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="text-2xl font-semibold tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <div className="grid gap-4 lg:grid-cols-2">
            <Table title="By team member" note={data.definitions.connectRate} head={["Member", "Calls", "Connected", "Rate", "Booked"]}
              rows={data.byMember.map((r) => [r.name, r.calls, r.connected, percent(r.connectRate), r.meetingsBooked])} />
            <Table title="Weekly" head={["Week of", "Calls", "Connected", "Rate", "Booked"]}
              rows={data.weekly.map((r) => [r.weekStart, r.calls, r.connected, percent(r.connectRate), r.meetingsBooked])} />
            <Table title="Stage conversion" note={data.definitions.conversion} head={["Stage", "Entered", "Advanced", "Rate"]}
              rows={data.conversion.map((r) => [`${stageName(r.from)} → ${stageName(r.to)}`, r.entered, r.advanced, percent(r.rate)])} />
            <Table title="Open pipeline by stage" note={data.definitions.pipelineValue} head={["Stage", "Value"]}
              rows={data.pipelineByStage.map((r) => [stageName(r.label), money(r.value, r.currency)])} />
            <Table title="Open pipeline by service" note={data.definitions.serviceValue} head={["Service", "Value"]}
              rows={data.pipelineByService.map((r) => [r.label, money(r.value, r.currency)])} />
            <Table title="Won and lost by source" note={data.definitions.outcomes} head={["Source", "Won", "Lost"]}
              rows={data.bySource.map((r) => [r.label, r.won, r.lost])} />
            <Table title="Lost reasons" head={["Reason", "Count"]} rows={data.lostReasons.map((r) => [humanize(r.label), r.count])} />
          </div>
          <p className="text-sm text-muted-foreground">
            Other exports: {["tasks", "events", "calls", "proposals", "projects"].map((kind) => (
              <a key={kind} className="mr-3 underline" href={`${API}/exports/${kind}`}>{humanize(kind.toUpperCase())}</a>
            ))}
          </p>
        </>
      )}
    </div>
  );
}
