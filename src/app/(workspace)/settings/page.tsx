import Link from "next/link";
import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { requireActiveAdmin } from "@/server/permissions";
import { getPrismaClient } from "@/server/db";
import { getSettingsView } from "@/server/services/workspace";
import { GeneralSettings } from "@/components/work/GeneralSettings";
import { MembersAdmin } from "@/components/work/MembersAdmin";
import { SettingsClient } from "./settings-client";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  const admin = requireActiveAdmin(session);
  const prisma = await getPrismaClient();
  const initial = await getSettingsView(prisma, { userId: admin.userId });

  return (
    <div className="space-y-6">
      <SettingsClient initial={initial} />
      <GeneralSettings />
      <MembersAdmin />
      <nav aria-label="More settings" className="flex flex-wrap gap-4 text-sm">
        <Link className="underline" href="/settings/notifications">Notifications and reminders</Link>
        <Link className="underline" href="/settings/templates">Service templates</Link>
        <Link className="underline" href="/settings/email-templates">Email templates</Link>
        <Link className="underline" href="/settings/integrations">Integrations</Link>
        <Link className="underline" href="/settings/activity">Audit history and failed jobs</Link>
      </nav>
    </div>
  );
}
