import { bytesToHex, formatUnits, hexToBytes, keccak256, parseUnits, zeroAddress, type Address, type Hex } from "viem";
import { HOOK_FLAGS } from "@/config/contracts";
import { fmtNum } from "@/lib/format";

export const NATIVE = zeroAddress;

/** Base units as a person would type them: eight digits that count, rounded down. */
export function typedAmount(v: bigint, decimals: number): string {
  const unit = 10n ** BigInt(Math.max(0, Math.min(decimals, v.toString().length - 8)));
  return formatUnits(v - (v % unit), decimals);
}

/** Where a launched token is shown (Launch), traded (Swap) or deposited (Earn): each job has one screen. */
export const pairPath = (tab: "launch" | "trade" | "pool", p: { token: string; quote: string }) => `/app?tab=${tab}&token=${p.token}&quote=${p.quote}`;
/** The page where a team launches a token. */
export const launchPath = (token?: string) => `/app?tab=launch&view=new${token ? `&token=${token}` : ""}`;

export const sameAddress = (a?: string | null, b?: string | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 });
/** Base units as a short figure. */
export const human = (v: bigint, decimals: number) => {
  const n = Number(formatUnits(v, decimals));
  return n >= 1e6 ? compact.format(n) : fmtNum(n, n >= 1 ? 2 : 6);
};
/** Typed amount to base units; anything unparseable reads as zero. */
export const toUnits = (v: string, decimals: number) => {
  try {
    const [i, f = ""] = v.split(".");
    return parseUnits(`${i || "0"}.${f.slice(0, decimals) || "0"}`, decimals);
  } catch {
    return 0n;
  }
};
/** Price of one launch token in its quote. */
export const priceText = (price: number, token: string, quote: string) =>
  price > 0 ? `1 ${token} = ${fmtNum(price, price >= 1 ? 4 : 8)} ${quote}` : "—";

/** v4 orders a pool's currencies by address; native ETH (zero) is always currency0. */
export const sortPair = (a: Address, b: Address): [Address, Address] => (BigInt(a) < BigInt(b) ? [a, b] : [b, a]);

/**
 * A salt whose CREATE2 address from `factory` carries the Poincaré hook flags in its low 14 bits,
 * which v4 requires of the hook. About 16k tries on average; yields to the page between batches.
 */
export async function mineHookSalt(factory: Address, initCodeHash: Hex): Promise<Hex> {
  // 0xff ++ factory ++ salt ++ initCodeHash; the salt counts up in its last four bytes
  const buf = new Uint8Array(85);
  buf[0] = 0xff;
  buf.set(hexToBytes(factory), 1);
  buf.set(hexToBytes(initCodeHash), 53);
  for (let i = 0; i < 2 ** 32; i++) {
    buf[49] = i >>> 24;
    buf[50] = (i >>> 16) & 0xff;
    buf[51] = (i >>> 8) & 0xff;
    buf[52] = i & 0xff;
    const h = keccak256(buf, "bytes");
    if ((((h[30] << 8) | h[31]) & 0x3fff) === HOOK_FLAGS) return bytesToHex(buf.slice(21, 53));
    if ((i & 0xfff) === 0xfff) await new Promise((r) => setTimeout(r));
  }
  throw new Error("No hook address found.");
}
