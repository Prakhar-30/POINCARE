/** Small in-memory guards for a public endpoint. Per instance, so they blunt a flood rather than
 *  stop one; anything that costs money is limited in the database as well (see `take_slot`). */

/** Remember a result for `ttlMs`; concurrent callers share one read, and a failure is not kept. */
export function createCache(now: () => number = Date.now) {
  const entries = new Map<string, { until: number; value: Promise<unknown> }>();
  return <T>(key: string, ttlMs: number, read: () => Promise<T>): Promise<T> => {
    const hit = entries.get(key);
    if (hit && hit.until > now()) return hit.value as Promise<T>;
    if (entries.size >= 500) for (const [k, e] of entries) if (e.until <= now()) entries.delete(k);
    const value = read();
    // full of live entries: answer uncached rather than evict everyone else's
    if (entries.size >= 500 && !entries.has(key)) return value;
    entries.set(key, { until: now() + ttlMs, value });
    value.catch(() => { if (entries.get(key)?.value === value) entries.delete(key); });
    return value;
  };
}

/** At most `max` calls per `windowMs` for each key. */
export function createRateLimit(max: number, windowMs: number, now: () => number = Date.now, maxKeys = 10_000) {
  let start = now();
  let seen = new Map<string, number>();
  return (key: string): boolean => {
    if (now() - start >= windowMs) {
      start = now();
      seen = new Map();
    }
    // a full table never resets early: callers it has not seen share one bucket until the window ends
    if (!seen.has(key) && seen.size >= maxKeys) key = "\0overflow";
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n <= max;
  };
}

const IP = /^[0-9a-fA-F.:]{2,45}$/;
/** One home or server usually owns a whole IPv6 /64, so that is one caller. */
function callerKey(ip: string): string {
  if (!ip.includes(":") || ip.includes(".")) return ip.toLowerCase();
  const [head, tail] = ip.toLowerCase().split("::").map((h) => h.split(":").filter(Boolean));
  const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill("0"), ...tail] : head;
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

/** The caller's address as the platform's proxy reports it, and only if it reads as an IP, so a
 *  header can never become an 8 KB map key. Which header the platform overwrites (rather than
 *  passes through from the client) must be checked on one deployed request: see SECURITY-BACKEND.md.
 *  The handler also keeps a global per-instance ceiling, so rotating made-up addresses is bounded. */
export function clientIp(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip")?.trim();
  if (cf && IP.test(cf)) return callerKey(cf);
  const first = req.headers.get("x-forwarded-for")?.split(",")[0].trim();
  return first && IP.test(first) ? callerKey(first) : "unknown";
}

/** Read a JSON body of at most `maxBytes`; throws RangeError when it is larger. */
export async function readJson(req: Request, maxBytes: number): Promise<unknown> {
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) throw new RangeError("body too large");
  const reader = req.body?.getReader();
  const chunks: Uint8Array[] = [];
  for (let size = 0; reader; ) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new RangeError("body too large");
    }
    chunks.push(value);
  }
  return JSON.parse(await new Blob(chunks as BlobPart[]).text());
}
