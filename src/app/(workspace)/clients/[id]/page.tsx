import { notFound, redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { requireActiveAdmin } from "@/server/permissions";
import { getPrismaClient } from "@/server/db";
import { ClientServiceError, getClientDetail } from "@/server/services/clients";
import { getSettingsView } from "@/server/services/workspace";
import { resolveTimeZone } from "@/lib/validation/clients";
import { ClientDetailClient } from "@/components/clients/ClientDetailClient";

export const dynamic = "force-dynamic";

type RouteParams = Promise<{ id: string }>;

export default async function ClientDetailPage({ params }: { params: RouteParams }) {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  const admin = requireActiveAdmin(session);
  const { id } = await params;
  const clientId = decodeURIComponent(id);
  const prisma = await getPrismaClient();

  let initialClient;
  try {
    const result = await getClientDetail(prisma, clientId);
    initialClient = result.client;
  } catch (error) {
    if (error instanceof ClientServiceError && error.status === 404) {
      notFound();
    }
    throw error;
  }

  const settings = await getSettingsView(prisma, { userId: admin.userId });

  return (
    <ClientDetailClient
      initialClient={initialClient}
      initialTimeZone={resolveTimeZone(settings.user.timezone)}
    />
  );
}
