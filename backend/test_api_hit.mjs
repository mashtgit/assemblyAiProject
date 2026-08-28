import { PrismaClient } from '@prisma/client';

// Simulates a Twilio voice webhook POST to verify our /twilio/voice handler + DB row creation
// without needing Twilio credentials. Set BACKEND_URL to point at local or remote backend.
const p = new PrismaClient();
const backend = process.env.BACKEND_URL || 'http://localhost:3000';
const sid = 'TEST' + Date.now();
const from = process.env.FROM || '+14143386255';
const to = process.env.TO || '+14143386255';

const body = new URLSearchParams({ CallSid: sid, From: from, To: to, CallStatus: 'in-progress' });
console.log(`POST ${backend}/twilio/voice as Twilio (sid=${sid} ${from}->${to})`);

const res = await fetch(`${backend}/twilio/voice`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  body: body.toString(),
});
const twiml = await res.text();
console.log(`webhook responded HTTP ${res.status}, twiml length ${twiml.length}`);

await new Promise((r) => setTimeout(r, 1500));
const row = await p.call.findUnique({
  where: { twilioCallSid: sid },
  include: { agent: { select: { name: true } } },
});
console.log('DB Call row:', row ? JSON.stringify(row) : 'NOT CREATED — webhook did not reach backend');
await p.$disconnect();
