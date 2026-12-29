"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Field, Modal, Status, fromLocalInput, send, useAction } from "./ui";

export function CompleteFollowUp({ clientId, version, timeZone, onDone }: { clientId: string; version: number; timeZone: string; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const action = useAction(onDone);
  return <><Button size="sm" variant="outline" type="button" onClick={() => setOpen(true)}>Complete follow-up</Button>{open && <Modal title="Complete follow-up" onClose={() => setOpen(false)}>
    <form className="space-y-3" onSubmit={async (event) => {
      event.preventDefault();
      const data = new FormData(event.currentTarget);
      const saved = await action.run(() => send(`followups/${clientId}/complete`, "POST", { expectedVersion: version, nextAction: String(data.get("nextAction")), nextActionAt: fromLocalInput(String(data.get("due")), timeZone) }));
      if (saved) setOpen(false);
    }}>
      <p className="text-sm text-muted-foreground">Record the current follow-up as completed and schedule the next action for this open lead.</p>
      <Field label="Next action"><Input name="nextAction" required maxLength={2000} /></Field>
      <Field label={`Next due date (${timeZone})`}><Input name="due" type="datetime-local" required /></Field>
      <Status error={action.error} message={action.message} />
      <Button disabled={action.busy} type="submit">Complete and schedule</Button>
    </form>
  </Modal>}</>;
}
