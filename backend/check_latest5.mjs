import { PrismaClient } from '@prisma/client';

const p = new PrismaClient();
const calls = await p.call.findMany({
  orderBy: { createdAt: 'desc' },
  take: 10,
  include: { agent: { select: { name: true } } },
});

if (!calls.length) {
  console.log('No Call rows yet.');
} else {
  for (const c of calls) {
    console.log(
      `${c.twilioCallSid ?? '(none)'} ${c.createdAt.toISOString()} ${c.direction} ${c.from}->${c.to} status=${c.status} agent=${c.agent?.name ?? '-'}`,
    );
  }
}
await p.$disconnect();
