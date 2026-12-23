// Poincaré on Base mainnet. Source of truth is deployments/base.json at the repo root;
// once the contracts are deployed, fill the empty addresses below (and nothing else).

/** `lens` may be empty before launch; every feature that needs it checks `hasLens` and
 *  degrades gracefully. While `hook` is empty the app shows a "Launching on Base" state
 *  instead of reading the chain (see `IS_LIVE`). */
type Deployment = {
  chainId: number;
  name: string;
  nativeSymbol: string;
  explorer: string;
  poolManager: string;
  hook: string;
  lens: string;
  /** PoincareRouter (src/periphery/PoincareRouter.sol) the swap UI targets: it has the same
   *  single-pool `swapExactTokensForTokens` as hookmate's IUniswapV4Router04, and its payer is
   *  always msg.sender. Not hookmate's V4Router: its `swap(bytes,uint256)` checks the payer at a
   *  fixed calldata offset, so a leftover approval to it can be spent by anyone (finding F-2). */
  router: string;
  // currency0 < currency1 (v4 sort). On Base WETH (0x42…) sorts below USDC (0x83…).
  usdc: string;
  weth: string;
  /** Block the hook was deployed at; the floor for on-chain log paging. */
  deployBlock: bigint;
  /** PoincareDCA periphery. Empty until deployed: the DCA UI then shows itself as not live yet.
   *  VITE_POINCARE_DCA_ADDRESS overrides it for local testing. */
  dca: string;
  /** The hook this one replaced after an emergency migration, or empty. LPs still in it are
   *  offered a withdraw-and-redeposit on the Pool screen; its withdrawals are never paused. */
  previousHook: string;
  /** PoincareLaunchFactory: pools for newly launched tokens. Empty until deployed: the Launch
   *  screen then says so. VITE_POINCARE_LAUNCH_FACTORY overrides it for local testing. */
  launchFactory: string;
};

const DEPLOYMENT: Deployment = {
  chainId: 8453,
  name: "Base",
  nativeSymbol: "ETH",
  explorer: "https://basescan.org",
  poolManager: "0x498581fF718922c3f8e6A244956aF099B2652b2b",
  hook: "",
  lens: "",
  router: "", // deploy PoincareRouter (script/DeployPoincareRouter.s.sol, deployments/base-router.json); not hookmate's Base V4Router
  usdc: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  weth: "0x4200000000000000000000000000000000000006",
  deployBlock: 0n,
  dca: "",
  previousHook: "",
  launchFactory: "", // PoincareLaunchFactory on Base, set at deploy
};

/** Wallets that ran the historical market replay (the first also seeded the pool); their tape
 *  rows carry the original market date of the candle they reproduce, not execution time. */
const REPLAY_TRADERS = new Set([
  "0x49abe186a9b24f73e34ccae3d179299440c352ac",
  "0x8717f01291eb1be00a2371314eb02d5424cc8dc2",
]);
export const isReplayTrader = (addr?: string | null) => !!addr && REPLAY_TRADERS.has(addr.toLowerCase());

export const ACTIVE_CHAIN_ID = DEPLOYMENT.chainId;
/** False until the hook is deployed: screens then show a "Launching on Base" state and no
 *  chain reads are made. */
export const IS_LIVE = DEPLOYMENT.hook.length === 42;
export const CHAIN_NAME = DEPLOYMENT.name;

const addressOverride = (v: string | undefined, fallback: string) => (/^0x[0-9a-fA-F]{40}$/.test(v?.trim() ?? "") ? v!.trim() : fallback);

export const CONTRACTS = {
  ...DEPLOYMENT,
  dca: addressOverride(import.meta.env.VITE_POINCARE_DCA_ADDRESS, DEPLOYMENT.dca),
  launchFactory: addressOverride(import.meta.env.VITE_POINCARE_LAUNCH_FACTORY, DEPLOYMENT.launchFactory),
  currency0: DEPLOYMENT.weth,
  currency1: DEPLOYMENT.usdc,
  fee: 0x800000, // DYNAMIC_FEE_FLAG
  tickSpacing: 60,
} as const;

export const hasLens = CONTRACTS.lens.length === 42;
export const hasDca = CONTRACTS.dca.length === 42;
export const hasLaunchFactory = CONTRACTS.launchFactory.length === 42;

