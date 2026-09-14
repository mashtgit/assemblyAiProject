export function normalizeOptParam(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

// ponytail: CNAM coverage is US-only (NANP = +1...); skip Lookup for the rest without a request.
export function isNanp(e164: string): boolean {
  return /^\+1\d{7,14}$/.test(e164);
}

export function shouldLookupCallerName(
  callerName: string | null,
  callerNameLookupFlag: boolean,
  fromE164: string,
): boolean {
  return callerName === null && callerNameLookupFlag === true && isNanp(fromE164);
}

export function parseCallPrice(data: { price?: unknown; price_unit?: unknown }): {
  cost: string; costUnit: string | null;
} | null {
  if (typeof data.price !== "string" || data.price === "") return null;
  return {
    cost: data.price,
    costUnit: typeof data.price_unit === "string" && data.price_unit !== "" ? data.price_unit : null,
  };
}

export type DirectionFilter = "all" | "inbound" | "outbound";

export function parseDirectionParam(v: unknown): DirectionFilter {
  if (v === undefined || v === null || v === "") return "all";
  if (v === "inbound" || v === "outbound") return v;
  const err = new Error(`invalid direction: ${String(v)}`) as Error & { code?: string };
  err.code = "invalid_direction";
  throw err;
}
