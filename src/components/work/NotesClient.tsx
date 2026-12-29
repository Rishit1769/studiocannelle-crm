"use client";
import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { API, Empty, Field, Loading, PageHeader, Status, send, useAction, useLive, useOptions } from "./ui";

type Note = { id: string; body: string; version: number; createdAt: string; updatedAt: string; author: { name: string } | null; client: { id: string; brandName: string } | null; mentions?: { user: { id: string; name: string } }[] };
export function NotesClient({ clientId }: { clientId?: string }) {
  const [page, setPage] = useState(1);
  const [body, setBody] = useState("");
  const [linkedClient, setLinkedClient] = useState(clientId ?? "");
  const [editing, setEditing] = useState<Note | null>(null);
  const [mentionIds, setMentionIds] = useState<string[]>([]);
  const [mentionAll, setMentionAll] = useState(false);
  const options = useOptions();
  const query = new URLSearchParams({ page: String(page), ...(clientId ? { clientId } : {}) });
  const feed = useLive<{ notes: Note[]; total: number; timeZone: string }>(`${API}/notes?${query}`);
  const action = useAction(feed.refresh);
  async function save() {
    const saved = await action.run(() => editing ? send(`notes/${editing.id}`, "PATCH", { body, expectedVersion: editing.version }) : send("notes", "POST", { body, clientId: linkedClient || null, mentionUserIds: mentionIds, mentionAll }));
    if (saved) { setBody(""); setEditing(null); setPage(1); setMentionIds([]); setMentionAll(false); }
  }
  const format = (value: string) => new Date(value).toLocaleString("en-IN", { timeZone: feed.data?.timeZone ?? "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
  return <div className="space-y-5">
    {!clientId && <PageHeader title="General notes" hint="Shared workspace notes and client observations." />}
    <form className="space-y-3 rounded-lg border border-border bg-card p-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {!clientId && !editing && <Field label="Client (optional)"><NativeSelect value={linkedClient} onChange={(event) => setLinkedClient(event.target.value)}><option value="">Workspace note</option>{options?.clients.map((client) => <option key={client.id} value={client.id}>{client.brandName}</option>)}</NativeSelect></Field>}
      <Field label={editing ? "Edit note" : "New note"}><Textarea required maxLength={10000} rows={4} value={body} onChange={(event) => setBody(event.target.value)} /></Field>
      {!editing ? (
        <fieldset className="flex flex-wrap items-center gap-3 text-xs">
          <legend className="text-muted-foreground">Tag people (they get an in-app and phone notification)</legend>
          <label className="flex items-center gap-1.5 font-medium">
            <input type="checkbox" checked={mentionAll} onChange={(event) => { setMentionAll(event.target.checked); if (event.target.checked) setMentionIds([]); }} />
            @all
          </label>
          {options?.members.map((member) => (
            <label key={member.id} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                disabled={mentionAll}
                checked={mentionIds.includes(member.id)}
                onChange={(event) => setMentionIds((current) => event.target.checked ? [...current, member.id] : current.filter((id) => id !== member.id))}
              />
              {member.name}
            </label>
          ))}
        </fieldset>
      ) : null}
      <div className="flex gap-2"><Button disabled={action.busy || !body.trim()} type="submit">{editing ? "Save changes" : "Add note"}</Button>{editing && <Button type="button" variant="outline" onClick={() => { setEditing(null); setBody(""); }}>Cancel</Button>}</div>
      <Status error={action.error} message={action.message} />
    </form>
    {!feed.data ? <Loading error={feed.error} /> : feed.data.notes.length === 0 ? <Empty>No notes yet.</Empty> : <ul className="space-y-3">{feed.data.notes.map((note) => <li key={note.id} className="rounded-lg border border-border bg-card p-4 space-y-2">
      <div className="flex flex-wrap justify-between gap-2 text-sm"><span>{note.author?.name ?? "Former member"} · {format(note.createdAt)}{note.version > 0 && ` · Edited ${format(note.updatedAt)}`}</span><div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => { setEditing(note); setBody(note.body); }}>Edit note</Button><Button size="sm" variant="outline" disabled={action.busy} onClick={() => { if (window.confirm("Move this note to Trash?")) void action.run(() => send("trash/delete", "POST", { entityType: "GeneralNote", id: note.id, expectedVersion: note.version }), "Moved to Trash."); }}>Move to Trash</Button></div></div>
      {note.client && <Link href={`/clients/${note.client.id}`} className="text-sm text-accent underline">{note.client.brandName}</Link>}
      {note.mentions?.length ? <p className="text-xs text-muted-foreground">Tagged: {note.mentions.map((mention) => mention.user.name).join(", ")}</p> : null}
      <p className="whitespace-pre-wrap break-words text-sm">{note.body}</p>
    </li>)}</ul>}
    <div className="flex items-center gap-3"><Button variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button><span className="text-sm">Page {page}</span><Button variant="outline" disabled={!feed.data || page * 50 >= feed.data.total} onClick={() => setPage(page + 1)}>Next</Button></div>
  </div>;
}
