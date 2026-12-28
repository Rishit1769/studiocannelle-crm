"use client";

import { Button } from "@/components/ui/button";
import { useEffect } from "react";
import Link from "next/link";

export default function WorkspaceError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Keep the console signal generic; no record data or credentials here.
    console.error("Workspace view failed to load.");
  }, [error]);

  return (
    <div className="rounded-lg border border-border bg-card p-6">
      <h1 className="text-lg font-semibold tracking-tight text-foreground">
        This view could not load
      </h1>
      <p className="mt-1 text-sm text-muted-foreground">
        The workspace data could not be reached. Your session is still active; try again or return
        to Home.
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button size="none"
          type="button"
          onClick={reset}
          className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Try again
        </Button>
        <Link
          href="/"
          className="text-sm font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Back to Home
        </Link>
      </div>
    </div>
  );
}
