// List / fetch Twilio Voice Recording Configurations (reusable recording settings).
// Docs: https://www.twilio.com/docs/configurations/recording-configuration-resource
// Usage:
//   node scripts/list-recording-configs.mjs                    # list (default pageSize 20)
//   node scripts/list-recording-configs.mjs --page-size=50     # list with page size
//   node scripts/list-recording-configs.mjs <configId>         # fetch one (voice_recordingconfiguration_...)
// Creds: TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN from env or backend/.env
// Note: resource only exists in us1 region.

import { readFileSync } from 'node:fs';

function fromEnvFile(key) {
  try {
    const env = readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
    return env.match(new RegExp(`^${key}=(.+)$`, 'm'))?.[1]?.trim() || undefined;
  } catch {}
}

const accountSid = process.env.TWILIO_ACCOUNT_SID || fromEnvFile('TWILIO_ACCOUNT_SID');
const authToken = process.env.TWILIO_AUTH_TOKEN || fromEnvFile('TWILIO_AUTH_TOKEN');
if (!accountSid || !authToken) {
  console.error('TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN not found (env or backend/.env)');
  process.exit(1);
}
const auth = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');

const BASE = 'https://voice.twilio.com/v2/Configurations/Recording';

const args = process.argv.slice(2);
if (args.some((a) => a.startsWith('['))) {
  console.error('Remove the square brackets: e.g. node scripts/list-recording-configs.mjs --page-size=50');
  process.exit(1);
}
const pageSizeArg = args.find((a) => a.startsWith('--page-size='));
const pageSize = pageSizeArg ? Number(pageSizeArg.split('=')[1]) : 20;
const id = args.find((a) => !a.startsWith('--'));

const url = id
  ? `${BASE}/${encodeURIComponent(id)}`
  : `${BASE}?pageSize=${Number.isFinite(pageSize) && pageSize > 0 ? Math.min(pageSize, 100) : 20}`;

const res = await fetch(url, { headers: { authorization: auth } });
const data = await res.json().catch(() => null);
if (!res.ok) {
  console.error(`Recording Configurations request failed ${res.status}:`, JSON.stringify(data, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(data, null, 2));
