"use client";

import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { API, Field, Loading, Modal, send, Status, useAction, useLive } from "./ui";

type Member = { id: string; name: string; email: string; state: "PENDING" | "ACTIVE" | "INACTIVE" };
type Result = { link?: string };
type Pending = { title: string; detail: string; path: string; body?: object };

const STATE_LABELS = { ACTIVE: "Active", PENDING: "Pending activation", INACTIVE: "Inactive" };
const ACTIONS: Record<Member["state"], { action: string; label: string; detail: string }[]> = {
  PENDING: [{ action: "invite", label: "New invite link", detail: "Any earlier invite link stops working." }],
  ACTIVE: [
    { action: "recovery", label: "Recovery link", detail: "Lets them choose a new password. The current one keeps working until they do." },
    { action: "reset", label: "Reset access", detail: "Removes their password and signs them out everywhere." },
    { action: "revoke-sessions", label: "Sign out everywhere", detail: "Ends all of their sessions." },
    { action: "deactivate", label: "Deactivate", detail: "They can no longer sign in. Their records stay." },
  ],
  INACTIVE: [{ action: "reactivate", label: "Reactivate", detail: "Returns the account to pending with a new invite link." }],
};

export function MembersAdmin() {
  const { data, error, refresh } = useLive<{ items: Member[] }>(`${API}/members`);
  const [draft, setDraft] = useState({ name: "", email: "" });
  const [pending, setPending] = useState<Pending | null>(null);
  return (
    <section aria-labelledby="members-heading" className="rounded-lg border border-border bg-card p-5">
      <h2 id="members-heading" className="text-sm font-semibold">Workspace members</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        All active members share equal administrator access. Every change asks for your password. No email is sent:
        pass links to the person yourself.
      </p>
      {!data ? (
        <Loading error={error} />
      ) : (
        <ul className="mt-4 divide-y divide-border">
          {data.items.map((member) => (
            <li key={member.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{member.name}</p>
                <p className="truncate text-xs text-muted-foreground">{member.email} · {STATE_LABELS[member.state]}</p>
              </div>
              <div className="flex flex-wrap gap-1">
                {ACTIONS[member.state].map((item) => (
                  <Button key={item.action} type="button" variant="outline" size="sm"
                    aria-label={`${item.label} for ${member.name}`}
                    onClick={() => setPending({ title: `${item.label}: ${member.name}`, detail: item.detail, path: `members/${member.id}/${item.action}` })}>
                    {item.label}
                  </Button>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      <form className="mt-4 flex flex-wrap items-end gap-2" onSubmit={(event: FormEvent) => {
        event.preventDefault();
        setPending({ title: `Add ${draft.name}`, detail: `Creates an administrator account for ${draft.email}.`, path: "members", body: draft });
      }}>
        <Field label="Name">
          <Input required maxLength={120} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>
        <Field label="Email">
          <Input type="email" required maxLength={190} value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} />
        </Field>
        <Button type="submit" size="sm">Add member</Button>
      </form>
      {pending ? (
        <Confirm pending={pending} onClose={() => {
          setPending(null);
          void refresh();
        }} onAdded={() => setDraft({ name: "", email: "" })} />
      ) : null}
    </section>
  );
}

function Confirm({ pending, onClose, onAdded }: { pending: Pending; onClose: () => void; onAdded: () => void }) {
  const [password, setPassword] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const { busy, error, run } = useAction();
  return (
    <Modal title={pending.title} onClose={onClose}>
      {result ? (
        result.link ? (
          <>
            <p className="text-sm">Copy this one-time link now; it is not shown again.</p>
            <Input readOnly aria-label="One-time link" value={result.link} onFocus={(e) => e.target.select()} />
          </>
        ) : (
          <p role="status" className="text-sm">Done.</p>
        )
      ) : (
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            setResult(await send<Result>(pending.path, "POST", { ...pending.body, password }));
            setPassword("");
            if (pending.body) onAdded();
          });
        }}>
          <p className="text-sm text-muted-foreground">{pending.detail}</p>
          <Field label="Your password">
            <Input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          <Status error={error} />
          <Button type="submit" size="sm" disabled={busy}>Confirm</Button>
        </form>
      )}
    </Modal>
  );
}
