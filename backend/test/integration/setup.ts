// Guard for integration tests: TEST_DATABASE_URL must point at an isolated
// test database. Prod/dev targets are rejected so no test can ever mutate
// `railway` (prod) or `callmax_dev` (shared dev).

const PROD_LOOKING: RegExp[] = [
  /callmax_dev/i,
  /\/railway\b/i,
  /altaria\.proxy\.rlwy\.net/i,
];

function maskCredentials(url: string): string {
  return url.replace(/:[^:@/]+@/, ":***@");
}

export function assertIsolatedTestDb(url: string): void {
  for (const re of PROD_LOOKING) {
    if (re.test(url)) {
      throw new Error(
        `TEST_DATABASE_URL must be an isolated test database, got: ${maskCredentials(url)}`,
      );
    }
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
