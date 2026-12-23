import { getAddress } from "viem";
import { UNICHAIN_SEPOLIA, type PoincareDeployment } from "../src/deployments.js";

/**
 * A pool shaped like Base mainnet: the real token addresses, so WETH is currency0 and USDC is
 * currency1 with 6 decimals. The contract addresses are placeholders; nothing is deployed there.
 */
export const BASE_SHAPED: PoincareDeployment = {
  ...UNICHAIN_SEPOLIA,
  chainId: 8453,
  name: "Base-shaped",
  usdc: getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"),
  weth: getAddress("0x4200000000000000000000000000000000000006"),
  decimals: { usdc: 6, weth: 18 },
  dcaMinSlice: { usdc: 10n ** 6n, weth: 5n * 10n ** 14n },
};
