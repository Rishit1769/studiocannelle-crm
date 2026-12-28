import { getGeneral } from "@/server/services/workspace/general";
import { getPrismaClient } from "@/server/db";
import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { requireActiveAdmin } from "@/server/permissions";
import { TrashClient } from "./trash-client";
import { WorkTrash } from "@/components/work/WorkTrash";

export const dynamic = "force-dynamic";

export default async function TrashPage() {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  const admin = requireActiveAdmin(session);

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Trash</h1>
        <p className="text-muted-foreground text-sm">
          Signed in as {admin.name}. Soft-deleted records stay here for {(await getGeneral(await getPrismaClient())).trashRetentionDays} days and can be
          restored while their parent record is visible. Permanent deletion requires explicit
          confirmation and your password.
        </p>
      </div>
      <TrashClient />
      <WorkTrash />
    </div>
  );
}
