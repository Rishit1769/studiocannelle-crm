import { ProjectsClient } from "@/components/work/ProjectsClient";

export const dynamic = "force-dynamic";

export default async function ProjectsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const params = await searchParams;
  return <ProjectsClient initialNew={params.new === "1"} clientId={params.clientId ?? ""} />;
}
