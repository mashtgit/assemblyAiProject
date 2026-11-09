// Diagnostic: list agents deployed in the AssemblyAI account (GET /v1/agents).
// Usage: node scripts/list-aai-agents.mjs [--json] [--full]   (from repo root; key from backend/.env)
//   --json  raw list records as JSON on stdout, no prose, no DB cross-check
//   --full  also GET /v1/agents/{id} per live agent (prompt, tools, voice)
//
// IMPORTANT: agents.assemblyai.com is GEO-ROUTED — the same key shows the EU
// store from EU geo and the US store from US geo (separate data!). The prod
// backend (Railway US-East) sees the US store; this PC (EU) sees the EU store.
//   AAI_HOST=agents.eu.assemblyai.com node scripts/list-aai-agents.mjs  # EU view (explicit)
//   AAI_HOST=agents.assemblyai.com node scripts/list-aai-agents.mjs      # geo default
// DB source: Prisma uses DATABASE_URL (real env wins over backend/.env, which
// now points at the DEV database callmax_dev). For PROD cross-check:
//   DATABASE_URL=postgresql://postgres:<PWD>@altaria.proxy.rlwy.net:52182/railway node scripts/list-aai-agents.mjs
//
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

// Which region view + which DB are we inspecting? (no secrets printed)
const aaiHost = process.env.AAI_HOST || 'agents.assemblyai.com';
let dbUrl = process.env.DATABASE_URL || '';
if (!dbUrl) {
  try {
    const env = readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
    dbUrl = env.match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim() || '';
  } catch {}
}
let dbLabel = '?';
try {
  const u = new URL(dbUrl);
  dbLabel = `${u.hostname}/${u.pathname.slice(1)}`;
} catch {}
console.log(`AAI host: ${aaiHost} | DB: ${dbLabel}\n`);

// --- remote agents (cursor pagination: real API returns {agents, has_more, response_metadata.next_cursor}) ---
const items = [];
let cursor = '';
for (let page = 0; page < 20; page++) {
  const url = new URL(`https://${aaiHost}/v1/agents`);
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

// --json: machine-readable output (raw list records + the DB cross-check), no prose
const json = process.argv.includes('--json');
// --full: fetch GET /v1/agents/{id} per agent for the full record (prompt, tools, voice)
const full = process.argv.includes('--full');

const details = new Map();
if (full) {
  for (const a of live) {
    const res = await fetch(`https://${aaiHost}/v1/agents/${a.id}`, {
      headers: { authorization: apiKey },
    });
    if (!res.ok) {
      console.error(`GET /v1/agents/${a.id} failed ${res.status}: ${await res.text()}`);
      continue;
    }
    details.set(a.id, await res.json());
  }
}

if (json) {
  console.log(
    JSON.stringify(
      {
        host: aaiHost,
        agents: live.map((a) => details.get(a.id) ?? a),
        deleted,
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

console.log(`AssemblyAI account: ${live.length} live agent(s), ${deleted.length} deleted\n`);
for (const a of live) {
  console.log(`  ${a.id}  ${a.name}  (updated ${a.updated_at})`);
  const d = details.get(a.id);
  if (d) {
    console.log(`      voice: ${d?.voice?.voice_id ?? '?'}  tools: ${d?.tools?.length ?? 0}`);
    console.log(`      prompt: ${(d?.system_prompt ?? '').slice(0, 120)}`);
  }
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
        : 'MISSING REMOTE (deleted, or lives in the other region — this host is geo-routed)'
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
