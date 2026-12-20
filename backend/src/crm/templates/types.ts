import type { Appointment, Prisma } from "@prisma/client";
import type { FastifyPluginAsync } from "fastify";
import type { Config } from "../../config.js";
import type { BusinessConfig } from "../core/settings/business-config.js";
import type { ConfigError } from "../core/settings/validators.js";
import type { ServiceError } from "../core/services/service-result.js";
import type { CrmToolDefinition, JsonSchemaProperty } from "../core/agent/tools/contract.js";

/** Fields the core service parses before handing off to a template hook. */
export type AppointmentWriteFields = {
  contactId: string;
  employeeId: string | null;
  serviceId: string | null;
};

export type AppointmentPrepareContext = {
  mode: "create" | "update";
  businessId: string;
  raw: Record<string, unknown>;
  fields: AppointmentWriteFields;
  current: Appointment | null;
  config: BusinessConfig | null;
};

export type AppointmentValidateContext = AppointmentPrepareContext & {
  values: AppointmentWriteFields & { startsAt: Date; endsAt: Date } & Record<string, unknown>;
};

export type TemplateAppointmentHooks = {
  prepareWrite?: (ctx: AppointmentPrepareContext) => Promise<{ extraData?: Record<string, unknown> } | { error: ServiceError }>;
  validateWrite?: (ctx: AppointmentValidateContext) => Promise<ServiceError | null>;
};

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
  appointments?: TemplateAppointmentHooks;
};
