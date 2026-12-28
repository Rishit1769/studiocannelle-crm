import type { Metadata } from "next";
import Link from "next/link";
import { studioNameForPublicPage } from "../studio-name";
import { PasswordSetupForm } from "../password-setup-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `Activate account — ${await studioNameForPublicPage()}` };
}

export default async function ActivatePage({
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
        <h1 className="text-2xl font-semibold tracking-tight">Activate account</h1>
        <p className="text-sm text-muted-foreground">
          Set a password to activate your invited studio account.
        </p>
      </div>
      {token ? (
        <PasswordSetupForm
          endpoint="/api/auth/activate"
          token={token}
          submitLabel="Activate account"
          successMessage="Your account is active. You can sign in now."
        />
      ) : (
        <p role="alert" className="text-sm text-destructive">
          This link is invalid or has expired.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        <Link className="underline underline-offset-4" href="/sign-in">
          Back to sign in
        </Link>
      </p>
    </div>
  );
}
