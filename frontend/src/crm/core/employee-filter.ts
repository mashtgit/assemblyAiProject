import type { Employee } from "./types";

export function serviceIdsOf(employee: Employee): string[] {
  return (employee.services ?? []).map((s) => s.serviceId);
}

/** «Not available» = без привязок: не показывается в записи никогда; с привязками — только для своих услуг. */
export function eligibleEmployees(employees: Employee[], serviceId: string): Employee[] {
  return employees.filter((e) => {
    const ids = serviceIdsOf(e);
    return ids.length > 0 && (!serviceId || ids.includes(serviceId));
  });
}
