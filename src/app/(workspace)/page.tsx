import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { requireActiveAdmin } from "@/server/permissions";

export const dynamic = "force-dynamic";

export default async function WorkspaceEntryPage() {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  const admin = requireActiveAdmin(session);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Workspace ready</h1>
        <p className="text-muted-foreground">
          Signed in as {admin.name} with equal administrator access. CRM workflows are added in
          later Phase 1 slices.
        </p>
      </div>
      <dl className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">Health check</dt>
          <dd className="font-mono">
            <a className="underline underline-offset-4" href="/api/health">
              /api/health
            </a>
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Session</dt>
          <dd>Server-verified each request · expires after 8 hours</dd>
        </div>
      </dl>
    </div>
  );
}
