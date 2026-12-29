import { redirect } from "next/navigation";
import { getPasswordChangeSession, getServerSession } from "@/server/auth/server";
import { AppShell } from "@/components/layout/app-shell";
import type { ReactNode } from "react";
import { GeneralProvider } from "@/components/layout/general-provider";
import { getPrismaClient } from "@/server/db";
import { getGeneral } from "@/server/services/workspace/general";

export const dynamic = "force-dynamic";

export async function generateMetadata() {
  return { title: (await getGeneral(await getPrismaClient())).studioName };
}

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession();
  if (!session) redirect((await getPasswordChangeSession()) ? "/change-password" : "/sign-in");

  const general = await getGeneral(await getPrismaClient());

  return (
    <GeneralProvider value={general}>
      <AppShell session={{ name: session.name, email: session.email }}>{children}</AppShell>
    </GeneralProvider>
  );
}
