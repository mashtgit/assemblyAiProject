// Caller name (CNAM) check for any external phone number (Twilio Lookup v2).
// Usage: node scripts/caller-name.mjs +14159929960  (E.164; can also pass without "+")
// Creds: TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN from env or backend/.env

import { readFileSync } from 'node:fs';

const number = process.argv[2];
if (!number) {
  console.error('Usage: node scripts/caller-name.mjs +14159929960');
  process.exit(1);
}

function fromEnvFile(key) {
  try {
    const env = readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
    return env.match(new RegExp(`^${key}=(.+)$`, 'm'))?.[1]?.trim();
  } catch {}
}

const sid = process.env.TWILIO_ACCOUNT_SID || fromEnvFile('TWILIO_ACCOUNT_SID');
const token = process.env.TWILIO_AUTH_TOKEN || fromEnvFile('TWILIO_AUTH_TOKEN');
if (!sid || !token) {
  console.error('TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN not found (env or backend/.env)');
  process.exit(1);
}

const url = `https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(number)}?Fields=caller_name`;
const res = await fetch(url, {
  headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64') },
});
const data = await res.json();
if (!res.ok) {
  console.error(`Lookup failed ${res.status}:`, JSON.stringify(data, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(data, null, 2));
