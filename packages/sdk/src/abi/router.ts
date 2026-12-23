/**
 * The one function the SDK calls on the swap router: a single-pool exact-input swap. The same
 * signature on PoincareRouter (src/periphery/PoincareRouter.sol, the router for new deployments)
 * and on hookmate's IUniswapV4Router04. On PoincareRouter the payer is always the transaction's
 * sender; it has no `swap(bytes,uint256)` entry point (finding F-2).
 */
export const routerAbi = [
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
