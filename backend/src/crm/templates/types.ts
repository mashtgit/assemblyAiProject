import type { Prisma } from "@prisma/client";
import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../../config.js";
import type { BusinessConfig } from "../core/settings/business-config.js";
import type { ConfigError } from "../core/settings/validators.js";
import type { CrmToolDefinition, JsonSchemaProperty } from "../core/agent/tools/contract.js";

/**
 * One registered industry template. The registry in `templates/index.ts` is the
 * sole aggregation point: folders must not import the registry or the core
 * appointment/executor/voice modules (avoids cycles).
 */
export type TemplateDefinition = {
  key: string;
  label: string;
  /** Fresh (deep-cloned) defaults each call; never carries the timezone. */
  defaultConfig: () => Omit<BusinessConfig, "timezone"> & Record<string, unknown>;
  services: readonly { name: string; durationMinutes: number }[];
  modules: readonly string[];
  routes?: readonly FastifyPluginAsync<{ config: Config }>[];
  validateConfig?: (config: Record<string, unknown>) => ConfigError | null;
  businessInfo?: (business: { config: unknown }) => Record<string, unknown>;
  agentTools?: readonly CrmToolDefinition[];
  extendAgentTools?: Record<
    string,
    {
      descriptionSuffix?: string;
      parameters?: Record<string, JsonSchemaProperty>;
      required?: readonly string[];
    }
  >;
  cleanupBeforeAppointments?: (tx: Prisma.TransactionClient, businessId: string) => Promise<void>;
  cleanupAfterAppointments?: (tx: Prisma.TransactionClient, businessId: string) => Promise<void>;
};
