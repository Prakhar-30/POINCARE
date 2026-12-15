import { bytesToHex, hexToBytes, keccak256, zeroAddress, type Address, type Hex } from "viem";
import { HOOK_FLAGS } from "@/config/contracts";

export const NATIVE = zeroAddress;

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
