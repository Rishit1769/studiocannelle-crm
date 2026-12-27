import { execFileSync } from "node:child_process";

/**
 * Run the isolated fixture CLI under tsx (so the generated Node Prisma client
 * loads correctly) against the guarded `_test` database. Output is captured,
 * never logged, and contains only synthetic fixture metadata.
 */
export function fixture<T>(command: string, payload: unknown): T {
  const raw = execFileSync(
    "pnpm",
    ["exec", "tsx", "tests/e2e/helpers/fixture-cli.ts", command, JSON.stringify(payload)],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  const line = raw.trim().split("\n").pop() ?? "";
  return JSON.parse(line) as T;
}
