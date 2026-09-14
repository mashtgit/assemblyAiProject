import { readFileSync } from 'node:fs';

// Функция для чтения переменных из .env
function fromEnvFile(key) {
  try {
    const env = readFileSync(new URL('../backend/.env', import.meta.url), 'utf8');
    return env.match(new RegExp(`^${key}=(.+)$`, 'm'))?.[1]?.trim();
  } catch {
    return undefined;
  }
}

// Получаем SID и токен из env или .env
const accountSid = process.env.TWILIO_ACCOUNT_SID || fromEnvFile('TWILIO_ACCOUNT_SID');
const authToken = process.env.TWILIO_AUTH_TOKEN || fromEnvFile('TWILIO_AUTH_TOKEN');
if (!accountSid || !authToken) {
  console.error('TWILIO_ACCOUNT_SID / TWILIO_AUTH_TOKEN not found (env or backend/.env)');
  process.exit(1);
}

// Официальный endpoint Twilio Marketplace для установленных Add-ons:
// GET https://marketplace.twilio.com/v1/InstalledAddOns (ListInstalledAddOn)
// Каталог доступных — /v1/AvailableAddOns. Пути /v1/AddOns не существует (404 20404).
const url = 'https://marketplace.twilio.com/v1/InstalledAddOns';

const response = await fetch(url, {
  headers: {
    authorization: 'Basic ' + Buffer.from(`${accountSid}:${authToken}`).toString('base64'),
    'content-type': 'application/json'
  },
});
const data = await response.json().catch(() => null);

if (!response.ok) {
  console.error(`Installed Add-ons request failed ${response.status}:`, JSON.stringify(data, null, 2));
  process.exit(1);
}

console.log(JSON.stringify(data, null, 2));