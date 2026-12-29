import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getPasswordChangeSession } from "@/server/auth/server";
import { SignOutButton } from "../../(workspace)/sign-out-button";
import { studioNameForPublicPage } from "../studio-name";
import { PasswordSetupForm } from "../password-setup-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `Change password — ${await studioNameForPublicPage()}` };
}

export default async function ChangePasswordPage() {
  if (!(await getPasswordChangeSession())) redirect("/sign-in");

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
          {await studioNameForPublicPage()}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Choose a new password</h1>
        <p className="text-sm text-muted-foreground">
          You are using the default password. Change it to open your workspace.
        </p>
      </div>
      <PasswordSetupForm
        endpoint="/api/auth/change-password"
        submitLabel="Change password"
        successMessage="Your password has been changed."
        continueHref="/"
        continueLabel="Continue to workspace"
      />
      <SignOutButton />
    </div>
  );
}
