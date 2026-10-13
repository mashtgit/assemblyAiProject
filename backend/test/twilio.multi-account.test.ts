import { readFileSync } from "node:fs";
import { test, expect } from "vitest";

const schemaUrl = new URL("../prisma/schema.prisma", import.meta.url);
const migUrl = new URL("../prisma/migrations/20261012_multi_subaccount/migration.sql", import.meta.url);

test("schema allows N accounts per user", () => {
  const s = readFileSync(schemaUrl, "utf8");
  expect(s).toMatch(/@@unique\(\[userId,\s*accountSid\]\)/);
  expect(s).not.toMatch(/userId\s+String\s+@unique/);
  expect(readFileSync(migUrl, "utf8")).toMatch(/DROP INDEX IF EXISTS "TwilioAccount_userId_key"/);
});
