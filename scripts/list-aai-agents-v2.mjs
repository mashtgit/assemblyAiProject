// v2: find deployed AssemblyAI voice agents ACROSS ALL REGIONS, not just the geo-routed default.
//
// WHY v2 exists (2026-10-01): agent ids are NOT shared between region hosts.
// `GET https://agents.assemblyai.com/v1/agents` is GEO-ROUTED — it returns whichever
// store your egress IP resolves to. Our 4 agents (anna, aLexandra, marina2, valentina)
// live in the US store and are ONLY visible at `agents.us.assemblyai.com`.
// The bare host returned `{"agents":[]}` and GET-by-id returned 404 `agent_not_found`
// for a live, call-answering agent. Docs: /faq/do-you-offer-servers-in-the-eu
// (`agents.eu.assemblyai.com`), /voice-agents/voice-agent-api/test-with-cekura
// ("Agent ids aren't shared between region hosts").
//
// So: probe ALL hosts, merge by id, cross-check the DB(s).
//   node scripts/list-aai-agents-v2.mjs [--json] [--full] [--db <DATABASE_URL>] [--db-prod <PROD_DATABASE_URL>]
//
// --db   inspect a specific DB (default: DATABASE_URL, else backend/.env — usually the EMPTY dev callmax_dev!)
// --db-prod second DB to cross-check in the same run (or env PROD_DATABASE_URL).
//        Prod via TCP proxy, e.g. --db-prod "postgresql://postgres:<PWD>@altaria.proxy.rlwy.net:52182/railway"
//        Without it you get the classic false "orphan": remote agent exists, but the default DB is dev.
// --full GET /v1/agents/{id} per agent on its own region host (prompt/tools/voice)
// --json raw records, no prose, no DB cross-check

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../backend/package.json', import.meta.url));

// The bare host is geo-routed, so it can only ever show ONE region's store.
// Probe the explicit hosts too — that is where the agents actually are.
const HOSTS = ['agents.us.assemblyai.com', 'agents.eu.assemblyai.com', 'agents.assemblyai.com'];

const args = process.argv.slice(2);
const json = args.includes('--json');
const full = args.includes('--full');
const dbArg = args.indexOf('--db');
const prodArg = args.indexOf('--db-prod');

function readEnvFile() {
  try {
    return readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
  } catch {
    return '';
  }
}
const envFile = readEnvFile();

let apiKey = process.env.ASSEMBLYAI_API_KEY || envFile.match(/^ASSEMBLYAI_API_KEY=(.+)$/m)?.[1]?.trim();
if (!apiKey) {
  console.error('ASSEMBLYAI_API_KEY not found (env or backend/.env)');
  process.exit(1);
}

// --- collect agents per host (cursor pagination) ---
async function listOn(host) {
  const found = [];
  let cursor = '';
  let authFailed = false;
  for (let page = 0; page < 20; page++) {
    const url = new URL(`https://${host}/v1/agents`);
    url.searchParams.set('limit', '100');
    if (cursor) url.searchParams.set('cursor', cursor);
    const res = await fetch(url, { headers: { authorization: apiKey } });
    if (res.status === 401) {
      authFailed = true;
      break;
    }
    if (!res.ok) {
      console.error(`  ${host}: GET /v1/agents -> ${res.status} ${(await res.text()).slice(0, 120)}`);
      break;
    }
    // docs say {items:[...]}; the live API returns {agents:[...]} — accept both
    const data = await res.json();
    found.push(...(data.agents ?? data.items ?? []));
    cursor = data.response_metadata?.next_cursor ?? '';
    if (!data.has_more || !cursor) break;
  }
  return { found, authFailed };
}

const perHost = new Map();
for (const host of HOSTS) {
  const { found, authFailed } = await listOn(host);
  perHost.set(host, found);
  console.error(`${host}: ${authFailed ? '401 (key not entitled)' : found.length + ' agent(s)'}`);
}

// merge by id, remember every host an id was seen on
const byId = new Map();
for (const [host, list] of perHost) {
  for (const a of list) {
    const cur = byId.get(a.id);
    if (cur) cur.hosts.add(host);
    else byId.set(a.id, { ...a, hosts: new Set([host]) });
  }
}

const live = [...byId.values()].filter((a) => !a.deleted_at);
const deleted = [...byId.values()].filter((a) => a.deleted_at);

