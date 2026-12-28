import { describe, expect, it } from "vitest";
import { toDriverUrl } from "@/server/db/url";

describe("MySQL 8 password authentication", () => {
  it("allows public key retrieval for a password login on this machine", () => {
    expect(toDriverUrl("mysql://u:p@127.0.0.1:3306/db")).toBe(
      "mariadb://u:p@127.0.0.1:3306/db?allowPublicKeyRetrieval=true",
    );
    expect(toDriverUrl("mysql://u:p@localhost/db?connectionLimit=5")).toContain(
      "?connectionLimit=5&allowPublicKeyRetrieval=true",
    );
  });

  it("never adds it for a remote host, and respects an explicit choice", () => {
    expect(toDriverUrl("mysql://u:p@db.example.test/db")).not.toContain("allowPublicKeyRetrieval");
    expect(toDriverUrl("mysql://u:p@127.0.0.1/db?allowPublicKeyRetrieval=false")).toBe(
      "mariadb://u:p@127.0.0.1/db?allowPublicKeyRetrieval=false",
    );
  });
});