/** PoolKey tuple for router/manager calls: (currency0, currency1, fee, tickSpacing, hooks). */
export const POOL_KEY = {
  currency0: CONTRACTS.currency0 as `0x${string}`,
  currency1: CONTRACTS.currency1 as `0x${string}`,
  fee: CONTRACTS.fee,
  tickSpacing: CONTRACTS.tickSpacing,
  hooks: CONTRACTS.hook as `0x${string}`,
} as const;

/** Single-pool exact-input swap on the router (PoincareRouter; same signature as IUniswapV4Router04). */
export const ROUTER_ABI = [
  {
    type: "function",
    name: "swapExactTokensForTokens",
    stateMutability: "payable",
    inputs: [
      { name: "amountIn", type: "uint256" },
      { name: "amountOutMin", type: "uint256" },
      { name: "zeroForOne", type: "bool" },
      {
        name: "poolKey",
        type: "tuple",
        components: [
          { name: "currency0", type: "address" },
          { name: "currency1", type: "address" },
          { name: "fee", type: "uint24" },
          { name: "tickSpacing", type: "int24" },
          { name: "hooks", type: "address" },
        ],
      },
      { name: "hookData", type: "bytes" },
      { name: "receiver", type: "address" },
      { name: "deadline", type: "uint256" },
    ],
    outputs: [{ name: "delta", type: "int256" }],
  },
] as const;

// reserves() returns (r0, r1) = (WETH, USDC) on Base. Always convert through
// TOKENS[...].decimals (lib/units.ts), never a hardcoded 1e18: USDC is 6 decimals.
export const TOKENS = {
  WETH: { address: CONTRACTS.weth, symbol: "WETH", decimals: 18, color: "var(--eth)" },
  USDC: { address: CONTRACTS.usdc, symbol: "USDC", decimals: 6, color: "var(--usdc)" },
} as const;
export type TokenSym = keyof typeof TOKENS;

export const EXPLORER = DEPLOYMENT.explorer;

// Cusum.Trend enum is 0=None, 1=Up, 2=Down, but it runs on the hook's internal price
// (reserve1/reserve0 = WETH/USDC), the inverse of the UI's USDC/WETH chart price. The
// hook's "Up" is therefore a falling chart and vice-versa, so the label is inverted here
// to match what the user sees. The spread getters are direction-based
// (effectiveSpread(zeroForOne)) and already correct; only the label needs flipping.
export const TREND = ["none", "down", "up"] as const;
export type TrendLabel = "none" | "up" | "down";

