import "dotenv/config";
import { getAppBaseUrl } from "@/server/auth/config";
import { normalizeEmail } from "@/server/auth/constants";
import {
  addMember,
  deactivateUser,
  issueInviteToken,
  issueRecoveryToken,
  resetUserAccess,
  revokeSessionsForUser,
  setTemporaryPassword,
} from "@/server/auth/service";
import { createNodePrismaClient } from "@/server/db/node-client";

/**
 * Controlled offline administrator command. Every mutating command requires
 * a matching --confirm-* flag, representing deliberate administrator
 * confirmation after verifying the member's identity out of band.
 *
 * Token-bearing links are printed to stdout once for hand delivery only and
 * are never stored in audit metadata or application logs.
 */
const USAGE = `Usage: pnpm auth:admin <command> [options]

Commands:
  list                                      List members (no secrets)
  add --email <email> --name <name> --confirm-add
  invite --email <email> --confirm-issue-invite
  recovery --email <email> --confirm-issue-recovery
  reset --email <email> --confirm-reset
  deactivate --email <email> --confirm-deactivate
  revoke-sessions --email <email> --confirm-revoke-sessions
  set-temp-password --email <email> --password <temp> --confirm-set-temp-password
`;

function getOption(args: string[], name: string): string | null {
  const index = args.indexOf(name);
  if (index === -1) return null;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) return null;
  return value;
}

function requireEmail(args: string[]): string {
  const email = getOption(args, "--email");
  if (!email) throw new Error("--email is required.");
  const normalized = normalizeEmail(email);
  if (!normalized) throw new Error("--email must not be empty.");
  return normalized;
}

function requireConfirm(args: string[], flag: string): void {
  if (!args.includes(flag)) throw new Error(`Refusing without explicit ${flag} confirmation.`);
}

function printLink(kind: "activate" | "recover", token: string): void {
  const base = getAppBaseUrl();
  console.log("\nSingle-use link (hand deliver securely; it is not logged):");
  console.log(`${base}/${kind}?token=${encodeURIComponent(token)}`);
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || command === "-h") {
    console.log(USAGE);
    return;
  }
  const url = process.env.DIRECT_DATABASE_URL?.trim();
  if (!url) throw new Error("DIRECT_DATABASE_URL is required for the controlled admin runner.");
  const prisma = createNodePrismaClient(url);

  try {
    switch (command) {
      case "list": {
        const users = await prisma.user.findMany({
          select: { id: true, email: true, name: true, role: true, state: true, activatedAt: true },
          orderBy: { email: "asc" },
        });
        for (const user of users) {
          console.log(
            `${user.email}\t${user.name}\t${user.role}\t${user.state}\t${
              user.activatedAt ? user.activatedAt.toISOString() : "-"
            }`,
          );
        }
        break;
      }
      case "add": {
        requireConfirm(args, "--confirm-add");
        const email = requireEmail(args);
        const name = getOption(args, "--name");
        if (!name) throw new Error("--name is required.");
        const user = await addMember(prisma, { email, name });
        console.log(`Added pending member ${user.email}. Issue an invitation link next.`);
        break;
      }
      case "invite": {
        requireConfirm(args, "--confirm-issue-invite");
        const email = requireEmail(args);
        const issued = await issueInviteToken(prisma, { email });
        console.log(`Invitation issued for ${issued.email}; expires ${issued.expiresAt.toISOString()}.`);
        printLink("activate", issued.token);
        break;
      }
      case "recovery": {
        requireConfirm(args, "--confirm-issue-recovery");
        const email = requireEmail(args);
        const issued = await issueRecoveryToken(prisma, { email });
        console.log(`Recovery link issued for ${issued.email}; expires ${issued.expiresAt.toISOString()}.`);
        printLink("recover", issued.token);
        break;
      }
      case "reset": {
        requireConfirm(args, "--confirm-reset");
        const email = requireEmail(args);
        const issued = await resetUserAccess(prisma, { email });
        console.log(
          `Account reset for ${issued.email}: sessions revoked and recovery link issued; expires ${issued.expiresAt.toISOString()}.`,
        );
        printLink("recover", issued.token);
        break;
      }
      case "deactivate": {
        requireConfirm(args, "--confirm-deactivate");
        const email = requireEmail(args);
        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) throw new Error("Member not found.");
        const updated = await deactivateUser(prisma, { userId: user.id });
        console.log(`Member ${updated.email} is now ${updated.state}.`);
        break;
      }
      case "revoke-sessions": {
        requireConfirm(args, "--confirm-revoke-sessions");
        const email = requireEmail(args);
        const user = await prisma.user.findUnique({ where: { email } });
        if (!user) throw new Error("Member not found.");
        const count = await revokeSessionsForUser(prisma, { userId: user.id });
        console.log(`Revoked ${count} active session(s) for ${user.email}.`);
        break;
      }
      case "set-temp-password": {
        requireConfirm(args, "--confirm-set-temp-password");
        const email = requireEmail(args);
        const temporaryPassword = getOption(args, "--password");
        if (!temporaryPassword) throw new Error("--password is required.");
        const result = await setTemporaryPassword(prisma, { email, temporaryPassword });
        console.log(
          `Temporary password set (hashed) for ${result.email}; a new password is required at next sign-in.`,
        );
        break;
      }
      default:
        console.log(USAGE);
        process.exitCode = 1;
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(`Admin command failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
});
