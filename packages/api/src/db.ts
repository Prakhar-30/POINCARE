/** The few PostgREST calls the functions need, with the service key. A client library would be one
 *  more third-party package running next to the keeper's key. */
export type Db = {
  select<T>(table: string, query: string): Promise<T[]>;
  upsert(table: string, rows: object[], onConflict: string): Promise<void>;
  /** Delete the rows a PostgREST filter matches (`hook=eq.x&block_number=gte.1`); never unfiltered. */
  remove(table: string, filter: string): Promise<void>;
  rpc<T>(fn: string, args: object): Promise<T>;
};

const BATCH = 500;

export function createDb(url: string, key: string, fetchFn: typeof fetch = fetch): Db {
  const call = async (path: string, init: RequestInit & { headers?: Record<string, string> }) => {
    const res = await fetchFn(`${url}/rest/v1/${path}`, {
      ...init,
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", ...init.headers },
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`database ${path.split("?")[0]}: ${res.status} ${text.slice(0, 150)}`);
    return text ? JSON.parse(text) : null;
  };
  return {
    select: (table, query) => call(`${table}?${query}`, { method: "GET" }),
    async upsert(table, rows, onConflict) {
      for (let i = 0; i < rows.length; i += BATCH) {
        await call(`${table}?on_conflict=${onConflict}`, {
          method: "POST",
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
          body: JSON.stringify(rows.slice(i, i + BATCH)),
        });
      }
    },
    async remove(table, filter) {
      if (!filter.includes("=")) throw new Error("refusing an unfiltered delete");
      await call(`${table}?${filter}`, { method: "DELETE", headers: { Prefer: "return=minimal" } });
    },
    rpc: (fn, args) => call(`rpc/${fn}`, { method: "POST", body: JSON.stringify(args) }),
  };
}

export type FunctionEnv = Record<string, string | undefined>;

/** The project's own database, from the variables Supabase gives every function. */
export function dbFromEnv(env: FunctionEnv): Db {
  let key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (env.SUPABASE_SECRET_KEYS) {
    const keys = JSON.parse(env.SUPABASE_SECRET_KEYS) as Record<string, string>;
    key = keys.default ?? Object.values(keys)[0] ?? key;
  }
  if (!env.SUPABASE_URL || !key) throw new Error("SUPABASE_URL or the service key is missing");
  return createDb(env.SUPABASE_URL, key);
}
