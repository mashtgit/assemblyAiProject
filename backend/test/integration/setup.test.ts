import { afterEach, describe, expect, it, vi } from "vitest";
import { assertIsolatedTestDb, testDatabaseUrl } from "./setup";

describe("assertIsolatedTestDb", () => {
  it("rejects the dev database name (callmax_dev)", () => {
    expect(() => assertIsolatedTestDb("postgresql://u:p@host/callmax_dev")).toThrow(
      /isolated test database/i,
    );
  });

  it("rejects the prod database name and proxy host (railway)", () => {
    expect(() =>
      assertIsolatedTestDb("postgresql://u:p@altaria.proxy.rlwy.net:52182/railway"),
    ).toThrow(/isolated test database/i);
  });

  it("accepts an isolated test database", () => {
    expect(() =>
      assertIsolatedTestDb("postgresql://u:p@localhost:5433/callmax_test"),
    ).not.toThrow();
  });

  it("accepts an isolated test database on the shared Railway instance", () => {
    expect(() =>
      assertIsolatedTestDb("postgresql://u:p@altaria.proxy.rlwy.net:52182/callmax_crm_test"),
    ).not.toThrow();
  });

  it("rejects any database name that is not marked as a test database", () => {
    expect(() => assertIsolatedTestDb("postgresql://u:p@host/some_database")).toThrow(
      /isolated test database/i,
    );
  });
});

describe("testDatabaseUrl", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("returns null with a visible warning when TEST_DATABASE_URL is unset", () => {
    vi.stubEnv("TEST_DATABASE_URL", "");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(testDatabaseUrl()).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("TEST_DATABASE_URL"));
  });

  it("returns the validated url when set", () => {
    vi.stubEnv("TEST_DATABASE_URL", "postgresql://u:p@localhost:5433/callmax_test");
    expect(testDatabaseUrl()).toBe("postgresql://u:p@localhost:5433/callmax_test");
  });
});
