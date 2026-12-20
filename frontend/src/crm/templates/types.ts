import type { ComponentType, ReactNode } from "react";
import type { ConfigValidationError } from "../core/config";
import type { Appointment, Business, Contact, ModuleStatus } from "../core/types";

export type WorkspacePageProps = {
  business: Business;
  onUpdated: (business: Business) => void;
};

export type AppointmentListColumn = {
  header: string;
  render: (appointment: Appointment & Record<string, unknown>) => ReactNode;
};

export type AppointmentFormFieldsProps = {
  business: Business;
  contactId: string;
  serviceId: string;
  appointment: Appointment | null;
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
  disabled: boolean;
  modules: ModuleStatus[];
};

export type AppointmentSubmitContext = {
  business: Business;
  contactId: string;
  serviceId: string;
  values: Record<string, unknown>;
  modules: ModuleStatus[];
  mode: "create" | "move";
};

export type AppointmentUiExtension = {
  FormFields?: ComponentType<AppointmentFormFieldsProps>;
  initialValues?: (appointment: Appointment | null) => Record<string, unknown>;
  validateSubmit?: (ctx: AppointmentSubmitContext) => string | null;
  canSubmit?: (ctx: AppointmentSubmitContext) => boolean;
  allowEmptyService?: boolean;
  errorMessages?: Record<string, string>;
  list?: {
    load(ctx: { business: Business; modules: ModuleStatus[] }): Promise<unknown>;
    columns(data: unknown, ctx: { business: Business; modules: ModuleStatus[] }): AppointmentListColumn[];
  };
};

export type TemplateUiDefinition = {
  key: string;
  label: string;
  validateConfig?: (config: Record<string, unknown>) => ConfigValidationError[];
  nav?: readonly { path: string; label: string }[];
  modulePaths?: Record<string, string>;
  routes?: readonly { path: string; component: ComponentType<WorkspacePageProps> }[];
  contactSections?: readonly ComponentType<{ business: Business; contact: Contact }>[];
  appointments?: AppointmentUiExtension;
};
