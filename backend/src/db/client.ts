import { PrismaClient } from "@prisma/client";

// Singleton PrismaClient — one instance per process.
export const prisma = new PrismaClient();
