import { useRef } from "react";

/** `live` until `frozen`, then the value it had just before. A review keeps what the visitor is reading:
 *  numbers that moved in the instant of the click would otherwise count as accepted. */
export function useFrozen<T>(frozen: boolean, live: T): T {
  const held = useRef(live);
  if (!frozen) held.current = live;
  return held.current;
}