/** Minimal ABI for the PoincareHook public read surface + LP entrypoints. */
export const HOOK_ABI = [
  { type: "function", name: "reserves", stateMutability: "view", inputs: [], outputs: [{ name: "r0", type: "uint256" }, { name: "r1", type: "uint256" }] },
  { type: "function", name: "kappa", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "trend", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "directionalEfficiency", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "effectiveSpread", stateMutability: "view", inputs: [{ name: "zeroForOne", type: "bool" }], outputs: [{ type: "uint256" }] },
  // detector exposure (deployments from July 2026 on)
  { type: "function", name: "cusumState", stateMutability: "view", inputs: [], outputs: [{ name: "sPos", type: "int256" }, { name: "sNeg", type: "int256" }] },
  { type: "function", name: "sigmaWad", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "currentFeeWad", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "previewSpread", stateMutability: "view", inputs: [{ name: "zeroForOne", type: "bool" }], outputs: [{ name: "spreadWad", type: "uint256" }, { name: "feeWad", type: "uint256" }] },
  { type: "function", name: "baseOffsets", stateMutability: "view", inputs: [], outputs: [{ name: "a", type: "uint256" }, { name: "b", type: "uint256" }] },
  // immutable config
  { type: "function", name: "thresholdH", stateMutability: "view", inputs: [], outputs: [{ type: "int256" }] },
  { type: "function", name: "k", stateMutability: "view", inputs: [], outputs: [{ type: "int256" }] },
  { type: "function", name: "sMax", stateMutability: "view", inputs: [], outputs: [{ type: "int256" }] },
  { type: "function", name: "kappaMin", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "kappaMax", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "dMax", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "lambda", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "dFloor", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  // detector mode, surfaced in the Analytics readout
  { type: "function", name: "adaptive", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "lastSampledPriceWad", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "lastSampledBlock", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  // v3 (not on the deployed hook yet; reads fail soft there)
  { type: "function", name: "paused", stateMutability: "view", inputs: [], outputs: [{ type: "bool" }] },
  { type: "function", name: "protocolFeeShareBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "protocolSpreadShareBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  {
    type: "function", name: "poolKey", stateMutability: "view", inputs: [],
    outputs: [{ name: "currency0", type: "address" }, { name: "currency1", type: "address" }, { name: "fee", type: "uint24" }, { name: "tickSpacing", type: "int24" }, { name: "hooks", type: "address" }],
  },
] as const;

/** The low 14 bits every Poincaré hook address carries: v4 reads a hook's permissions from them
 *  (before initialize, add and remove liquidity, swap, and swap-returns-delta). */
export const HOOK_FLAGS = 0x2a88;

/** PoincareLaunchFactory. Native ETH is the zero address. */
export const LAUNCH_FACTORY_ABI = [
  { type: "function", name: "tokens", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] },
  { type: "function", name: "quotes", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] },
  { type: "function", name: "pools", stateMutability: "view", inputs: [], outputs: [{ type: "address[]" }] },
  { type: "function", name: "listed", stateMutability: "view", inputs: [{ name: "token", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "isQuote", stateMutability: "view", inputs: [{ name: "quote", type: "address" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "poolOf", stateMutability: "view", inputs: [{ name: "token", type: "address" }, { name: "quote", type: "address" }], outputs: [{ type: "address" }] },
  { type: "function", name: "initCodeHash", stateMutability: "view", inputs: [{ name: "token", type: "address" }, { name: "quote", type: "address" }], outputs: [{ type: "bytes32" }] },
  { type: "function", name: "createPool", stateMutability: "nonpayable", inputs: [{ name: "token", type: "address" }, { name: "quote", type: "address" }, { name: "salt", type: "bytes32" }], outputs: [{ name: "hook", type: "address" }] },
] as const;

/** PoincareLens: quotes that match hook execution to the wei (incl. the projected
 *  once-per-block detector sample, so fresh-block quotes are exact too). */
export const LENS_ABI = [
  { type: "function", name: "quoteExactInput", stateMutability: "view", inputs: [{ name: "zeroForOne", type: "bool" }, { name: "amountIn", type: "uint256" }], outputs: [{ name: "amountOut", type: "uint256" }] },
  { type: "function", name: "quoteExactOutput", stateMutability: "view", inputs: [{ name: "zeroForOne", type: "bool" }, { name: "amountOut", type: "uint256" }], outputs: [{ name: "amountIn", type: "uint256" }] },
  { type: "function", name: "midPriceWad", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "spreads", stateMutability: "view", inputs: [], outputs: [{ name: "spreadZeroForOne", type: "uint256" }, { name: "spreadOneForZero", type: "uint256" }] },
] as const;

/**
 * Hook-owned liquidity (BaseCustomAccounting). LP shares are the hook's own ERC20.
 * The hook calls transferFrom(sender -> PoolManager) inside its unlock callback, so
 * the user must approve USDC and WETH to the HOOK before addLiquidity. Approving the
 * PoolManager does nothing: the allowance the transfer spends is [user][hook].
 * tickLower/tickUpper/userInputSalt are unused by the custom curve; pass 0.
 */
export const HOOK_LP_ABI = [
  {
    type: "function",
    name: "addLiquidity",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "amount0Desired", type: "uint256" },
          { name: "amount1Desired", type: "uint256" },
          { name: "amount0Min", type: "uint256" },
          { name: "amount1Min", type: "uint256" },
          { name: "deadline", type: "uint256" },
          { name: "tickLower", type: "int24" },
          { name: "tickUpper", type: "int24" },
          { name: "userInputSalt", type: "bytes32" },
        ],
      },
    ],
    outputs: [{ name: "delta", type: "int256" }],
  },
  {
    type: "function",
    name: "removeLiquidity",
    stateMutability: "nonpayable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "liquidity", type: "uint256" },
          { name: "amount0Min", type: "uint256" },
          { name: "amount1Min", type: "uint256" },
          { name: "deadline", type: "uint256" },
          { name: "tickLower", type: "int24" },
          { name: "tickUpper", type: "int24" },
          { name: "userInputSalt", type: "bytes32" },
        ],
      },
    ],
    outputs: [{ name: "delta", type: "int256" }],
  },
] as const;

/** ERC20. */
export const ERC20_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "o", type: "address" }, { name: "s", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "s", type: "address" }, { name: "v", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
] as const;
