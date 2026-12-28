import type { Metadata } from "next";
import Link from "next/link";
import { studioNameForPublicPage } from "../studio-name";
import { PasswordSetupForm } from "../password-setup-form";
import { RecoveryRequestForm } from "./recovery-request-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `Account recovery — ${await studioNameForPublicPage()}` };
}

export default async function RecoverPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
          {await studioNameForPublicPage()}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Account recovery</h1>
        <p className="text-sm text-muted-foreground">
          Recovery links are issued offline by a studio administrator after verifying your
          identity in person or through an approved channel. No email is sent and requests are
          not followed up automatically — contact your administrator directly.
        </p>
      </div>
      {token ? (
        <PasswordSetupForm
          endpoint="/api/auth/recover"
          token={token}
          submitLabel="Reset password"
          successMessage="Your password was reset and existing sessions were signed out."
        />
      ) : (
        <RecoveryRequestForm />
      )}
      <p className="text-sm text-muted-foreground">
        <Link className="underline underline-offset-4" href="/sign-in">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}
