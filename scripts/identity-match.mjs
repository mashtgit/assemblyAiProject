// Identity match check for a phone number (Twilio Lookup v2).
// Compares user-provided PII (name, address, DOB, national ID) against phone-based data.
// Usage: node scripts/identity-match.mjs +14159929960 FirstName=John LastName=Doe City="New York"
// Supported extra params (all optional): FirstName, LastName, AddressLine1, AddressLine2,
//   City, State, PostalCode, AddressCountryCode, NationalId, DateOfBirth, LastVerifiedDate
// Creds: TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN from env or backend/.env

import { readFileSync } from 'node:fs';

const [number, ...kv] = process.argv.slice(2);
if (!number) {
  console.error('Usage: node scripts/identity-match.mjs +14159929960 FirstName=John LastName=Doe');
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

const allowed = new Set(['FirstName', 'LastName', 'AddressLine1', 'AddressLine2', 'City', 'State',
  'PostalCode', 'AddressCountryCode', 'NationalId', 'DateOfBirth', 'LastVerifiedDate']);
const query = new URLSearchParams({ Fields: 'identity_match' });
for (const arg of kv) {
  const eq = arg.indexOf('=');
  const key = eq === -1 ? arg : arg.slice(0, eq);
  if (!allowed.has(key)) {
    console.error(`Unknown param "${key}". Allowed: ${[...allowed].join(', ')}`);
    process.exit(1);
  }
  query.set(key, eq === -1 ? '' : arg.slice(eq + 1));
}

const url = `https://lookups.twilio.com/v2/PhoneNumbers/${encodeURIComponent(number)}?${query}`;
const res = await fetch(url, {
  headers: { authorization: 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64') },
});
const data = await res.json();
if (!res.ok) {
  console.error(`Lookup failed ${res.status}:`, JSON.stringify(data, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(data, null, 2));
