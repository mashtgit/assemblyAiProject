import type { FastifyPluginAsync } from "fastify";
import { appointmentsRoutes } from "./routes/appointments.routes.js";
import type { Config } from "../config.js";
import { businessesRoutes } from "./routes/businesses.routes.js";
import { contactsRoutes } from "./routes/contacts.routes.js";
import { employeesRoutes } from "./routes/employees.routes.js";
import { journalRoutes } from "./routes/journal.routes.js";
import { servicesRoutes } from "./routes/services.routes.js";
import { vehiclesRoutes } from "./routes/vehicles.routes.js";
import { treatmentsRoutes } from "./modules/beauty/treatments.routes.js";
import { repairOrdersRoutes } from "./modules/auto/repair-orders.routes.js";

export const crmRoutes: FastifyPluginAsync<{ config: Config }> = async (app, { config }) => {
  await app.register(businessesRoutes, { config });
  await app.register(contactsRoutes, { config });
  await app.register(employeesRoutes, { config });
  await app.register(servicesRoutes, { config });
  await app.register(vehiclesRoutes, { config });
  await app.register(journalRoutes, { config });
  await app.register(appointmentsRoutes, { config });
  await app.register(treatmentsRoutes, { config });
  await app.register(repairOrdersRoutes, { config });
};
