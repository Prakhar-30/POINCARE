import { useAccount, useReadContracts } from "wagmi";
import { CONTRACTS, HOOK_ABI } from "@/config/contracts";
import { fromPair } from "@/lib/poincare-sdk";
import { fromWei } from "@/lib/units";
import { keepLastGood } from "@/lib/keepLastGood";

/** LP shares are the hook's own ERC20, fixed at 18 decimals by the contract
 *  (a protocol constant, not a token-decimals assumption). */
const SHARE_DECIMALS = 1e18;

const ZERO = "0x0000000000000000000000000000000000000000";

export type Position = {
  shares: number; // user LP shares (human)
  sharesWei: bigint; // user LP shares, exact on-chain balance (use this for burns)
  supply: number; // total LP supply (human)
  sharePct: number; // 0..1 of the pool the user owns
  redeemsUsdc: number; // USDC the shares redeem for
  redeemsWeth: number; // WETH the shares redeem for
  valueUsdc: number; // position value in USDC (both legs)
  poolValueUsdc: number; // whole-pool value in USDC
  price: number; // USDC per WETH
  usdc: number; // USDC reserve
  weth: number; // WETH reserve
  loading: boolean;
  /** False until pool and shares were read: zero shares are then unknown, not "no deposit". */
  known: boolean;
  refetch: () => void;
};

/** Live LP position read from the hook's own ERC20 share token + reserves. */
export function usePosition(hookAddress: string = CONTRACTS.hook): Position {
  const { address } = useAccount();
  const hook = { address: hookAddress as `0x${string}`, abi: HOOK_ABI } as const;
  const { data, isLoading, refetch } = useReadContracts({
    contracts: [
      { ...hook, functionName: "reserves" },
      { ...hook, functionName: "totalSupply" },
      { ...hook, functionName: "balanceOf", args: [(address ?? ZERO) as `0x${string}`] },
    ],
    query: { refetchInterval: 6000, structuralSharing: keepLastGood },
  });

  const reserves = data?.[0]?.result as readonly [bigint, bigint] | undefined;
  const raw = fromPair(CONTRACTS, reserves ?? [0n, 0n]);
  const usdc = fromWei(raw.usdc, "USDC");
  const weth = fromWei(raw.weth, "WETH");
  const supply = Number((data?.[1]?.result as bigint) ?? 0n) / SHARE_DECIMALS;
  const sharesWei = (data?.[2]?.result as bigint) ?? 0n;
  const shares = Number(sharesWei) / SHARE_DECIMALS;

  const price = weth > 0 ? usdc / weth : 0;
  const sharePct = supply > 0 ? shares / supply : 0;
  const redeemsUsdc = sharePct * usdc;
  const redeemsWeth = sharePct * weth;
  const valueUsdc = redeemsUsdc + redeemsWeth * price;
  const poolValueUsdc = usdc + weth * price;

  return { shares, sharesWei, supply, sharePct, redeemsUsdc, redeemsWeth, valueUsdc, poolValueUsdc, price, usdc, weth, loading: isLoading, known: data !== undefined && data.every((r) => r.result !== undefined), refetch };
}
