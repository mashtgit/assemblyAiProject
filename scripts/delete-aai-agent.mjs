// Delete one AssemblyAI voice agent by id: DELETE /v1/agents/{id} -> 204.
// Usage: node scripts/delete-aai-agent.mjs [assemblyAgentId]   (from repo root; key from backend/.env)
//   Вставь реальный id ВНИЗУ в assemblyAgentId, либо передай аргументом.
//   AAI_HOST=agents.us.assemblyai.com node scripts/delete-aai-agent.mjs <id>  # один хост
//   Без AAI_HOST скрипт пробует все хосты (id привязаны к региону, см. list-aai-agents-v2.mjs).

import { readFileSync } from 'node:fs';

// --- ВСТАВЬ СЮДА реальный id агента ---
const assemblyAgentId = "xxxxxxxxx";

const argId = process.argv[2];
const agentId = (argId || assemblyAgentId).trim();
if (!agentId || agentId === "xxxxxxxxx") {
  console.error('Укажи id: вставь в assemblyAgentId внизу файла или передай аргументом: node scripts/delete-aai-agent.mjs <assemblyAgentId>');
  process.exit(1);
}

function readEnvFile() {
  try {
    return readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
  } catch {
    return '';
  }
}
const envFile = readEnvFile();
const apiKey = process.env.ASSEMBLYAI_API_KEY || envFile.match(/^ASSEMBLYAI_API_KEY=(.+)$/m)?.[1]?.trim();
if (!apiKey) {
  console.error('ASSEMBLYAI_API_KEY not found (env or backend/.env)');
  process.exit(1);
}

const hosts = process.env.AAI_HOST
  ? [process.env.AAI_HOST]
  : ['agents.us.assemblyai.com', 'agents.eu.assemblyai.com', 'agents.assemblyai.com'];

let deleted = false;
for (const host of hosts) {
  const res = await fetch(`https://${host}/v1/agents/${agentId}`, {
    method: 'DELETE',
    headers: { authorization: apiKey },
  });
  if (res.status === 204 || res.status === 200) {
    console.log(`DELETED ${agentId} on ${host}`);
    deleted = true;
    break;
  }
  if (res.status === 404) {
    console.log(`not found on ${host} (404) — пробую следующий регион...`);
    continue;
  }
  console.error(`${host}: DELETE failed ${res.status}: ${(await res.text()).slice(0, 200)}`);
  process.exit(1);
}
if (!deleted) {
  console.error(`Agent ${agentId} не найден ни на одном хосте (${hosts.join(', ')}) — уже удалён или id из другого региона.`);
  process.exit(1);
}
