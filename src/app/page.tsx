export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col justify-center gap-6 px-6 py-16">
      <div className="space-y-2">
        <p className="text-sm font-medium tracking-wide text-muted-foreground uppercase">
          Studio CRM
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">Foundation ready</h1>
        <p className="text-muted-foreground">
          The runtime foundation is running. Workspace navigation and CRM workflows are added in
          later phases.
        </p>
      </div>
      <dl className="grid gap-3 rounded-lg border p-4 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">Health check</dt>
          <dd className="font-mono">
            <a className="underline underline-offset-4" href="/api/health">
              /api/health
            </a>
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Runtime</dt>
          <dd>Next.js App Router · Cloudflare Workers</dd>
        </div>
      </dl>
    </main>
  );
}
