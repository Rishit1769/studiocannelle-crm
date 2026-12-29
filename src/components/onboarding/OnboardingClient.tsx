"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

const STEPS = [
  {
    title: "Welcome to your CRM",
    body: "This is your shared workspace for leads, clients, calls and delivery. Everything you see is scoped to what your account is allowed to access.",
  },
  {
    title: "Add and import clients",
    body: "Create a client from Clients, or import a CSV spreadsheet. Download the template first so your columns match, then preview errors before importing.",
  },
  {
    title: "Work your pipeline and follow-ups",
    body: "Move leads between stage columns, use the column search to focus, and set follow-up dates so nothing slips. Tick Mail, DM, Call and Portfolio Sent as you progress.",
  },
  {
    title: "Plan your calendar and tasks",
    body: "Schedule meetings with an optional meeting link and agenda. Keep tasks assigned with due dates, priorities and colour cues, and connect Google Calendar and Google Tasks if you want them in sync.",
  },
  {
    title: "Capture calls, notes and invoices",
    body: "Record call notes (and optional audio with consent), tag teammates in general notes, and preview, download or email invoices from the Invoices screen.",
  },
  {
    title: "You are ready to go",
    body: "Notifications appear at the top right and on supported phones after installing this app. Open Home for your action list, and use Settings for workspace details.",
  },
];

export function OnboardingClient() {
  const [step, setStep] = useState(0);
  const router = useRouter();
  const current = STEPS[step]!;

  function finish() {
    window.localStorage.setItem("studio-crm-onboarding-complete", "1");
    router.push("/");
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">Onboarding · Step {step + 1} of 6</p>
        <div className="flex gap-1.5" aria-label={`Step ${step + 1} of 6`}>
          {STEPS.map((_, index) => (
            <span key={index} className={`h-1.5 flex-1 rounded-full ${index <= step ? "bg-accent" : "bg-muted"}`} />
          ))}
        </div>
      </div>
      <section className="space-y-3 rounded-xl border border-border bg-card p-6" aria-live="polite">
        <h1 className="text-2xl font-semibold tracking-tight">{current.title}</h1>
        <p className="text-sm leading-relaxed text-muted-foreground">{current.body}</p>
      </section>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="outline" type="button" disabled={step === 0} onClick={() => setStep((value) => Math.max(0, value - 1))}>Back</Button>
        <div className="flex gap-2">
          <Button variant="ghost" type="button" onClick={finish}>Finish later</Button>
          {step < STEPS.length - 1 ? (
            <Button type="button" onClick={() => setStep((value) => Math.min(STEPS.length - 1, value + 1))}>Next</Button>
          ) : (
            <Button type="button" onClick={finish}>Go to Home</Button>
          )}
        </div>
      </div>
    </div>
  );
}
