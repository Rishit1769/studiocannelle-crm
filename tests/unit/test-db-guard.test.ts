import { describe, expect, it } from "vitest";
import { assertSafeTestDatabaseUrl } from "../../scripts/test-db/guard";

describe("assertSafeTestDatabaseUrl", () => {
  it("accepts a loopback _test database URL", () => {
    expect(assertSafeTestDatabaseUrl("mysql://root@127.0.0.1:3306/studiocanelle_test")).toBe(
      "mysql://root@127.0.0.1:3306/studiocanelle_test",
    );
  });

  it("requires TEST_DATABASE_URL", () => {
    expect(() => assertSafeTestDatabaseUrl(undefined)).toThrow(/required/i);
    expect(() => assertSafeTestDatabaseUrl("  ")).toThrow(/required/i);
  });

  it("rejects non-test database names", () => {
    expect(() => assertSafeTestDatabaseUrl("mysql://root@127.0.0.1:3306/studiocanelle")).toThrow(
      /must end in "_test"/i,
    );
    expect(() =>
      assertSafeTestDatabaseUrl("mysql://root@127.0.0.1:3306/studiocanelle_production_test"),
    ).toThrow(/production/i);
  });

  it("rejects non-loopback hosts and non-MySQL schemes", () => {
    expect(() => assertSafeTestDatabaseUrl("mysql://root@db.example.com:3306/studiocanelle_test")).toThrow(
      /loopback/i,
    );
    expect(() => assertSafeTestDatabaseUrl("postgresql://root@127.0.0.1:5432/studiocanelle_test")).toThrow(
      /unsupported scheme/i,
    );
  });

  it("rejects encoded backticks and slashes in database names", () => {
    expect(() =>
      assertSafeTestDatabaseUrl("mysql://root@127.0.0.1:3306/studiocanelle%60_test"),
    ).toThrow(/must match|ASCII/i);
    expect(() =>
      assertSafeTestDatabaseUrl("mysql://root@127.0.0.1:3306/studiocanelle%2Ffoo_test"),
    ).toThrow(/must match|ASCII|invalid/i);
  });

  it("rejects connection-redirecting query parameters", () => {
    expect(() =>
      assertSafeTestDatabaseUrl(
        "mysql://root@127.0.0.1:3306/studiocanelle_test?socketPath=/tmp/mysql.sock",
      ),
    ).toThrow(/query/i);
    expect(() =>
      assertSafeTestDatabaseUrl("mysql://root@127.0.0.1:3306/studiocanelle_test?ssl=true"),
    ).toThrow(/query/i);
  });
});
