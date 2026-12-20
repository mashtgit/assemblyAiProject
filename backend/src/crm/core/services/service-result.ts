export type ServiceError = { status: number; error: string; code?: string; field?: string };
export type ServiceResult<T> = { ok: true; value: T } | { ok: false; error: ServiceError };

/** HTTP body for a service rejection: identical to the legacy route bodies. */
export function serviceErrorBody(error: ServiceError): { error: string; code?: string; field?: string } {
  const body: { error: string; code?: string; field?: string } = { error: error.error };
  if (error.code) body.code = error.code;
  if (error.field) body.field = error.field;
  return body;
}

export function reject<T>(status: number, error: string, code?: string, field?: string): ServiceResult<T> {
  const serviceError: ServiceError = { status, error };
  if (code) serviceError.code = code;
  if (field) serviceError.field = field;
  return { ok: false, error: serviceError };
}
