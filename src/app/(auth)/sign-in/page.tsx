import type { Metadata } from "next";
import Link from "next/link";
import { studioNameForPublicPage } from "../studio-name";
import { SignInForm } from "./sign-in-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `Sign in — ${await studioNameForPublicPage()}` };
}

export default async function SignInPage() {
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
          {await studioNameForPublicPage()}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">Sign in</h1>
        <p className="text-sm text-muted-foreground">
          Private workspace access for invited studio members only.
        </p>
      </div>
      <SignInForm />
      <p className="text-sm text-muted-foreground">
        Need help signing in?{" "}
        <Link className="underline underline-offset-4" href="/recover">
          Account recovery
        </Link>
      </p>
    </div>
  );
}
