import { CalendarClient } from "@/components/work/CalendarClient";

export const dynamic = "force-dynamic";

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  const prefill =
    params.new === "1" || params.callLogId
      ? { clientId: params.clientId, callLogId: params.callLogId, title: params.title }
      : null;
  return <CalendarClient prefill={prefill} initialEventId={params.event ?? ""} />;
}
