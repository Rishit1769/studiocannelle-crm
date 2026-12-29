"use client";

import { stageName } from "@/lib/workspace-general";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { useState } from "react";
import { Board } from "./Board";
import { API, Field, Loading, Modal, PageHeader, Status, formatWhen, fromLocalInput, humanize, inputClass, send, toLocalInput, useAction, useLive, useOptions } from "./ui";

type Card = {
  id: string; brandName: string; priority: string; estimatedValue: string | null; currency: string;
  nextAction: string | null; nextActionAt: string | null; version: number; doNotContact: boolean;
  owner: { name: string }; stale: boolean;
};
type Data = { columns: { stage: string; total: number; cards: Card[] }[]; staleDays: number; timeZone: string };

export function PipelineClient() {
  const [ownerId, setOwner] = useState("");
  const [staleOnly, setStale] = useState(false);
  const query = new URLSearchParams({ ...(ownerId ? { ownerId } : {}), ...(staleOnly ? { stale: "1" } : {}) }).toString();
  const board = useLive<Data>(`${API}/pipeline?${query}`);
  const options = useOptions();
  const action = useAction(board.refresh);
  const [pending, setPending] = useState<{ card: Card; stage: string } | null>(null);

  if (!board.data) return <Loading error={board.error} />;
  const data = board.data;

  function move(card: Card, stage: string, extra: Record<string, unknown> = {}) {
    return action.run(
      () => send(`pipeline/${card.id}/move`, "POST", { expectedVersion: card.version, stage, ...extra }),
      `${card.brandName} moved to ${stageName(stage)}.`,
    );
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Pipeline" hint={`Leads with no contact, note or stage change for ${data.staleDays} days are flagged.`}>
        <NativeSelect aria-label="Owner" className={`${inputClass} !w-auto`} value={ownerId} onChange={(e) => setOwner(e.target.value)}>
          <option value="">All owners</option>
          {options?.members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </NativeSelect>
        <label className="flex items-center gap-1.5 text-sm">
          <input type="checkbox" checked={staleOnly} onChange={(e) => setStale(e.target.checked)} />
          Stale only
        </label>
      </PageHeader>
      <Status error={action.error ?? board.error} message={action.message} />
      <Board
        busy={action.busy}
        columns={data.columns.map((c) => ({ id: c.stage, title: stageName(c.stage), total: c.total, items: c.cards }))}
        label={(card) => card.brandName}
        onMove={(card, stage, index) => {
          const current = data.columns.find((c) => c.cards.some((x) => x.id === card.id))?.stage;
          if (stage === current) {
            void action.run(
              () => send(`pipeline/${card.id}/reorder`, "POST", { expectedVersion: card.version, index }),
              "Order updated.",
            );
            return;
          }
          const needsInput =
            stage === "LOST" || stage === "NURTURE" || (stage !== "WON" && (!card.nextAction || !card.nextActionAt));
          if (needsInput) setPending({ card, stage });
          else void move(card, stage);
        }}
        render={(card) => {
          const overdue = card.nextActionAt && new Date(card.nextActionAt) < new Date();
          return (
            <>
              <Link href={`/clients/${card.id}`} className="text-sm font-medium hover:underline">{card.brandName}</Link>
              <p className="mt-1 text-xs text-muted-foreground">
                {card.owner.name} · {humanize(card.priority)}
                {card.estimatedValue ? ` · ${card.currency} ${Number(card.estimatedValue).toLocaleString("en-IN")}` : ""}
              </p>
              {card.nextAction ? <p className="text-xs">{card.nextAction}</p> : null}
              {card.nextActionAt ? (
                <p className={`text-xs ${overdue ? "font-medium text-destructive" : "text-muted-foreground"}`}>
                  {overdue ? "Overdue: " : "Follow up: "}{formatWhen(card.nextActionAt, data.timeZone)}
                </p>
              ) : null}
              {card.stale ? <p className="text-xs font-medium text-warning">Stale: no recent activity</p> : null}
              {card.doNotContact ? <p className="text-xs font-medium text-destructive">Do not contact</p> : null}
            </>
          );
        }}
      />
      {pending ? (
        <Modal title={`Move ${pending.card.brandName} to ${stageName(pending.stage)}`} onClose={() => setPending(null)}>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              const form = new FormData(event.currentTarget);
              const value = (name: string) => String(form.get(name) ?? "").trim();
              const extra =
                pending.stage === "LOST"
                  ? { lostReason: value("lostReason"), ...(value("lostReasonDetail") ? { lostReasonDetail: value("lostReasonDetail") } : {}) }
                  : { nextAction: value("nextAction"), nextActionAt: fromLocalInput(value("nextActionAt"), data.timeZone) };
              void move(pending.card, pending.stage, extra).then((ok) => ok && setPending(null));
            }}
          >
            {pending.stage === "LOST" ? (
              <>
                <Field label="Reason">
                  <NativeSelect name="lostReason" required className={inputClass} defaultValue="">
                    <option value="" disabled>Choose a reason</option>
                    {["BUDGET", "TIMING", "CHOSE_ANOTHER", "NO_RESPONSE", "NOT_A_FIT", "OTHER"].map((r) => (
                      <option key={r} value={r}>{humanize(r)}</option>
                    ))}
                  </NativeSelect>
                </Field>
                <Field label="Details (required for Other)"><Textarea name="lostReasonDetail" className={inputClass} /></Field>
              </>
            ) : (
              <>
                <Field label="Next action"><Input name="nextAction" required defaultValue={pending.card.nextAction ?? ""} className={inputClass} /></Field>
                <Field label={pending.stage === "NURTURE" ? "Check back on (future date)" : "Follow-up date"}>
                  <Input type="datetime-local" name="nextActionAt" required defaultValue={toLocalInput(pending.card.nextActionAt, data.timeZone)} className={inputClass} />
                </Field>
              </>
            )}
            <Button size="sm" disabled={action.busy}>Move</Button>
            <Status error={action.error} />
          </form>
        </Modal>
      ) : null}
    </div>
  );
}
