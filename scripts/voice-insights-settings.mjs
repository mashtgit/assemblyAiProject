// Fetch Twilio Voice Insights Settings (Advanced Features / Voice Trace).
// Docs: https://www.twilio.com/docs/voice/voice-insights/api/call/voice-insights-settings-resource
// Usage:
//   node scripts/voice-insights-settings.mjs                 # own account
//   node scripts/voice-insights-settings.mjs <SubaccountSid>  # subaccount (AC...)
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
  console.error('Remove the square brackets: e.g. node scripts/voice-insights-settings.mjs ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx');
  process.exit(1);
}
const subaccountSid = args.find((a) => !a.startsWith('--'));
if (subaccountSid && !/^AC[a-fA-F0-9]{32}$/.test(subaccountSid)) {
  console.error('SubaccountSid must look like AC + 32 hex chars');
  process.exit(1);
}

const url = new URL('https://insights.twilio.com/v1/Voice/Settings');
if (subaccountSid) url.searchParams.set('SubaccountSid', subaccountSid);

const res = await fetch(url, { headers: { authorization: auth } });
const data = await res.json().catch(() => null);
if (!res.ok) {
  console.error(`Voice Insights Settings request failed ${res.status}:`, JSON.stringify(data, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(data, null, 2));
