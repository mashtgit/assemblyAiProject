// Diagnostic: list agents deployed in the AssemblyAI account (GET /v1/agents).
// Usage: node scripts/list-aai-agents.mjs  (from repo root; key from backend/.env)
// Cross-checks each remote agent against our DB Agent rows by assemblyAgentId.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
// resolve deps from backend/node_modules (no package.json at repo root)
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');

// --- read ASSEMBLYAI_API_KEY from backend/.env (gitignored, dev key) ---
let apiKey = process.env.ASSEMBLYAI_API_KEY;
if (!apiKey) {
  try {
    const env = readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
    apiKey = env.match(/^ASSEMBLYAI_API_KEY=(.+)$/m)?.[1]?.trim();
  } catch {}
}
if (!apiKey) {
  console.error('ASSEMBLYAI_API_KEY not found (env or backend/.env)');
  process.exit(1);
}

// --- remote agents (cursor pagination: real API returns {agents, has_more, response_metadata.next_cursor}) ---
const items = [];
let cursor = '';
for (let page = 0; page < 20; page++) {
  const url = new URL('https://agents.assemblyai.com/v1/agents');
  url.searchParams.set('limit', '100');
  if (cursor) url.searchParams.set('cursor', cursor);
  const res = await fetch(url, {
    headers: { authorization: apiKey },
  });
  if (!res.ok) {
    console.error(`GET /v1/agents failed ${res.status}: ${await res.text()}`);
    process.exit(1);
  }
  // docs say {items:[...]}, real API returns {agents:[...]} — accept both
  const data = await res.json();
  items.push(...(data.agents ?? data.items ?? []));
  cursor = data.response_metadata?.next_cursor ?? '';
  if (!data.has_more || !cursor) break;
}
const live = items.filter((a) => !a.deleted_at);
const deleted = items.filter((a) => a.deleted_at);

console.log(`AssemblyAI account: ${live.length} live agent(s), ${deleted.length} deleted\n`);
for (const a of live) {
  console.log(`  ${a.id}  ${a.name}  (updated ${a.updated_at})`);
}

// --- cross-check vs DB (Agent.assemblyAgentId) ---
const p = new PrismaClient();
try {
  const dbAgents = await p.agent.findMany({
    select: { id: true, name: true, assemblyAgentId: true },
  });
  const remoteIds = new Set(live.map((a) => a.id));
  console.log(`\nDB: ${dbAgents.length} agent row(s)`);
  for (const a of dbAgents) {
    const tag = a.assemblyAgentId
      ? remoteIds.has(a.assemblyAgentId)
        ? 'OK (remote exists)'
        : 'MISSING REMOTE (deleted in AssemblyAI?)'
      : 'no assemblyAgentId (draft, not published)';
    console.log(`  ${a.name} [${a.id}] -> ${tag}`);
  }
  const dbRemote = new Set(dbAgents.map((a) => a.assemblyAgentId).filter(Boolean));
  const orphans = live.filter((a) => !dbRemote.has(a.id));
  if (orphans.length) {
    console.log(`\nRemote agents with NO DB row (${orphans.length}) — orphans, candidates for cleanup:`);
    for (const a of orphans) console.log(`  ${a.id}  ${a.name}`);
  }
} finally {
  await p.$disconnect();
}
