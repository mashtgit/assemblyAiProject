// List installed Twilio Marketplace Add-ons.
// Usage: node scripts/list-installed-addons.mjs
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

const response = await fetch('https://marketplace.twilio.com/v1/InstalledAddOns', {
  headers: {
    authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
  },
});
const data = await response.json().catch(() => null);

if (!response.ok) {
  console.error(`Installed Add-ons request failed ${response.status}:`, JSON.stringify(data, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(data, null, 2));
