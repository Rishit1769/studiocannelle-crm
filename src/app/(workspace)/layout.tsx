import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { AppShell } from "@/components/layout/app-shell";
import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  if (session.mustChangePassword) redirect("/change-password");

  return (
    <AppShell session={{ name: session.name, email: session.email }}>{children}</AppShell>
  );
}
