/** Small in-memory guards for a public endpoint. Per instance, so they blunt a flood rather than
 *  stop one; anything that costs money is limited in the database as well (see `take_slot`). */

/** Remember a result for `ttlMs`; concurrent callers share one read, and a failure is not kept. */
export function createCache(now: () => number = Date.now) {
  const entries = new Map<string, { until: number; value: Promise<unknown> }>();
  return <T>(key: string, ttlMs: number, read: () => Promise<T>): Promise<T> => {
    const hit = entries.get(key);
    if (hit && hit.until > now()) return hit.value as Promise<T>;
    if (entries.size > 500) entries.clear();
    const value = read();
    entries.set(key, { until: now() + ttlMs, value });
    value.catch(() => entries.delete(key));
    return value;
  };
}

/** At most `max` calls per `windowMs` for each key. */
export function createRateLimit(max: number, windowMs: number, now: () => number = Date.now) {
  let start = now();
  let seen = new Map<string, number>();
  return (key: string): boolean => {
    if (now() - start >= windowMs || seen.size > 10_000) {
      start = now();
      seen = new Map();
    }
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n <= max;
  };
}

/** The caller's address as the platform's proxy reports it. */
export function clientIp(req: Request): string {
  return req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "unknown";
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
