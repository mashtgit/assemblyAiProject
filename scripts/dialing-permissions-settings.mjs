// Fetch Twilio Voice Dialing Permissions Settings (subaccount inheritance flag).
// Docs: https://www.twilio.com/docs/voice/api/dialingpermissions-settings-resource
// Usage:
//   node scripts/dialing-permissions-settings.mjs
// Creds: TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN from env or backend/.env

import { readFileSync } from 'node:fs';

function fromEnvFile(key) {
  try {
    const env = readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
    return env.match(new RegExp(`^${key}=(.+)$`, 'm'))?.[1]?.trim();
  } catch {}
}

const accountSid = process.env.TWILIO_ACCOUNT_SID || fromEnvFile('TWILIO_ACCOUNT_SID');
const authToken = process.env.TWILIO_AUTH_TOKEN || fromEnvFile('TWILIO_AUTH_TOKEN');
if (!accountSid || !authToken) {
  console.error('TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN not found (env or backend/.env)');
  process.exit(1);
}
const auth = 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64');

const args = process.argv.slice(2);
if (args.some((a) => a.startsWith('['))) {
  console.error('Remove the square brackets: e.g. node scripts/dialing-permissions-settings.mjs');
  process.exit(1);
}

const res = await fetch('https://voice.twilio.com/v1/Settings', {
  headers: { authorization: auth },
});
const data = await res.json().catch(() => null);
if (!res.ok) {
  console.error(`Dialing Permissions Settings request failed ${res.status}:`, JSON.stringify(data, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(data, null, 2));
