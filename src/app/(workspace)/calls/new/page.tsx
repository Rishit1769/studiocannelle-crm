import { NewCallNoteClient } from "@/components/calls/NewCallNoteClient";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export default async function NewCallNotePage({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const rawClientId = params.clientId;
  const clientId = (Array.isArray(rawClientId) ? rawClientId[0] : rawClientId ?? "")
    .trim()
    .slice(0, 191);
  return <NewCallNoteClient initialClientId={clientId} />;
}
