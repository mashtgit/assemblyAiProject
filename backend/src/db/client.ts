import { PrismaClient } from "@prisma/client";

// Singleton PrismaClient — один инстанс на процесс.
export const prisma = new PrismaClient();
