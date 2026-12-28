import { ProjectDetail } from "@/components/work/ProjectDetail";

export const dynamic = "force-dynamic";

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  return <ProjectDetail id={(await params).id} />;
}
