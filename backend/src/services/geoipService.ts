/**
 * Best-effort IP → coarse location, used to annotate activity logs at insert
 * time (resolved once, stored, never recomputed on read).
 *
 * Design notes:
 *   - Private, loopback, link-local and IPv6-local addresses are skipped — a
 *     lookup would be meaningless (e.g. `127.0.0.1` in local dev).
 *   - Results are cached in memory per IP, so repeated activity from the same
 *     address costs one lookup until the process restarts.
 *   - The default provider is ip-api.com's keyless HTTP endpoint (45 req/min).
 *     A short timeout plus a concurrency cap keep a slow or rate-limited
 *     provider from piling up requests; on a 429 we back off for a minute.
 *   - Everything is defensive: any failure resolves to `null` so geo never
 *     affects whether an activity row is written.
 */

export interface GeoLocation {
  country: string | null;
  countryCode: string | null;
  region: string | null;
  city: string | null;
}

const EMPTY: GeoLocation = { country: null, countryCode: null, region: null, city: null };

const CACHE_MAX = 5000;
const REQUEST_TIMEOUT_MS = 2500;
const MAX_CONCURRENT = 4;
const RATE_LIMIT_BACKOFF_MS = 60_000;

const cache = new Map<string, GeoLocation>();
let inFlight = 0;
let backoffUntil = 0;

/** True for addresses that have no meaningful public geolocation. */
export function isPrivateIp(ip: string): boolean {
  const addr = ip.trim().toLowerCase();
  if (!addr) return true;
  // Strip IPv6 brackets and zone id, and unwrap IPv4-mapped IPv6 (::ffff:a.b.c.d).
  const normalized = addr.replace(/^\[|\]$/g, '').split('%')[0]!;
  const v4 = normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;

  if (v4 === '127.0.0.1' || v4 === '0.0.0.0') return true;
  if (normalized === '::1' || normalized === '::') return true;

  const octets = v4.split('.');
  if (octets.length === 4 && octets.every((o) => /^\d{1,3}$/.test(o))) {
    const [a, b] = octets.map(Number) as [number, number, number, number];
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // loopback
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 169 && b === 254) return true; // link-local
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    return false;
  }

  // IPv6 private ranges: unique-local (fc00::/7) and link-local (fe80::/10).
  if (/^f[cd][0-9a-f]{2}:/.test(normalized)) return true;
  if (/^fe[89ab][0-9a-f]:/.test(normalized)) return true;
  return false;
}

function rememberInCache(ip: string, value: GeoLocation): void {
  if (cache.size >= CACHE_MAX) {
    // Simple FIFO eviction — the oldest inserted key.
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(ip, value);
}

/** The ip-api.com JSON shape (only the fields we read). */
interface IpApiResponse {
  status?: string;
  country?: string;
  countryCode?: string;
  regionName?: string;
  city?: string;
  message?: string;
}

async function fetchFromProvider(ip: string): Promise<GeoLocation | null> {
  const key = process.env.GEOIP_API_KEY;
  // Keyless public endpoint by default; a key (if set) uses the pro host.
  const base = key
    ? `https://pro.ip-api.com/json/${encodeURIComponent(ip)}?key=${encodeURIComponent(key)}`
    : `http://ip-api.com/json/${encodeURIComponent(ip)}`;
  const url = `${base}${base.includes('?') ? '&' : '?'}fields=status,message,country,countryCode,regionName,city`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (res.status === 429) {
      backoffUntil = Date.now() + RATE_LIMIT_BACKOFF_MS;
      return null;
    }
    if (!res.ok) return null;
    const data = (await res.json()) as IpApiResponse;
    if (data.status !== 'success') return null;
    return {
      country: data.country ?? null,
      countryCode: data.countryCode ?? null,
      region: data.regionName ?? null,
      city: data.city ?? null,
    };
  } catch {
    // Timeout / network / parse error — give up silently.
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves an IP to a coarse location. Never throws. Returns all-null for
 * private IPs, during rate-limit backoff, when the concurrency cap is hit, or
 * on any provider failure — callers store whatever comes back.
 */
export async function resolveGeo(ip: string | null | undefined): Promise<GeoLocation> {
  if (typeof ip !== 'string' || !ip.trim()) return EMPTY;
  const addr = ip.trim();
  if (isPrivateIp(addr)) return EMPTY;

  const cached = cache.get(addr);
  if (cached) return cached;

  if (Date.now() < backoffUntil) return EMPTY;
  if (inFlight >= MAX_CONCURRENT) return EMPTY;

  inFlight++;
  try {
    const result = await fetchFromProvider(addr);
    if (result) {
      rememberInCache(addr, result);
      return result;
    }
    return EMPTY;
  } finally {
    inFlight--;
  }
}

/** Test-only reset of module state. */
export function __resetGeoip(): void {
  cache.clear();
  inFlight = 0;
  backoffUntil = 0;
}
