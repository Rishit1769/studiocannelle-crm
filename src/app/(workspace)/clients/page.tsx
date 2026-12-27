import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { requireActiveAdmin } from "@/server/permissions";
import { getPrismaClient } from "@/server/db";
import { getSettingsView } from "@/server/services/workspace";
import {
  CLIENT_SORTS,
  CLIENT_STAGES,
  CLIENT_VIEWS,
  PRIORITIES,
  resolveTimeZone,
} from "@/lib/validation/clients";
import {
  ClientsListClient,
  type ClientListQueryState,
} from "@/components/clients/ClientsListClient";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

function pickOption(raw: string, options: readonly string[], fallback: string): string {
  return options.includes(raw) ? raw : fallback;
}

export default async function ClientsPage({ searchParams }: { searchParams: SearchParams }) {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  const admin = requireActiveAdmin(session);
  const params = await searchParams;
  const prisma = await getPrismaClient();
  const settings = await getSettingsView(prisma, { userId: admin.userId });

  const pageRaw = Number.parseInt(firstValue(params.page), 10);
  const initialQuery: ClientListQueryState = {
    view: pickOption(firstValue(params.view), CLIENT_VIEWS, "all"),
    search: firstValue(params.search).trim().slice(0, 100),
    stage: pickOption(firstValue(params.stage), CLIENT_STAGES, ""),
    ownerId: firstValue(params.ownerId).trim().slice(0, 191),
    priority: pickOption(firstValue(params.priority), PRIORITIES, ""),
    sort: pickOption(firstValue(params.sort), CLIENT_SORTS, "createdAt"),
    order: firstValue(params.order) === "asc" ? "asc" : "desc",
    page: Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1,
  };

  return (
    <ClientsListClient
      initialQuery={initialQuery}
      initialTimeZone={resolveTimeZone(settings.user.timezone)}
    />
  );
}
