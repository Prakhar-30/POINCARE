import type { PublicClient } from "viem";
import { BANNED_SPENDERS, ERC20_ABI } from "@/config/contracts";
import { GAS, sendCall } from "@/lib/gas";
import type { Signer } from "@/hooks/useSigner";

export const allowanceOf = (pc: PublicClient, token: `0x${string}`, owner: `0x${string}`, spender: `0x${string}`) =>
  pc.readContract({ address: token, abi: ERC20_ABI, functionName: "allowance", args: [owner, spender] }) as Promise<bigint>;

/** Approve exactly `need` of `token` to `spender`, never infinite. Returns false when the
 *  allowance already covers it and nothing was sent. */
export async function approveExact(pc: PublicClient, wallet: Signer, owner: `0x${string}`, token: `0x${string}`, spender: `0x${string}`, need: bigint) {
  if (BANNED_SPENDERS.includes(spender.toLowerCase())) throw new Error("Refusing to approve a router known to be unsafe.");
  if ((await allowanceOf(pc, token, owner, spender)) >= need) return false;
  await sendCall(pc, wallet, owner, { address: token, abi: ERC20_ABI, functionName: "approve", args: [spender, need] }, GAS.approve);
  return true;
}
