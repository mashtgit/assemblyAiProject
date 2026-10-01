// List AssemblyAI sessions for a given agent, resolved by our DB agent NAME.
// Usage: node scripts/list-agent-sessions.mjs <agentName> [limit]
//   node scripts/list-agent-sessions.mjs alexandra
//   node scripts/list-agent-sessions.mjs alexandra 25
//
// Same geo caveats as list-aai-agents.mjs: AAI_HOST selects the view
// (agents.assemblyai.com = geo default, agents.eu.assemblyai.com = EU),
// DATABASE_URL env overrides backend/.env (which now points at DEV callmax_dev).
// For PROD rows: DATABASE_URL=postgresql://postgres:<PWD>@altaria.proxy.rlwy.net:52182/railway ...
//
// Flow: DB name -> assemblyAgentId -> GET /v1/sessions?agent_id=<uuid>&limit=N
// Sessions live on the AssemblyAI side (created automatically per call).

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const { PrismaClient } = require('@prisma/client');

const agentName = process.argv[2];
const limit = Number(process.argv[3] ?? 10);
if (!agentName) {
  console.error('Usage: node scripts/list-agent-sessions.mjs <agentName> [limit]');
  process.exit(1);
}

// ASSEMBLYAI_API_KEY from env or backend/.env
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

const p = new PrismaClient();
try {
  const agent = await p.agent.findFirst({
    where: { name: agentName },
    select: { id: true, name: true, assemblyAgentId: true, status: true },
  });
  if (!agent) {
    console.error(`Agent "${agentName}" not found in DB`);
    process.exit(1);
  }
  console.log(`Agent: ${agent.name} [${agent.id}] status=${agent.status}`);
  if (!agent.assemblyAgentId) {
    console.log('  not published (no assemblyAgentId) — no sessions possible');
    process.exit(0);
  }
  console.log(`  assemblyAgentId: ${agent.assemblyAgentId}\n`);

  // fetch sessions for this remote agent
  const aaiHost = process.env.AAI_HOST || 'agents.assemblyai.com';
  console.log(`AAI host: ${aaiHost} (geo-routed default; EU = agents.eu.assemblyai.com)\n`);
  const url = new URL(`https://${aaiHost}/v1/sessions`);
  url.searchParams.set('agent_id', agent.assemblyAgentId);
  url.searchParams.set('limit', String(limit));

  const res = await fetch(url, { headers: { authorization: apiKey } });
  if (!res.ok) {
    console.error(`GET /v1/sessions failed ${res.status}: ${await res.text()}`);
    process.exit(1);
  }
  const { sessions = [], has_more = false } = await res.json();

  if (!sessions.length) {
    console.log('No sessions for this agent yet.');
  } else {
    console.log(`Last ${sessions.length} session(s)${has_more ? ' (has_more)' : ''}:`);
    for (const s of sessions) {
      const dur = s.duration_seconds != null ? `${s.duration_seconds.toFixed(1)}s` : '-';
      const when = s.created_at ? new Date(s.created_at).toISOString().replace('T', ' ').slice(0, 19) : '-';
      const end = s.ended_at ? new Date(s.ended_at).toISOString().slice(11, 19) : '-';
      console.log(`  ${s.id}  ${when} -> ${end}  ${dur}  ${s.status}${s.public_close_reason ? ` (${s.public_close_reason})` : ''}`);
    }
    console.log(`\nArtifacts (audio/timeline/metadata): GET https://${aaiHost}/v1/sessions/<session_id>`);
  }
} finally {
  await p.$disconnect();
}
