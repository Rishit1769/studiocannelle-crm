import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getServerSession } from "@/server/auth/server";
import { ChangePasswordForm } from "./change-password-form";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Set a new password — Studio CRM" };

export default async function ChangePasswordPage() {
  const session = await getServerSession();
  if (!session) redirect("/sign-in");
  if (!session.mustChangePassword) redirect("/");

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
          Studio CRM
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Set a new password</h1>
        <p className="text-sm text-muted-foreground">
          You signed in with a temporary password. Choose your own password to continue.
        </p>
      </div>
      <ChangePasswordForm />
    </div>
  );
}
