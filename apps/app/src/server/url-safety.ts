import { ServiceError } from "./services/errors";

export type DnsLookup = (hostname: string) => Promise<string[]>;

const BLOCKED_HOSTNAMES = new Set(["localhost", "localhost.localdomain", "ip6-localhost"]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa"];

function parseIpv4(host: string): [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value < 0 || value > 255) return null;
    octets.push(value);
  }
  const [a, b, c, d] = octets;
  if (a === undefined || b === undefined || c === undefined || d === undefined) return null;
  return [a, b, c, d];
}

function isPrivateIpv4(octets: [number, number, number, number]): boolean {
  const [a, b] = octets;
  if (a === 0) return true; // 0.0.0.0/8 ("this network")
  if (a === 10) return true; // 10.0.0.0/8 (RFC 1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local & cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC 1918)
  if (a === 192 && b === 0 && octets[2] === 0) return true; // 192.0.0.0/24 (IETF protocol)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC 1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmarking)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6(raw: string): number[] | null {
  const withoutZone = raw.split("%")[0]?.toLowerCase() ?? "";
  if (!withoutZone.includes(":")) return null;

  // Handle trailing dotted IPv4 segment like ::ffff:127.0.0.1
  let address = withoutZone;
  const lastColon = address.lastIndexOf(":");
  const tail = address.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIpv4(tail);
    if (!v4) return null;
    const hi = ((v4[0] << 8) | v4[1]).toString(16);
    const lo = ((v4[2] << 8) | v4[3]).toString(16);
    address = `${address.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = address.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const groups = [...left, ...Array<string>(Math.max(0, missing)).fill("0"), ...right];
  if (groups.length !== 8) return null;
  const words: number[] = [];
  for (const group of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
    words.push(Number.parseInt(group, 16));
  }
  return words;
}

function ipv4FromWords(hi: number, lo: number): [number, number, number, number] {
  return [(hi >> 8) & 0xff, hi & 0xff, (lo >> 8) & 0xff, lo & 0xff];
}

/** True for loopback, private, link-local, cloud-metadata, CGNAT, multicast and reserved IPs. */
export function isPrivateOrReservedIp(ip: string): boolean {
  const cleaned = ip
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (!cleaned) return true;

  const v4 = parseIpv4(cleaned);
  if (v4) return isPrivateIpv4(v4);

  const words = expandIpv6(cleaned);
  if (!words) return false;
  const [w0 = 0, w1 = 0, w2 = 0, w3 = 0, w4 = 0, w5 = 0, w6 = 0, w7 = 0] = words;

  const allZero = words.every((word) => word === 0);
  if (allZero) return true; // ::
  if (
    w0 === 0 &&
    w1 === 0 &&
    w2 === 0 &&
    w3 === 0 &&
    w4 === 0 &&
    w5 === 0 &&
    w6 === 0 &&
    w7 === 1
  ) {
    return true; // ::1
  }

  // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96)
  if (w0 === 0 && w1 === 0 && w2 === 0 && w3 === 0 && w4 === 0 && (w5 === 0xffff || w5 === 0)) {
    return isPrivateIpv4(ipv4FromWords(w6, w7));
  }
  // NAT64 well-known prefix (64:ff9b::/96)
  if (w0 === 0x0064 && w1 === 0xff9b && w2 === 0 && w3 === 0 && w4 === 0 && w5 === 0) {
    return isPrivateIpv4(ipv4FromWords(w6, w7));
  }
  // 6to4 (2002::/16) embeds an IPv4 address in words[1..2]
  if (w0 === 0x2002) {
    return isPrivateIpv4(ipv4FromWords(w1, w2));
  }

  if ((w0 & 0xfe00) === 0xfc00) return true; // fc00::/7 (unique local)
  if ((w0 & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
  if ((w0 & 0xff00) === 0xff00) return true; // ff00::/8 (multicast)
  if (w0 === 0x0100 && w1 === 0 && w2 === 0 && w3 === 0) return true; // discard-only
  return false;
}

/** Whether a URL points to a public host (not localhost, internal Docker/LAN names, or private IPs). */
export function isPublicUrl(value: string, options: { allowHttp?: boolean } = {}): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  const protocolOk =
    url.protocol === "https:" || (options.allowHttp === true && url.protocol === "http:");
  if (!protocolOk) return false;
  if (url.username || url.password) return false;

  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;

  if (host.startsWith("[") && host.endsWith("]")) {
    return !isPrivateOrReservedIp(host);
  }
  if (BLOCKED_HOSTNAMES.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return false;
  }
  // Single-label hostnames (e.g. "postgres", "redis", "metadata") are never public internet hosts.
  if (!host.includes(".")) return false;
  // Reject non-dotted integer / hex IPv4 aliases if a runtime URL parser left them uncanonicalized.
  if (/^(0x[0-9a-f]+|\d+)$/i.test(host)) return false;
  if (parseIpv4(host)) return !isPrivateOrReservedIp(host);
  return true;
}

/** Whether Stripe or an external service can safely reach this URL (public https only). */
export function isPublicHttpsUrl(value: string): boolean {
  return isPublicUrl(value, { allowHttp: false });
}

async function defaultNodeLookup(hostname: string): Promise<string[]> {
  try {
    const dns = await import("node:dns/promises");
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    return records.map((record) => record.address);
  } catch (error) {
    // On runtimes without node:dns (e.g. Cloudflare Workers), fall back to static hostname checks.
    if (error && typeof error === "object" && "code" in error) {
      const code = String((error as { code?: unknown }).code);
      if (code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND") return [];
    }
    throw error;
  }
}

/**
 * Validates an outbound URL statically and (when DNS lookup is enabled) verifies that none of the
 * resolved IP addresses fall in private/reserved/metadata ranges (mitigates DNS rebinding SSRF).
 */
export async function assertSafeOutboundUrl(
  value: string,
  options: { allowHttp?: boolean; resolveDns?: boolean; lookup?: DnsLookup } = {},
): Promise<URL> {
  if (!isPublicUrl(value, { allowHttp: options.allowHttp })) {
    throw new ServiceError(
      "unsafe_url",
      "URL must be a public HTTPS address (private, local, and reserved hosts are not allowed)",
      400,
    );
  }
  const url = new URL(value);
  const host = url.hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.+$/, "");
  if (parseIpv4(host) || host.includes(":")) return url;

  const lookup = options.lookup ?? (options.resolveDns ? defaultNodeLookup : undefined);
  if (!lookup) return url;

  let addresses: string[];
  try {
    addresses = await lookup(host);
  } catch {
    throw new ServiceError("unreachable_host", "Could not resolve host", 400);
  }
  if (addresses.some((address) => isPrivateOrReservedIp(address))) {
    throw new ServiceError(
      "unsafe_url",
      "URL resolves to a private or reserved network address",
      400,
    );
  }
  return url;
}

/** Safe, non-leaky failure summary for outbound webhook attempts. */
export function safeOutboundErrorMessage(error: unknown): string {
  if (error instanceof ServiceError) return error.message;
  if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
    return "Request timed out";
  }
  return "Connection failed";
}

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | { address: string; family: number }[],
  family?: number,
) => void;

const familyOf = (address: string) => (address.includes(":") ? 6 : 4);

/**
 * A `net` lookup for outbound sockets that resolves the name and refuses to connect when any
 * address is private or reserved. The socket connects to exactly the addresses checked here,
 * so a name cannot resolve to a public address for the check and a private one for the
 * connection (DNS rebinding).
 */
export function guardedLookup(resolve: DnsLookup = defaultNodeLookup) {
  return (hostname: string, options: { all?: boolean }, callback: LookupCallback): void => {
    void (async () => {
      let addresses: string[];
      try {
        addresses = await resolve(hostname);
      } catch (error) {
        callback(error instanceof Error ? error : new Error(String(error)), "");
        return;
      }
      const first = addresses[0];
      if (!first) {
        callback(Object.assign(new Error(`No address for ${hostname}`), { code: "ENOTFOUND" }), "");
        return;
      }
      if (addresses.some((address) => isPrivateOrReservedIp(address))) {
        const error = new Error(`${hostname} resolves to a private or reserved address`);
        callback(Object.assign(error, { code: "ERR_UNSAFE_ADDRESS" }), "");
        return;
      }
      if (options.all) {
        callback(
          null,
          addresses.map((address) => ({ address, family: familyOf(address) })),
        );
      } else {
        callback(null, first, familyOf(first));
      }
    })();
  };
}

const onWorkers = () =>
  typeof navigator !== "undefined" && navigator.userAgent === "Cloudflare-Workers";

/** fetch whose connections only reach public addresses (Node); `resolve` is for tests. */
export async function createPinnedFetch(resolve?: DnsLookup): Promise<typeof fetch> {
  const { Agent } = await import("undici");
  const dispatcher = new Agent({ connect: { lookup: guardedLookup(resolve) } });
  return (input, init) => {
    // Node's fetch takes an undici dispatcher; RequestInit's DOM type does not list it.
    const pinned: RequestInit & { dispatcher: unknown } = { ...init, dispatcher };
    return fetch(input, pinned);
  };
}

let pinnedFetch: Promise<typeof fetch> | undefined;

/**
 * The network fetch for owner-configured targets (outbound webhooks, the short-link check).
 * On Node it is pinned to the addresses that pass the private-range check. Cloudflare Workers
 * cannot reach private networks, so they use the platform fetch.
 */
export const outboundFetch: typeof fetch = async (input, init) => {
  if (onWorkers()) return fetch(input, init);
  pinnedFetch ??= createPinnedFetch().catch((error: unknown) => {
    pinnedFetch = undefined;
    throw error;
  });
  return (await pinnedFetch)(input, init);
};

/** The platform fetch, callable detached (Workers reject an unbound `globalThis.fetch`). */
export const platformFetch: typeof fetch = (input, init) => fetch(input, init);

/** Whether `candidate` is the real network fetch (tests inject fakes, which skip DNS). */
export function isNetworkFetch(candidate: typeof fetch): boolean {
  return (
    candidate === globalThis.fetch || candidate === platformFetch || candidate === outboundFetch
  );
}
