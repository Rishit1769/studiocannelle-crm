import { describe, expect, it } from "vitest";
import {
  ALLOWED_ADMIN_IDENTITIES,
  normalizeEmail,
} from "@/server/auth/constants";
import { hashPassword, validatePassword, verifyPassword } from "@/server/auth/password";
import { generateOpaqueToken, hashAuthToken, sha256Hex } from "@/server/auth/tokens";

describe("auth allowlist and helpers", () => {
  it("pins exactly the four approved equal-admin identities", () => {
    expect(ALLOWED_ADMIN_IDENTITIES).toEqual([
      { name: "Rishit Singh", email: "rishit.singh@studio.xyz" },
      { name: "Harsheel Chawda", email: "harsheel.chawda@studio.xyz" },
      { name: "Raunak Singh", email: "raunak.singh@studio.xyz" },
      { name: "Navleen Malhotra", email: "navleen.malhotra@studio.xyz" },
    ]);
  });

  it("normalizes email addresses to trimmed lowercase", () => {
    expect(normalizeEmail("  Rishit.Singh@Studio.XYZ ")).toBe("rishit.singh@studio.xyz");
  });

  it("hashes opaque tokens and generates unique high-entropy tokens", async () => {
    const a = generateOpaqueToken();
    const b = generateOpaqueToken();
    expect(a).not.toBe(b);
    expect(a.length).toBeGreaterThanOrEqual(40);
    expect(await hashAuthToken(a)).toBe(await sha256Hex(a));
    expect(await hashAuthToken(a)).toHaveLength(64);
    expect(await hashAuthToken(a)).not.toBe(a);
  });
});

describe("password hashing and validation", () => {
  it("uses salted PBKDF2-SHA256 at 600k iterations and verifies constant-time compare", async () => {
    const password = "Correct-Horse-42!";
    const first = await hashPassword(password);
    const second = await hashPassword(password);
    expect(first).toMatch(/^pbkdf2_sha256\$600000\$[A-Za-z0-9_-]+\$[A-Za-z0-9_-]+$/);
    expect(first).not.toBe(second);
    await expect(verifyPassword(password, first)).resolves.toBe(true);
    await expect(verifyPassword(`${password}x`, first)).resolves.toBe(false);
    await expect(verifyPassword(password, "not-a-valid-hash")).resolves.toBe(false);
    await expect(verifyPassword(password, `${first}tampered`)).resolves.toBe(false);
  });

  it("enforces strong password rules", () => {
    expect(validatePassword("short")).not.toBeNull();
    expect(validatePassword("alllowercaseletters")).not.toBeNull();
    expect(validatePassword("ALLUPPERCASELETTERS")).not.toBeNull();
    expect(validatePassword("NoDigitsOrSymbolsHere")).not.toBeNull();
    expect(validatePassword("Valid-Password-42!")).toBeNull();
    expect(validatePassword(`${"A".repeat(129)}a1!`)).not.toBeNull();
  });
});
