import { CallsListClient } from "@/components/calls/CallsListClient";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstValue(value: string | string[] | undefined): string {
  if (Array.isArray(value)) return value[0] ?? "";
  return value ?? "";
}

export default async function CallsPage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const clientId = firstValue(params.clientId).trim().slice(0, 191);
  const unseenRaw = firstValue(params.unseen).toLowerCase();
  const unseen = unseenRaw === "true" || unseenRaw === "1";
  const pageRaw = Number.parseInt(firstValue(params.page), 10);
  const page = Number.isFinite(pageRaw) && pageRaw >= 1 ? pageRaw : 1;
  return <CallsListClient initialClientId={clientId} initialUnseen={unseen} initialPage={page} />;
}
