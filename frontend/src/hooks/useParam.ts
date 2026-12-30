import { useSearchParams } from "react-router-dom";

/** Reads the query string, and returns a setter that changes only the given keys (empty removes one).
 *  It starts from the address bar, not from the last render: the router renders a URL change a moment
 *  later, and a write built on the old copy would undo it. */
export function useUrlParams(): [URLSearchParams, (changes: Record<string, string>) => void] {
  const [params, setParams] = useSearchParams();
  const write = (changes: Record<string, string>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [k, v] of Object.entries(changes)) v ? next.set(k, v) : next.delete(k);
    setParams(next, { replace: true });
  };
  return [params, write];
}

/** A query-string backed option, validated, written with `replace` so it never floods history.
 *  The default is left out of the URL, so a plain link stays plain. */
export function useParam<T extends string>(key: string, allowed: readonly T[], fallback: T): [T, (v: T) => void] {
  const [params, write] = useUrlParams();
  const raw = params.get(key) as T | null;
  const value = raw && allowed.includes(raw) ? raw : fallback;
  return [value, (v) => write({ [key]: v === fallback ? "" : v })];
}
