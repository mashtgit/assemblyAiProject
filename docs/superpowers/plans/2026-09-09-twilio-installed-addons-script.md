# Twilio Installed Add-ons Script Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a root-level ESM script that lists Twilio Marketplace Installed Add-ons and prints the complete JSON response.

**Architecture:** The script is a thin CLI wrapper around Twilio's `GET /v1/InstalledAddOns` endpoint. It follows the credential-loading and error-output conventions already used by the other scripts in `scripts/`, so no shared helper or new dependency is needed.

**Tech Stack:** Node.js ESM, built-in `fetch`, `Buffer`, and `fs.readFileSync`.

---

### Task 1: Add the Installed Add-ons CLI script

**Files:**
- Create: `scripts/list-installed-addons.mjs`
- Modify: none
- Test: no separate test file; verify syntax and the live CLI entry point

- [ ] **Step 1: Create the minimal script**

```js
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

const url = 'https://marketplace.twilio.com/v1/InstalledAddOns';
const response = await fetch(url, {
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
```

- [ ] **Step 2: Verify syntax**

Run:

```bash
node --check scripts/list-installed-addons.mjs
```

Expected: exit code `0` and no syntax-error output.

- [ ] **Step 3: Verify the CLI entry point**

Run:

```bash
node scripts/list-installed-addons.mjs
```

Expected: a pretty-printed JSON object containing `installed_add_ons` and `meta`, or a concise credential/API error on failure. The script must not print either credential.

- [ ] **Step 4: Commit only when explicitly requested**

```bash
git add scripts/list-installed-addons.mjs
git commit -m "feat: list twilio installed add-ons"
```

Do not run the commit step automatically.
