"use client";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { API, Status, inputClass, send, useAction, useLive } from "@/components/work/ui";

type Summary = { configured: boolean; draft: { body: string; reviewedAt: string | null; createdAt: string } | null };

/** AI text stays visibly a draft until a person reads, edits and approves it. */
export function CallSummary({ noteId }: { noteId: string }) {
  const path = `summaries/${encodeURIComponent(noteId)}`;
  const feed = useLive<Summary>(`${API}/${path}`, 60_000);
  const action = useAction(feed.refresh);
  const data = feed.data;
  if (!data || (!data.configured && !data.draft)) return null;
  const { draft } = data;

  return (
    <section aria-label="Summary" className="space-y-2 rounded-lg border p-4">
      <h2 className="text-sm font-semibold">
        {draft?.reviewedAt ? "Summary (AI draft, reviewed by a member)" : "AI summary draft"}
      </h2>
      {!draft ? (
        <>
          <p className="text-xs text-muted-foreground">Sends this note’s text to Anthropic to draft a summary.</p>
          <Button variant="outline" size="sm" type="button" disabled={action.busy}
            onClick={() => void action.run(() => send(path, "POST", {}), "Draft ready. Check it before relying on it.")}>
            {action.busy ? "Drafting…" : "Draft summary"}
          </Button>
        </>
      ) : draft.reviewedAt ? (
        <p className="whitespace-pre-wrap text-sm">{draft.body}</p>
      ) : (
        <form
          key={draft.body}
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            const body = new FormData(event.currentTarget).get("body");
            void action.run(() => send(path, "PUT", { body }), "Marked as reviewed.");
          }}
        >
          <p className="text-xs text-muted-foreground">Not yet reviewed. It may be wrong: compare it with the note.</p>
          <Textarea name="body" aria-label="Summary draft" rows={5} maxLength={5000} required defaultValue={draft.body} className={inputClass} />
          <Button size="sm" disabled={action.busy}>Approve summary</Button>
        </form>
      )}
      {draft ? (
        <Button variant="unstyled" size="none" type="button" className="text-xs underline" onClick={() => void action.run(() => send(path, "DELETE"), "Discarded.")}>
          Discard
        </Button>
      ) : null}
      <Status error={action.error} message={action.message} />
    </section>
  );
}
