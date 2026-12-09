import { defineConfig } from "vitest/config";

// Integration tests only. They must opt in via TEST_DATABASE_URL
// (see test/integration/setup.ts); the default `npm test` run also picks
// these files up, and they self-skip when the variable is unset.
export default defineConfig({
  test: {
    include: ["test/integration/**/*.test.ts"],
    environment: "node",
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
