import { FollowUpsClient } from "@/components/work/FollowUpsClient";
export const dynamic = "force-dynamic";
export default async function FollowUpsPage({ searchParams }: { searchParams: Promise<{ ownerId?: string }> }) {
  return <FollowUpsClient ownerId={(await searchParams).ownerId} />;
}
