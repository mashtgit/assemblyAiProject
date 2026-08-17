type ClassValue = string | false | null | undefined | Record<string, boolean>;

export default function cn(...values: ClassValue[]): string {
  const parts: string[] = [];
  for (const v of values) {
    if (!v) continue;
    if (typeof v === "string") {
      parts.push(v);
    } else {
      for (const [k, on] of Object.entries(v)) {
        if (on) parts.push(k);
      }
    }
  }
  return parts.join(" ");
}