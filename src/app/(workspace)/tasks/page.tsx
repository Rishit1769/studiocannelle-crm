import { TasksClient } from "@/components/work/TasksClient";

export const dynamic = "force-dynamic";

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  return <TasksClient initialTaskId={params.task ?? ""} initialNew={params.new === "1"} initialClientId={params.clientId ?? ""} />;
}
