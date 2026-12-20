import type { FastifyInstance } from "fastify";
import type { Config } from "../../config.js";
import { appointmentsRoutes } from "./routes/appointments.routes.js";
import { businessesRoutes } from "./routes/businesses.routes.js";
import { contactsRoutes } from "./routes/contacts.routes.js";
import { employeesRoutes } from "./routes/employees.routes.js";
import { journalRoutes } from "./routes/journal.routes.js";
import { servicesRoutes } from "./routes/services.routes.js";

export async function registerCoreRoutes(app: FastifyInstance, config: Config): Promise<void> {
  await app.register(businessesRoutes, { config });
  await app.register(contactsRoutes, { config });
  await app.register(employeesRoutes, { config });
  await app.register(servicesRoutes, { config });
  await app.register(journalRoutes, { config });
  await app.register(appointmentsRoutes, { config });
}
