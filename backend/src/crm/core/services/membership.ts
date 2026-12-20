import { prisma } from "../../../db/client.js";

export type Membership = {
  businessId: string;
  userId: string;
  role: string;
  business: { id: string; name: string; industry: string; config: unknown };
};

export async function requireMembership(businessId: string, userId: string): Promise<Membership | null> {
  return prisma.businessMember.findFirst({ where: { businessId, userId }, include: { business: true } });
}
