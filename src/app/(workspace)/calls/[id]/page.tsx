import { CallNoteDetailClient } from "@/components/calls/CallNoteDetailClient";

export const dynamic = "force-dynamic";

type RouteParams = Promise<{ id: string }>;

export default async function CallNoteDetailPage({ params }: { params: RouteParams }) {
  const { id } = await params;
  return (
    <CallNoteDetailClient key={decodeURIComponent(id)} noteId={decodeURIComponent(id)} />
  );
}
