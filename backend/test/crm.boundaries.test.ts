import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const FORBIDDEN = /\b(auto_service|beauty_salon|vehicles?|repair[_-]orders|vehicleId|makes)\b/i;

const src = (rel: string) => fileURLToPath(new URL(`../src/crm/${rel}`, import.meta.url));

function collectTsFiles(target: string): string[] {
  if (statSync(target).isFile()) return [target];
  return readdirSync(target, { withFileTypes: true }).flatMap((entry) => {
    const full = `${target}/${entry.name}`;
    if (entry.isDirectory()) return collectTsFiles(full);
    return entry.name.endsWith(".ts") ? [full] : [];
  });
}

function scan(paths: string[], pattern: RegExp): string[] {
  const offenders: string[] = [];
  for (const file of paths) {
    const lines = readFileSync(file, "utf8").split(/\r?\n/);
    lines.forEach((line, i) => {
      if (pattern.test(line)) offenders.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  return offenders;
}

describe("CRM core/template boundaries", () => {
  const coreFiles = [...collectTsFiles(src("core")), src("index.ts")];

  it("keeps template keys, modules, makes and template logic out of core", () => {
    expect(scan(coreFiles, FORBIDDEN)).toEqual([]);
  });

  it("keeps industry branching out of core appointments service", () => {
    expect(scan([src("core/services/appointments.ts")], /\bindustry\s*===/)).toEqual([]);
  });

  it("keeps template identifiers out of core businesses routes", () => {
    expect(scan([src("core/routes/businesses.routes.ts")], /\b(repairOrder|vehicle)\w*\b/i)).toEqual([]);
  });
});
