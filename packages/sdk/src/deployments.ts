import { getAddress, type Address } from "viem";

/** The networks Poincaré runs on. */
export type NetworkName = "base" | "unichain-sepolia";

/** Every address the SDK needs for one Poincaré deployment. */
export type PoincareDeployment = {
  chainId: number;
  /** True where the tokens are worthless test tokens. */
  testnet?: boolean;
  name: string;
  /** Milliseconds between blocks. */
  blockMs: number;
  rpcUrl: string;
  explorer: string;
  poolManager: Address;
  hook: Address;
  lens: Address;
  /**
   * The swap router the app, the SDK's `planSwap` and the DCA contract trade through. Called only
   * through `swapExactTokensForTokens` (single pool), which PoincareRouter
   * (src/periphery/PoincareRouter.sol) and hookmate's IUniswapV4Router04 share. New deployments
   * use PoincareRouter: hookmate's V4Router checks the payer of `swap(bytes,uint256)` at a fixed
   * calldata offset, so a non-canonical encoding spends any wallet's router allowance (finding
   * F-2, test/attack/R6Router.t.sol).
   */
  router: Address;
  /** Which of the two is currency0 follows from the addresses (see pool.ts). */
  usdc: Address;
  weth: Address;
  decimals: { usdc: number; weth: number };
  /** The PoincareDCA periphery; undefined on a chain where it is not deployed. */
  dca?: Address;
  deployBlock: bigint;
  dcaDeployBlock?: bigint;
  /**
   * The DCA contract's minimum planned slice per input token, base units (v2 contracts:
   * `minSlice0` / `minSlice1`). Undefined for a contract without minimums.
   */
  dcaMinSlice?: { usdc: bigint; weth: bigint };
  /** The DCA contract has `executeSliceMin` (every deployment after the testnet one). */
  dcaMinOut?: boolean;
  /** What each DCA fill pays the protocol, bps of its input. Undefined for a contract with no fill fee. */
  dcaFillFeeBps?: number;
  /** PoincareLaunchFactory; undefined where launch pools are not deployed. */
  launchFactory?: Address;
  launchFactoryDeployBlock?: bigint;
};

/** PoincareDCA.MAX_FILL_FEE_BPS: the rate a new DCA contract starts at, and can never exceed. */
export const DCA_FILL_FEE_BPS = 10;

/** The contracts script/DeployPoincareBase.s.sol deploys, from deployments/base*.json. */
export type BaseContracts = {
  hook: Address;
  lens: Address;
  /** PoincareRouter, never hookmate's Base V4Router (0x15c4…1DEE, finding F-2). */
  router: Address;
  deployBlock: bigint;
  dca?: Address;
  dcaDeployBlock?: bigint;
  dcaMinSlice?: { usdc: bigint; weth: bigint };
  launchFactory?: Address;
  launchFactoryDeployBlock?: bigint;
};

const HOOKMATE_BASE_ROUTER = getAddress("0x15c40591096E938FE2A62515A7f4B8f4349D1DEE");

/** A Base (chain 8453) deployment: Base's own USDC, WETH and PoolManager plus the given contracts. */
export function baseDeployment(c: BaseContracts): PoincareDeployment {
  const router = getAddress(c.router);
  if (router === HOOKMATE_BASE_ROUTER) throw new Error("the Base router must be PoincareRouter, not hookmate's V4Router");
  return {
    chainId: 8453,
    name: "Base",
    blockMs: 200,
    rpcUrl: "https://mainnet.base.org",
    explorer: "https://basescan.org",
    poolManager: getAddress("0x498581fF718922c3f8e6A244956aF099B2652b2b"),
    usdc: getAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"),
    weth: getAddress("0x4200000000000000000000000000000000000006"),
    decimals: { usdc: 6, weth: 18 },
    hook: getAddress(c.hook),
    lens: getAddress(c.lens),
    router,
    deployBlock: c.deployBlock,
    dca: c.dca && getAddress(c.dca),
    dcaDeployBlock: c.dcaDeployBlock,
    dcaMinSlice: c.dcaMinSlice,
    dcaMinOut: true,
    dcaFillFeeBps: DCA_FILL_FEE_BPS,
    launchFactory: c.launchFactory && getAddress(c.launchFactory),
    launchFactoryDeployBlock: c.launchFactoryDeployBlock,
  };
}

/** Poincaré on Base. Undefined until launch day, when script/set-base-addresses.mjs fills it in. */
export const BASE: PoincareDeployment | undefined = undefined;

/** The live testnet pool (deployments/unichain-sepolia.json). */
export const UNICHAIN_SEPOLIA: PoincareDeployment = {
  chainId: 1301,
  testnet: true,
  name: "Unichain Sepolia",
  blockMs: 1000,
  rpcUrl: "https://sepolia.unichain.org",
  explorer: "https://sepolia.uniscan.xyz",
  poolManager: getAddress("0x00B036B58a818B1BC34d502D3fE730Db729e62AC"),
  hook: getAddress("0x50060b3dCcDD222767aAdeAAB324343f7C746A88"),
  lens: getAddress("0x58D20C4deC23498A369109BccbeE2D2559B7D4bd"),
  /**
   * hookmate's Unichain Sepolia V4Router (its AddressConstants entry for chain 1301), which the
   * live testnet DCA is bound to. Its deployed bytecode is the router of finding F-2. The SDK
   * approves exact amounts, so only an approval left behind by a failed or abandoned swap is at
   * stake: revoke it (approve 0) if a swap does not go through.
   */
  router: getAddress("0x9cD2b0a732dd5e023a5539921e0FD1c30E198Dba"),
  usdc: getAddress("0x1b4034D6C443Eff3D2e9051A08147eF9eD8EBc70"),
  weth: getAddress("0x26b5D554c8118F247d5FA8a469Ff3a3d3084A449"),
  decimals: { usdc: 18, weth: 18 },
  deployBlock: 70529644n,
  /** deployments/unichain-sepolia-dca.json */
  dca: getAddress("0xd04B1e9aeF69ab0475309C1fd17E650dFdb02aF1"),
  dcaDeployBlock: 70529689n,
  dcaMinSlice: { usdc: 10n ** 18n, weth: 5n * 10n ** 14n },
};

/** The deployment of a named network; throws on an unknown name or a network with no contracts yet. */
export function deploymentOf(network: string): PoincareDeployment {
  const all: Record<NetworkName, PoincareDeployment | undefined> = { base: BASE, "unichain-sepolia": UNICHAIN_SEPOLIA };
  if (!Object.hasOwn(all, network)) throw new Error(`unknown network "${network}": use ${Object.keys(all).join(" or ")}`);
  const dep = all[network as NetworkName];
  if (!dep) throw new Error(`Poincaré is not deployed on ${network} yet`);
  return dep;
}

/** A deployment with the DCA periphery address filled in (e.g. from unichain-sepolia-dca.json). */
export function withDca(dep: PoincareDeployment, dca: Address, dcaDeployBlock?: bigint): PoincareDeployment {
  return { ...dep, dca: getAddress(dca), dcaDeployBlock };
}

export class DcaNotDeployedError extends Error {
  constructor(chain: string) {
    super(`PoincareDCA is not deployed on ${chain} yet: pass its address with withDca(deployment, address).`);
    this.name = "DcaNotDeployedError";
  }
}

export function requireDca(dep: PoincareDeployment): Address {
  if (!dep.dca) throw new DcaNotDeployedError(dep.name);
  return dep.dca;
}
