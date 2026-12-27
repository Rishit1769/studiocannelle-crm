import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { SignOutButton } from "./sign-out-button";
import type { ReactNode } from "react";

export const dynamic = "force-dynamic";

export default async function WorkspaceLayout({ children }: { children: ReactNode }) {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");

  return (
    <div className="min-h-screen">
      <header className="border-b">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-6 py-4">
          <div>
            <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
              Studio CRM
            </p>
            <p className="text-sm">
              {session.name} · {session.email}
            </p>
          </div>
          <SignOutButton />
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-6 py-10">{children}</main>
    </div>
  );
}