if (json) {
  console.log(
    JSON.stringify(
      {
        hosts: HOSTS,
        agents: live.map((a) => ({ ...a, hosts: [...a.hosts] })),
        deleted: deleted.map((a) => ({ ...a, hosts: [...a.hosts] })),
      },
      null,
      2,
    ),
  );
  process.exit(0);
}

console.log(`\nAssemblyAI account: ${live.length} live agent(s), ${deleted.length} deleted\n`);
for (const a of live) {
  // each id lives on exactly one region host — use it for --full
  const host = a.hosts.values().next().value;
  console.log(`  ${a.id}  ${a.name}  (updated ${a.updated_at}, host ${host})`);
}

// --full: details from the host that actually knows the id
if (full) {
  for (const a of live) {
    for (const host of a.hosts) {
      const res = await fetch(`https://${host}/v1/agents/${a.id}`, { headers: { authorization: apiKey } });
      if (!res.ok) {
        console.log(`  ${a.name}: GET on ${host} -> ${res.status}`);
        continue;
      }
      const d = await res.json();
      console.log(`\n  ${a.name} (${host})`);
      console.log(`    voice:   ${d?.voice?.voice_id ?? '?'}`);
      console.log(`    greeting: ${JSON.stringify(d?.greeting ?? null)}`);
      console.log(`    tools:   ${(d?.tools ?? []).map((t) => t.name).join(', ') || '(none)'}`);
      console.log(`    llm:     ${(d?.llm ?? []).map((l) => l.model).join(', ') || '(managed)'}`);
      console.log(`    audio:   in=${d?.input?.format?.encoding}@${d?.input?.format?.sample_rate} out=${d?.output?.format?.encoding}@${d?.output?.format?.sample_rate}`);
      console.log(`    prompt:  ${(d?.system_prompt ?? '').slice(0, 160)}`);
      break;
    }
  }
  console.log('');
}

// --- cross-check vs DBs: default (dev) + prod side by side in one run ---
// (default alone was misleading: backend/.env points at the EMPTY dev callmax_dev,
//  so every prod agent looked like an "orphan with NO DB row")
const dbTargets = [
  { tag: 'DB', url: dbArg >= 0 ? args[dbArg + 1] : process.env.DATABASE_URL || envFile.match(/^DATABASE_URL=(.+)$/m)?.[1]?.trim() || '' },
  { tag: 'PROD', url: prodArg >= 0 ? args[prodArg + 1] : process.env.PROD_DATABASE_URL || '' },
].filter((t) => t.url);
if (!dbTargets.length) {
  console.log('(no DATABASE_URL and no --db / --db-prod / PROD_DATABASE_URL — skipping DB cross-check)');
  process.exit(0);
}

const { PrismaClient } = require('@prisma/client');
const remoteIds = new Set(live.map((a) => a.id));
for (const t of dbTargets) {
  let label = '?';
  try {
    const u = new URL(t.url);
    label = `${u.hostname}/${u.pathname.slice(1)}`;
  } catch {}
  console.log(`\n== ${t.tag} cross-check: ${label} ==`);
  process.env.DATABASE_URL = t.url;
  const p = new PrismaClient();
  try {
    const dbAgents = await p.agent.findMany({ select: { id: true, name: true, assemblyAgentId: true, status: true } });
    console.log(`DB: ${dbAgents.length} agent row(s)`);
    if (!dbAgents.length) console.log('(empty — if you expected prod rows here, pass --db-prod "<prod DATABASE_URL>")');
    for (const a of dbAgents) {
      const tag = !a.assemblyAgentId
        ? 'no assemblyAgentId (draft, not published)'
        : remoteIds.has(a.assemblyAgentId)
          ? 'OK (remote exists)'
          : 'MISSING REMOTE — id is region-scoped or the agent was deleted';
      console.log(`  ${a.name} [${a.id}] ${a.assemblyAgentId ?? '-'} -> ${tag}`);
    }
    const dbRemote = new Set(dbAgents.map((a) => a.assemblyAgentId).filter(Boolean));
    const orphans = live.filter((a) => !dbRemote.has(a.id));
    if (orphans.length) {
      console.log(`\nRemote agents with NO ${t.tag} row (${orphans.length}):`);
      for (const a of orphans) console.log(`  ${a.id}  ${a.name}  (${[...a.hosts].join(',')})`);
    }
  } finally {
    await p.$disconnect();
  }
}