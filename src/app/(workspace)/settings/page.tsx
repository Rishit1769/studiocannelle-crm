import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { requireActiveAdmin } from "@/server/permissions";
import { getPrismaClient } from "@/server/db";
import { getSettingsView } from "@/server/services/workspace";
import { SettingsClient } from "./settings-client";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  const admin = requireActiveAdmin(session);
  const prisma = await getPrismaClient();
  const initial = await getSettingsView(prisma, { userId: admin.userId });

  return <SettingsClient initial={initial} />;
}
