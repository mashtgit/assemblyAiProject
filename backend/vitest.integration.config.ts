import { defineConfig } from "vitest/config";

// Integration tests only. They must opt in via TEST_DATABASE_URL
// (see test/integration/setup.ts); the default `npm test` run also picks
// these files up, and they self-skip when the variable is unset.
export default defineConfig({
  test: {
    include: ["test/integration/**/*.test.ts"],
    // Files share the single isolated test DB and some assert global row
    // counts; run them sequentially so seeded rows can't leak across files.
    fileParallelism: false,
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // Any test touching the default Prisma client must hit the isolated test
    // database, never dev (`callmax_dev`) or prod (`railway`).
    env: process.env.TEST_DATABASE_URL
      ? { DATABASE_URL: process.env.TEST_DATABASE_URL }
      : {},
  },
});
