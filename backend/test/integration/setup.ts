// Guard for integration tests: TEST_DATABASE_URL must point at an isolated
// test database. The rule is by DATABASE NAME, not by host: the isolated test
// database shares the Railway instance with prod, but it is a separate
// database. `railway` (prod) and `callmax_dev` (shared dev) are rejected.

const PROD_DATABASES = ["railway", "callmax_dev"];
const TEST_DB_SUFFIX = "_test";

function maskCredentials(url: string): string {
  return url.replace(/:[^:@/]+@/, ":***@");
}

function databaseName(url: string): string {
  const withoutQuery = url.split(/[?#]/)[0];
  const parts = withoutQuery.split("/");
  return parts[parts.length - 1] ?? "";
}

export function assertIsolatedTestDb(url: string): void {
  const db = databaseName(url);
  if (!db || PROD_DATABASES.includes(db) || !db.endsWith(TEST_DB_SUFFIX)) {
    throw new Error(
      `TEST_DATABASE_URL must be an isolated test database, got: ${maskCredentials(url)}`,
    );
  }
}

/** Validated URL, or null (with a visible warning) when unset — tests skip then. */
export function testDatabaseUrl(): string | null {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    console.warn(
      "[integration] TEST_DATABASE_URL is not set — integration DB tests are skipped",
    );
    return null;
  }
  assertIsolatedTestDb(url);
  return url;
}
