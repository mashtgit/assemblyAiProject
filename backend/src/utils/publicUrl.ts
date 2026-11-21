import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export type HostLookup = (hostname: string) => Promise<string[]>;

function normalizedHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

function isPublicIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = parts;
  return !(
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function isPublicIpv6(address: string): boolean {
  const value = address.toLowerCase();
  if (value.startsWith("::")) return false;
  const first = Number.parseInt(value.split(":", 1)[0] || "0", 16);
  if (!Number.isFinite(first)) return false;
  return !(
    (first & 0xfe00) === 0xfc00 || // unique-local fc00::/7
    (first & 0xffc0) === 0xfe80 || // link-local fe80::/10
    (first & 0xffc0) === 0xfec0 || // deprecated site-local fec0::/10
    (first & 0xff00) === 0xff00 || // multicast ff00::/8
    value.startsWith("2001:db8:")  // documentation range
  );
}

function isPublicAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return isPublicIpv4(address);
  if (version === 6) return isPublicIpv6(address);
  return false;
}

export function isPublicHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return false;
    const host = normalizedHost(url);
    if (!host) return false;
    if (isIP(host)) return isPublicAddress(host);
    if (["localhost", "local", "internal"].includes(host)) return false;
    if ([".localhost", ".local", ".internal", ".lan", ".home"].some((suffix) => host.endsWith(suffix))) return false;
    return true;
  } catch {
    return false;
  }
}

const defaultLookup: HostLookup = async (hostname) => {
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  return addresses.map((entry) => entry.address);
};

export async function assertPublicHttpsUrl(value: string, resolveHost: HostLookup = defaultLookup): Promise<void> {
  if (!isPublicHttpsUrl(value)) throw new Error("baseUrl must be an HTTPS public host");
  const host = normalizedHost(new URL(value));
  if (isIP(host)) return;
  const addresses = await resolveHost(host);
  if (!addresses.length || addresses.some((address) => !isPublicAddress(address))) {
    throw new Error("baseUrl must resolve only to a public host");
  }
}
