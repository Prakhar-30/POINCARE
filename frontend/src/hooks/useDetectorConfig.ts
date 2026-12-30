import { useMemo } from "react";
import { useReadContracts } from "wagmi";
import { CONTRACTS, HOOK_ABI, IS_LIVE } from "@/config/contracts";
import { keepLastGood } from "@/lib/keepLastGood";

const hook = { address: CONTRACTS.hook as `0x${string}`, abi: HOOK_ABI } as const;
const WAD = 1e18;

export type DetectorConfig = {
  k: number; // CUSUM slack (noise floor), WAD log-return
  h: number; // CUSUM threshold
  sMax: number; // statistic cap / κ saturation level
  kappaMin: number;
  kappaMax: number; // security cap on asymmetry; kappa is charged as the spread, so this is the spread cap
  dMax: number; // max change in kappa per block (ramp rate), not a spread level
  lambda: number; // EWMA decay
  dFloor: number; // directional-efficiency floor to engage
  effWindow: number; // implied effective window N = 1/(1-λ)
  lastSampledBlock: number;
  /** True when the detector standardizes its increments by the live σ̂ (v2 mode). */
  adaptive: boolean;
  loading: boolean;
};

/** Read the immutable detector/curve parameters the hook was deployed with. */
export function useDetectorConfig(): DetectorConfig {
  const { data, isLoading } = useReadContracts({
    contracts: [
      { ...hook, functionName: "k" },
      { ...hook, functionName: "thresholdH" },
      { ...hook, functionName: "sMax" },
      { ...hook, functionName: "kappaMin" },
      { ...hook, functionName: "kappaMax" },
      { ...hook, functionName: "dMax" },
      { ...hook, functionName: "lambda" },
      { ...hook, functionName: "dFloor" },
      { ...hook, functionName: "lastSampledBlock" },
      { ...hook, functionName: "adaptive" },
    ],
    query: { enabled: IS_LIVE, refetchInterval: 12000, structuralSharing: keepLastGood },
  });

  return useMemo(() => {
    const wad = (i: number) => (data?.[i]?.result as bigint | undefined) ?? 0n;
    const num = (i: number) => Number(wad(i)) / WAD;
    const lambda = num(6);
    const adaptive = Boolean(data?.[9]?.result ?? false);

    return {
      k: num(0),
      h: num(1),
      sMax: num(2),
      kappaMin: num(3),
      kappaMax: num(4),
      dMax: num(5),
      lambda,
      dFloor: num(7),
      effWindow: lambda < 1 && lambda > 0 ? 1 / (1 - lambda) : 0,
      lastSampledBlock: Number(wad(8)),
      adaptive,
      loading: isLoading,
    };
  }, [data, isLoading]);
}
