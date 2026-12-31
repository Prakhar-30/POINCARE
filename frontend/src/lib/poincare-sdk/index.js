// Generated from packages/sdk (pnpm --dir packages/sdk sync:frontend). Do not edit by hand.
// src/abi/hook.ts
var hookAbi = [
  {
    "type": "function",
    "name": "adaptive",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "currentFeeWad",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "cusumState",
    "inputs": [],
    "outputs": [
      {
        "name": "sPos",
        "type": "int256",
        "internalType": "int256"
      },
      {
        "name": "sNeg",
        "type": "int256",
        "internalType": "int256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "dFloor",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "dMax",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "dMaxDown",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "directionalEfficiency",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "effectiveSpread",
    "inputs": [
      {
        "name": "zeroForOne",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "feeFloor",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "flipGuard",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "k",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int256",
        "internalType": "int256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "kappa",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "kappaMax",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "kappaMin",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "lambda",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "lastSampledBlock",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "lastSampledPriceWad",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "lpLockBlocks",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "lpUnlockBlock",
    "inputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "paused",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "poolKey",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "tuple",
        "internalType": "struct PoolKey",
        "components": [
          {
            "name": "currency0",
            "type": "address",
            "internalType": "Currency"
          },
          {
            "name": "currency1",
            "type": "address",
            "internalType": "Currency"
          },
          {
            "name": "fee",
            "type": "uint24",
            "internalType": "uint24"
          },
          {
            "name": "tickSpacing",
            "type": "int24",
            "internalType": "int24"
          },
          {
            "name": "hooks",
            "type": "address",
            "internalType": "contract IHooks"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "previewDetector",
    "inputs": [],
    "outputs": [
      {
        "name": "s",
        "type": "tuple",
        "internalType": "struct PoincareHook.DetectorSnap",
        "components": [
          {
            "name": "advanced",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "hasReturn",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "priceWad",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "r",
            "type": "int256",
            "internalType": "int256"
          },
          {
            "name": "sPos",
            "type": "int256",
            "internalType": "int256"
          },
          {
            "name": "sNeg",
            "type": "int256",
            "internalType": "int256"
          },
          {
            "name": "ewmaNet",
            "type": "int256",
            "internalType": "int256"
          },
          {
            "name": "ewmaTV",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "d",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "sigma",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "kappa",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "trend",
            "type": "uint8",
            "internalType": "enum Cusum.Trend"
          },
          {
            "name": "offsetA",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "offsetB",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "mid",
            "type": "uint256",
            "internalType": "uint256"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "previewSpread",
    "inputs": [
      {
        "name": "zeroForOne",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "outputs": [
      {
        "name": "spreadWad",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "feeWad",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "protocolFeeShareBps",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint16",
        "internalType": "uint16"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "protocolRevenue",
    "inputs": [],
    "outputs": [
      {
        "name": "amount0",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "amount1",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "protocolSpreadShareBps",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint16",
        "internalType": "uint16"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "reserves",
    "inputs": [],
    "outputs": [
      {
        "name": "r0",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "r1",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "sMax",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int256",
        "internalType": "int256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "sigmaWad",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "thresholdH",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int256",
        "internalType": "int256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "trend",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint8",
        "internalType": "enum Cusum.Trend"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "event",
    "name": "DetectorSample",
    "inputs": [
      {
        "name": "blockNumber",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "priceWad",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "r",
        "type": "int256",
        "indexed": false,
        "internalType": "int256"
      },
      {
        "name": "sPos",
        "type": "int256",
        "indexed": false,
        "internalType": "int256"
      },
      {
        "name": "sNeg",
        "type": "int256",
        "indexed": false,
        "internalType": "int256"
      },
      {
        "name": "dWad",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "sigmaWad",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "kappaWad",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "trend",
        "type": "uint8",
        "indexed": false,
        "internalType": "enum Cusum.Trend"
      },
      {
        "name": "feeWad",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  }
];

// src/abi/lens.ts
var lensAbi = [
  {
    "type": "function",
    "name": "effectivePriceWad",
    "inputs": [
      {
        "name": "zeroForOne",
        "type": "bool",
        "internalType": "bool"
      },
      {
        "name": "amountIn",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "hook",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract PoincareHook"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "midPriceWad",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "quoteExactInput",
    "inputs": [
      {
        "name": "zeroForOne",
        "type": "bool",
        "internalType": "bool"
      },
      {
        "name": "amountIn",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "amountOut",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "quoteExactOutput",
    "inputs": [
      {
        "name": "zeroForOne",
        "type": "bool",
        "internalType": "bool"
      },
      {
        "name": "amountOut",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "amountIn",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "snapshot",
    "inputs": [],
    "outputs": [
      {
        "name": "reserve0",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "reserve1",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "kappa",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "trend",
        "type": "uint8",
        "internalType": "enum Cusum.Trend"
      },
      {
        "name": "directionalEfficiency",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "sPos",
        "type": "int256",
        "internalType": "int256"
      },
      {
        "name": "sNeg",
        "type": "int256",
        "internalType": "int256"
      },
      {
        "name": "thresholdH",
        "type": "int256",
        "internalType": "int256"
      },
      {
        "name": "sigmaWad",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "baseFeeWad",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "spreads",
    "inputs": [],
    "outputs": [
      {
        "name": "spreadZeroForOne",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "spreadOneForZero",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  }
];

// src/abi/dca.ts
var dcaAbi = [
  {
    "type": "function",
    "name": "MAX_FILL_FEE_BPS",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint16",
        "internalType": "uint16"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "MAX_SLICES",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint32",
        "internalType": "uint32"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "MIN_INTERVAL",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint32",
        "internalType": "uint32"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "acceptOwnership",
    "inputs": [],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "canExecute",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "tuple",
        "internalType": "struct PoincareDCA.Preview",
        "components": [
          {
            "name": "status",
            "type": "uint8",
            "internalType": "enum PoincareDCA.Status"
          },
          {
            "name": "amountIn",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "quoteOut",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "minOut",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "spreadBps",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "slot",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "nextSlotAt",
            "type": "uint64",
            "internalType": "uint64"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "cancel",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "refunded",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "closeExpired",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "refunded",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "collectFees",
    "inputs": [
      {
        "name": "token",
        "type": "address",
        "internalType": "contract IERC20"
      }
    ],
    "outputs": [
      {
        "name": "amount",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "createOrder",
    "inputs": [
      {
        "name": "p",
        "type": "tuple",
        "internalType": "struct PoincareDCA.OrderParams",
        "components": [
          {
            "name": "zeroForOne",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "amountIn",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "slices",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "interval",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "startTime",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "deadline",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "maxSpreadBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "pauseOnTrend",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "catchUp",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "maxSlippageBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "minPriceWad",
            "type": "uint256",
            "internalType": "uint256"
          },
          {
            "name": "recipient",
            "type": "address",
            "internalType": "address"
          }
        ]
      }
    ],
    "outputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "editOrder",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "p",
        "type": "tuple",
        "internalType": "struct PoincareDCA.EditParams",
        "components": [
          {
            "name": "slices",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "interval",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "startTime",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "deadline",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "maxSpreadBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "pauseOnTrend",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "catchUp",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "maxSlippageBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "minPriceWad",
            "type": "uint256",
            "internalType": "uint256"
          }
        ]
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "executeSlice",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "amountOut",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "executeSliceMin",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "minOut",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "amountOut",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "feesOwed",
    "inputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract IERC20"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "fillFeeBps",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint16",
        "internalType": "uint16"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "getOrder",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "tuple",
        "internalType": "struct PoincareDCA.Order",
        "components": [
          {
            "name": "owner",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "recipient",
            "type": "address",
            "internalType": "address"
          },
          {
            "name": "zeroForOne",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "pauseOnTrend",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "catchUp",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "cancelled",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "paused",
            "type": "bool",
            "internalType": "bool"
          },
          {
            "name": "maxSpreadBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "maxSlippageBps",
            "type": "uint16",
            "internalType": "uint16"
          },
          {
            "name": "slices",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "interval",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "filled",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "scheduleFilled",
            "type": "uint32",
            "internalType": "uint32"
          },
          {
            "name": "startTime",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "deadline",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "lastSlotPlusOne",
            "type": "uint64",
            "internalType": "uint64"
          },
          {
            "name": "amountIn",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "scheduleBudget",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "remaining",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "amountOut",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "refunded",
            "type": "uint128",
            "internalType": "uint128"
          },
          {
            "name": "minPriceWad",
            "type": "uint256",
            "internalType": "uint256"
          }
        ]
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "hook",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract PoincareHook"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "isKeeper",
    "inputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "lastFillAt",
    "inputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "lens",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract PoincareLens"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "minSlice0",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "minSlice1",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "nextOrderId",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint64",
        "internalType": "uint64"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "openOrderCount",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "openOrders",
    "inputs": [
      {
        "name": "offset",
        "type": "uint256",
        "internalType": "uint256"
      },
      {
        "name": "limit",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [
      {
        "name": "ids",
        "type": "uint256[]",
        "internalType": "uint256[]"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "ordersOf",
    "inputs": [
      {
        "name": "owner_",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [
      {
        "name": "",
        "type": "uint256[]",
        "internalType": "uint256[]"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "owner",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "pause",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "paused",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "pendingOwner",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "address"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "poolFee",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "uint24",
        "internalType": "uint24"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "poolTickSpacing",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "int24",
        "internalType": "int24"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "renounceOwnership",
    "inputs": [],
    "outputs": [],
    "stateMutability": "pure"
  },
  {
    "type": "function",
    "name": "resume",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "internalType": "uint256"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "router",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract IUniswapV4Router04"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "setFillFee",
    "inputs": [
      {
        "name": "bps",
        "type": "uint16",
        "internalType": "uint16"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setKeeper",
    "inputs": [
      {
        "name": "keeper",
        "type": "address",
        "internalType": "address"
      },
      {
        "name": "allowed",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "setPaused",
    "inputs": [
      {
        "name": "paused_",
        "type": "bool",
        "internalType": "bool"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "function",
    "name": "token0",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract IERC20"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "token1",
    "inputs": [],
    "outputs": [
      {
        "name": "",
        "type": "address",
        "internalType": "contract IERC20"
      }
    ],
    "stateMutability": "view"
  },
  {
    "type": "function",
    "name": "transferOwnership",
    "inputs": [
      {
        "name": "newOwner",
        "type": "address",
        "internalType": "address"
      }
    ],
    "outputs": [],
    "stateMutability": "nonpayable"
  },
  {
    "type": "event",
    "name": "FeesCollected",
    "inputs": [
      {
        "name": "token",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "recipient",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amount",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "FillFeeCharged",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "token",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "amount",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "FillFeeSet",
    "inputs": [
      {
        "name": "bps",
        "type": "uint16",
        "indexed": false,
        "internalType": "uint16"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "KeeperSet",
    "inputs": [
      {
        "name": "keeper",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "allowed",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderCancelled",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "refunded",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderCreated",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "owner",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "zeroForOne",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      },
      {
        "name": "amountIn",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "slices",
        "type": "uint32",
        "indexed": false,
        "internalType": "uint32"
      },
      {
        "name": "interval",
        "type": "uint32",
        "indexed": false,
        "internalType": "uint32"
      },
      {
        "name": "startTime",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "deadline",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderEdited",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "slices",
        "type": "uint32",
        "indexed": false,
        "internalType": "uint32"
      },
      {
        "name": "interval",
        "type": "uint32",
        "indexed": false,
        "internalType": "uint32"
      },
      {
        "name": "startTime",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "deadline",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderExpired",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "refunded",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderFilled",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "amountOut",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderPaused",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OrderResumed",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OwnershipTransferStarted",
    "inputs": [
      {
        "name": "previousOwner",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "newOwner",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "OwnershipTransferred",
    "inputs": [
      {
        "name": "previousOwner",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      },
      {
        "name": "newOwner",
        "type": "address",
        "indexed": true,
        "internalType": "address"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "PausedSet",
    "inputs": [
      {
        "name": "paused",
        "type": "bool",
        "indexed": false,
        "internalType": "bool"
      }
    ],
    "anonymous": false
  },
  {
    "type": "event",
    "name": "SliceExecuted",
    "inputs": [
      {
        "name": "id",
        "type": "uint256",
        "indexed": true,
        "internalType": "uint256"
      },
      {
        "name": "slot",
        "type": "uint64",
        "indexed": false,
        "internalType": "uint64"
      },
      {
        "name": "amountIn",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "amountOut",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "spreadBps",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      },
      {
        "name": "filled",
        "type": "uint32",
        "indexed": false,
        "internalType": "uint32"
      },
      {
        "name": "remaining",
        "type": "uint256",
        "indexed": false,
        "internalType": "uint256"
      }
    ],
    "anonymous": false
  },
  {
    "type": "error",
    "name": "AddressEmptyCode",
    "inputs": [
      {
        "name": "target",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "AddressInsufficientBalance",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "AlreadyInState",
    "inputs": []
  },
  {
    "type": "error",
    "name": "FailedInnerCall",
    "inputs": []
  },
  {
    "type": "error",
    "name": "InvalidParams",
    "inputs": [
      {
        "name": "reason",
        "type": "string",
        "internalType": "string"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotAuthorized",
    "inputs": []
  },
  {
    "type": "error",
    "name": "NotExecutable",
    "inputs": [
      {
        "name": "status",
        "type": "uint8",
        "internalType": "enum PoincareDCA.Status"
      }
    ]
  },
  {
    "type": "error",
    "name": "NotExpired",
    "inputs": []
  },
  {
    "type": "error",
    "name": "OrderClosed",
    "inputs": []
  },
  {
    "type": "error",
    "name": "OwnableInvalidOwner",
    "inputs": [
      {
        "name": "owner",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "OwnableUnauthorizedAccount",
    "inputs": [
      {
        "name": "account",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "ReentrancyGuardReentrantCall",
    "inputs": []
  },
  {
    "type": "error",
    "name": "SafeERC20FailedOperation",
    "inputs": [
      {
        "name": "token",
        "type": "address",
        "internalType": "address"
      }
    ]
  },
  {
    "type": "error",
    "name": "UnknownOrder",
    "inputs": []
  }
];

// src/abi/erc20.ts
var erc20Abi = [
  { type: "function", name: "approve", stateMutability: "nonpayable", inputs: [{ name: "spender", type: "address" }, { name: "amount", type: "uint256" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "allowance", stateMutability: "view", inputs: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
  { type: "function", name: "decimals", stateMutability: "view", inputs: [], outputs: [{ type: "uint8" }] },
  { type: "function", name: "symbol", stateMutability: "view", inputs: [], outputs: [{ type: "string" }] }
];

// src/abi/router.ts
var routerAbi = [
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
          { name: "hooks", type: "address" }
        ]
      },
      { name: "hookData", type: "bytes" },
      { name: "receiver", type: "address" },
      { name: "deadline", type: "uint256" }
    ],
    outputs: [{ name: "delta", type: "int256" }]
  }
];

// src/abi/liquidity.ts
var liquidityAbi = [
  { type: "function", name: "reserves", stateMutability: "view", inputs: [], outputs: [{ name: "r0", type: "uint256" }, { name: "r1", type: "uint256" }] },
  { type: "function", name: "totalSupply", stateMutability: "view", inputs: [], outputs: [{ type: "uint256" }] },
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ name: "account", type: "address" }], outputs: [{ type: "uint256" }] },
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
          { name: "userInputSalt", type: "bytes32" }
        ]
      }
    ],
    outputs: [{ name: "delta", type: "int256" }]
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
          { name: "userInputSalt", type: "bytes32" }
        ]
      }
    ],
    outputs: [{ name: "delta", type: "int256" }]
  }
];

// src/deployments.ts
import { getAddress } from "viem";
var DCA_FILL_FEE_BPS = 10;
var HOOKMATE_BASE_ROUTER = getAddress("0x15c40591096E938FE2A62515A7f4B8f4349D1DEE");
function baseDeployment(c) {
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
    launchFactoryDeployBlock: c.launchFactoryDeployBlock
  };
}
var BASE = void 0;
var UNICHAIN_SEPOLIA = {
  chainId: 1301,
  testnet: true,
  name: "Unichain Sepolia",
  blockMs: 1e3,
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
  dcaMinSlice: { usdc: 10n ** 18n, weth: 5n * 10n ** 14n }
};
function deploymentOf(network) {
  const all = { base: BASE, "unichain-sepolia": UNICHAIN_SEPOLIA };
  if (!Object.hasOwn(all, network)) throw new Error(`unknown network "${network}": use ${Object.keys(all).join(" or ")}`);
  const dep = all[network];
  if (!dep) throw new Error(`Poincar\xE9 is not deployed on ${network} yet`);
  return dep;
}
function withDca(dep, dca, dcaDeployBlock) {
  return { ...dep, dca: getAddress(dca), dcaDeployBlock };
}
var DcaNotDeployedError = class extends Error {
  constructor(chain) {
    super(`PoincareDCA is not deployed on ${chain} yet: pass its address with withDca(deployment, address).`);
    this.name = "DcaNotDeployedError";
  }
};
function requireDca(dep) {
  if (!dep.dca) throw new DcaNotDeployedError(dep.name);
  return dep.dca;
}

// src/errors.ts
function safeErrorText(e) {
  if (!(e instanceof Error)) return "unknown error";
  const text = "shortMessage" in e && typeof e.shortMessage === "string" ? e.shortMessage : e.message;
  if (/\bexecution reverted\b/i.test(text)) return "execution reverted";
  return text.split("\n")[0].replace(/\b(?:https?|wss?):\/\/\S+/gi, "[url]").replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d+)?\/v\d+\/\S*/gi, "[url]").replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?\/\S*/gi, "[url]").replace(/\b(Bearer|Basic|apikey|api[_-]?key|key|token|secret)\b["'\s:=]+\S+/gi, "$1 [redacted]").slice(0, 200);
}

// src/units.ts
import { formatUnits, parseUnits } from "viem";
var WAD = 10n ** 18n;
var BPS = 10000n;
var SHARE_DECIMALS = 18;
var fromWad = (x) => Number(formatUnits(x, 18));
var wadToBpsUp = (x) => Number((x * BPS + WAD - 1n) / WAD);
function decimalToWad(v) {
  const s = typeof v === "number" ? numberToPlain(v) : v.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`not a non-negative decimal: ${v}`);
  return parseUnits(s, 18);
}
var wadToDecimal = (w) => formatUnits(w, 18);
function toAmount(v, decimals) {
  if (typeof v === "bigint") return v;
  const s = typeof v === "number" ? numberToPlain(v) : v.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`not a non-negative amount: ${v}`);
  return parseUnits(s, decimals);
}
var formatAmount = (v, decimals) => formatUnits(v, decimals);
function numberToPlain(n) {
  if (!Number.isFinite(n) || n < 0) throw new Error(`not a non-negative finite number: ${n}`);
  const s = String(n);
  if (!/e/i.test(s)) return s;
  const fixed = n.toFixed(18);
  return fixed.includes(".") ? fixed.replace(/\.?0+$/, "") || "0" : fixed;
}

// src/pool.ts
var LEG_SYMBOL = { usdc: "USDC", weth: "WETH" };
var usdcIsToken0 = (pool) => BigInt(pool.usdc) < BigInt(pool.weth);
var fromPair = (pool, [a0, a1]) => usdcIsToken0(pool) ? { usdc: a0, weth: a1 } : { usdc: a1, weth: a0 };
var toPair = (pool, { usdc, weth }) => usdcIsToken0(pool) ? [usdc, weth] : [weth, usdc];
var inputLeg = (side) => side === "buy" ? "usdc" : "weth";
var outputLeg = (side) => side === "buy" ? "weth" : "usdc";
var sideToZeroForOne = (pool, side) => side === "buy" === usdcIsToken0(pool);
var zeroForOneToSide = (pool, zeroForOne) => zeroForOne === usdcIsToken0(pool) ? "buy" : "sell";
var parseLeg = (pool, leg, v) => toAmount(v, pool.decimals[leg]);
var formatLeg = (pool, leg, v) => formatAmount(v, pool.decimals[leg]);
var describeLeg = (pool, leg, v) => `${formatLeg(pool, leg, v)} ${LEG_SYMBOL[leg]}`;
var unitsOf = (pool) => ({ usdc: 10n ** BigInt(pool.decimals.usdc), weth: 10n ** BigInt(pool.decimals.weth) });
function usdcPerWeth(pool, { usdc, weth }) {
  const unit = unitsOf(pool);
  return weth === 0n ? 0 : fromWad(usdc * WAD * unit.weth / (weth * unit.usdc));
}
var marketPrice = (pool, priceWad) => usdcPerWeth(pool, fromPair(pool, [WAD, priceWad]));
function wethInUsdc(pool, weth, priceWad) {
  const at = fromPair(pool, [WAD, priceWad]);
  return at.weth === 0n ? 0n : weth * at.usdc / at.weth;
}
function marketTrend(pool, t) {
  if (t !== 1 && t !== 2) return "none";
  return t === 1 === usdcIsToken0(pool) ? "down" : "up";
}
function withTrendSide(pool, t) {
  const trend = marketTrend(pool, t);
  return trend === "none" ? null : trend === "up" ? "buy" : "sell";
}

// src/regime.ts
function classify(progress, kappa) {
  if (kappa > 0) return "engaged";
  if (progress >= 0.6) return "building";
  return "calm";
}
async function readRegime(client, dep, opts = {}) {
  const at = opts.blockNumber ?? await client.getBlockNumber();
  const hook = { address: dep.hook, abi: hookAbi };
  const [snap, buy, sell, thresholdH, dFloor, kappaMax, mid] = await Promise.all([
    client.readContract({ ...hook, functionName: "previewDetector", blockNumber: at }),
    client.readContract({ ...hook, functionName: "previewSpread", args: [sideToZeroForOne(dep, "buy")], blockNumber: at }),
    client.readContract({ ...hook, functionName: "previewSpread", args: [sideToZeroForOne(dep, "sell")], blockNumber: at }),
    client.readContract({ ...hook, functionName: "thresholdH", blockNumber: at }),
    client.readContract({ ...hook, functionName: "dFloor", blockNumber: at }),
    client.readContract({ ...hook, functionName: "kappaMax", blockNumber: at }),
    client.readContract({ address: dep.lens, abi: lensAbi, functionName: "midPriceWad", blockNumber: at })
  ]);
  return toRegime(dep, at, snap, buy, sell, thresholdH, dFloor, kappaMax, mid);
}
function marketEvidence(pool, { sPos, sNeg }) {
  const [rise, fall] = [sPos, sNeg].map((x) => fromWad(x > 0n ? x : 0n));
  return usdcIsToken0(pool) ? { up: fall, down: rise } : { up: rise, down: fall };
}
function toRegime(pool, blockNumber, snap, buy, sell, thresholdH, dFloor, kappaMax, midPriceWad) {
  const hookTrend = snap.trend;
  const h = thresholdH > 0n ? fromWad(thresholdH) : 0;
  const { up, down } = marketEvidence(pool, snap);
  const progress = h > 0 ? Math.min(1, Math.max(up, down) / h) : 0;
  const kappa = fromWad(snap.kappa);
  const spreadBuy = buy[0];
  const spreadSell = sell[0];
  return {
    blockNumber,
    price: marketPrice(pool, midPriceWad),
    trend: marketTrend(pool, hookTrend),
    level: classify(progress, kappa),
    gated: snap.d < dFloor,
    evidence: { up, down, threshold: h, progress },
    withTrendSide: withTrendSide(pool, hookTrend),
    chargedSide: spreadBuy > 0n ? "buy" : spreadSell > 0n ? "sell" : null,
    spread: { buy: fromWad(spreadBuy), sell: fromWad(spreadSell) },
    kappa,
    kappaMax: fromWad(kappaMax),
    fee: fromWad(buy[1]),
    sigma: fromWad(snap.sigma),
    directionalEfficiency: fromWad(snap.d),
    dFloor: fromWad(dFloor),
    raw: {
      hookTrend,
      sPos: snap.sPos,
      sNeg: snap.sNeg,
      thresholdH,
      kappa: snap.kappa,
      spreadBuy,
      spreadSell,
      feeWad: buy[1],
      midPriceWad
    }
  };
}
function diffRegime(prev, next) {
  const ev = [];
  const at = next.blockNumber;
  const before = prev?.trend ?? "none";
  if (before === "none" && next.trend !== "none") {
    ev.push({ type: "trend-started", trend: next.trend, withTrendSide: next.withTrendSide, blockNumber: at });
  } else if (before !== "none" && next.trend === "none") {
    ev.push({ type: "trend-ended", previous: before, blockNumber: at });
  } else if (before !== "none" && next.trend !== "none" && before !== next.trend) {
    ev.push({ type: "trend-flipped", from: before, to: next.trend, withTrendSide: next.withTrendSide, blockNumber: at });
  }
  const wasBuilding = prev ? prev.level === "building" : false;
  if (next.level === "building" && !wasBuilding) {
    ev.push({
      type: "evidence-building",
      direction: next.evidence.up >= next.evidence.down ? "up" : "down",
      progress: next.evidence.progress,
      gated: next.gated,
      blockNumber: at
    });
  }
  for (const side of ["buy", "sell"]) {
    const was = prev ? prev.spread[side] > 0 : false;
    const is = next.spread[side] > 0;
    if (!was && is) ev.push({ type: "spread-engaged", side, spread: next.spread[side], blockNumber: at });
    if (was && !is) ev.push({ type: "spread-released", side, blockNumber: at });
  }
  return ev;
}
function watchRegime(client, dep, handlers) {
  let prev = null;
  let busy = false;
  return client.watchBlockNumber({
    emitOnBegin: true,
    pollingInterval: handlers.pollingInterval ?? 4e3,
    onError: handlers.onError,
    onBlockNumber: async (blockNumber) => {
      if (busy) return;
      busy = true;
      try {
        const next = await readRegime(client, dep, { blockNumber });
        handlers.onRegime?.(next);
        for (const e of diffRegime(prev, next)) handlers.onEvent?.(e, next);
        prev = next;
      } catch (err) {
        handlers.onError?.(err);
      } finally {
        busy = false;
      }
    }
  });
}
var detectorSampleEvent = hookAbi.find((x) => x.type === "event" && x.name === "DetectorSample");
async function regimeHistory(client, dep, opts) {
  const to = opts.toBlock ?? await client.getBlockNumber();
  const chunk = opts.chunk ?? 1000n;
  const out = [];
  for (let from = opts.fromBlock; from <= to; from += chunk) {
    const end = from + chunk - 1n > to ? to : from + chunk - 1n;
    const logs = await client.getLogs({ address: dep.hook, event: detectorSampleEvent, fromBlock: from, toBlock: end });
    for (const l of logs) {
      const a = l.args;
      const { up, down } = marketEvidence(dep, a);
      out.push({
        blockNumber: a.blockNumber,
        price: marketPrice(dep, a.priceWad),
        trend: marketTrend(dep, a.trend),
        evidenceUp: up,
        evidenceDown: down,
        kappa: fromWad(a.kappaWad),
        directionalEfficiency: fromWad(a.dWad),
        sigma: fromWad(a.sigmaWad),
        fee: fromWad(a.feeWad)
      });
    }
  }
  return out;
}
function trendOnsets(samples) {
  const out = [];
  let prev = "none";
  for (const s of samples) {
    if (s.trend !== prev) {
      const type = prev === "none" ? "start" : s.trend === "none" ? "end" : "flip";
      out.push({ blockNumber: s.blockNumber, type, trend: s.trend, price: s.price });
      prev = s.trend;
    }
  }
  return out;
}

// src/quote.ts
async function quoteExactInput(client, dep, side, amountIn) {
  const zeroForOne = sideToZeroForOne(dep, side);
  const [amountOut, [spreadWad, feeWad]] = await Promise.all([
    client.readContract({ address: dep.lens, abi: lensAbi, functionName: "quoteExactInput", args: [zeroForOne, amountIn] }),
    client.readContract({ address: dep.hook, abi: hookAbi, functionName: "previewSpread", args: [zeroForOne] })
  ]);
  return {
    side,
    amountIn,
    amountOut,
    price: usdcPerWeth(dep, side === "buy" ? { usdc: amountIn, weth: amountOut } : { usdc: amountOut, weth: amountIn }),
    spread: fromWad(spreadWad),
    fee: fromWad(feeWad)
  };
}

// src/swap.ts
import { encodeFunctionData, getAddress as getAddress2, isAddress, maxUint256, zeroAddress } from "viem";
var SWAP_GAS = { approve: 80000n, swap: 3000000n };
var MAX_SPREAD = 0.05;
var MAX_FEE = 3e-3;
var MAX_SWAP_SLIPPAGE_BPS = 1e3;
var DEFAULT_SWAP_SLIPPAGE_BPS = 50;
var DEFAULT_SWAP_DEADLINE_SEC = 600;
var MAX_SWAP_DEADLINE_SEC = 3600;
var SwapParamError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "SwapParamError";
  }
};
async function readPoolKey(client, dep) {
  const k = await client.readContract({ address: dep.hook, abi: hookAbi, functionName: "poolKey" });
  const same = (a, b) => a.toLowerCase() === b.toLowerCase();
  const tokens = [k.currency0, k.currency1];
  if (!same(k.hooks, dep.hook) || ![dep.usdc, dep.weth].every((t) => tokens.some((c) => same(c, t)))) {
    throw new Error("the RPC returned a pool that is not Poincar\xE9's");
  }
  return { currency0: k.currency0, currency1: k.currency1, fee: Number(k.fee), tickSpacing: Number(k.tickSpacing), hooks: k.hooks };
}
function swapTokens(dep, side) {
  return { tokenIn: dep[inputLeg(side)], tokenOut: dep[outputLeg(side)] };
}
function minOutFor(amountOut, slippageBps) {
  return amountOut * (BPS - BigInt(slippageBps)) / BPS;
}
function buildSwapApproveTx(dep, side, amount) {
  const { tokenIn } = swapTokens(dep, side);
  return {
    chainId: dep.chainId,
    to: tokenIn,
    data: encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [dep.router, amount] }),
    value: 0n,
    gas: SWAP_GAS.approve,
    description: `Approve exactly this swap's ${LEG_SYMBOL[inputLeg(side)]} for the router`
  };
}
function buildSwapTx(dep, key, p) {
  return {
    chainId: dep.chainId,
    to: dep.router,
    data: encodeFunctionData({
      abi: routerAbi,
      functionName: "swapExactTokensForTokens",
      args: [p.amountIn, p.minOut, sideToZeroForOne(dep, p.side), key, "0x", p.recipient, p.deadline]
    }),
    value: 0n,
    gas: SWAP_GAS.swap,
    description: `Swap on the Poincar\xE9 pool (${p.side === "buy" ? "USDC \u2192 WETH" : "WETH \u2192 USDC"})`
  };
}
async function planSwap(client, dep, from, side, amountIn, opts = {}) {
  if (side !== "buy" && side !== "sell") throw new SwapParamError("side must be buy or sell");
  if (!isAddress(from, { strict: false }) || getAddress2(from) === zeroAddress) throw new SwapParamError("from must be a non-zero address");
  if (amountIn <= 0n) throw new SwapParamError("amount must be greater than zero");
  const slippageBps = opts.slippageBps ?? DEFAULT_SWAP_SLIPPAGE_BPS;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SWAP_SLIPPAGE_BPS) {
    throw new SwapParamError(`slippageBps must be an integer in 0..${MAX_SWAP_SLIPPAGE_BPS}`);
  }
  const deadlineSec = opts.deadlineSec ?? DEFAULT_SWAP_DEADLINE_SEC;
  if (!Number.isInteger(deadlineSec) || deadlineSec < 60 || deadlineSec > MAX_SWAP_DEADLINE_SEC) {
    throw new SwapParamError(`deadlineSec must be an integer in 60..${MAX_SWAP_DEADLINE_SEC}`);
  }
  const sender = getAddress2(from);
  let recipient = sender;
  if (opts.recipient !== void 0) {
    if (!isAddress(opts.recipient, { strict: false }) || getAddress2(opts.recipient) === zeroAddress) {
      throw new SwapParamError("recipient must be a non-zero address");
    }
    recipient = getAddress2(opts.recipient);
  }
  const { tokenIn, tokenOut } = swapTokens(dep, side);
  const [quote, key, allowance, midWad] = await Promise.all([
    quoteExactInput(client, dep, side, amountIn),
    readPoolKey(client, dep),
    client.readContract({ address: tokenIn, abi: erc20Abi, functionName: "allowance", args: [sender, dep.router] }),
    client.readContract({ address: dep.lens, abi: lensAbi, functionName: "midPriceWad" })
  ]);
  if (quote.amountOut === 0n) throw new SwapParamError("this amount quotes to zero output; try a larger amount");
  const mid = marketPrice(dep, midWad);
  const worse = side === "buy" ? quote.price / mid - 1 : 1 - quote.price / mid;
  if (!(mid > 0) || !(worse <= Math.min(quote.spread, MAX_SPREAD) + Math.min(quote.fee, MAX_FEE) + 0.1)) {
    throw new SwapParamError(`the quote (${quote.price.toFixed(2)} USDC per WETH) is more than 10% from the pool's price (${mid.toFixed(2)}): try a smaller amount, or check the RPC`);
  }
  const minOut = minOutFor(quote.amountOut, slippageBps);
  if (minOut === 0n) throw new SwapParamError("the slippage floor rounds to zero; try a larger amount or lower slippage");
  const now = BigInt(opts.now ?? Math.floor(Date.now() / 1e3));
  const deadline = now + BigInt(deadlineSec);
  const warnings = [];
  if (recipient !== sender) warnings.push(`The output goes to ${recipient}, not to the sender ${sender}. Only sign if you meant that.`);
  if (allowance === maxUint256) {
    warnings.push("This wallet has an UNLIMITED approval to the router for the input token. It is not needed: consider revoking it and approving exact amounts.");
  }
  const impact = worse - quote.spread - quote.fee;
  if (impact > 0.01) warnings.push(`This trade is large for the pool: it moves the price against you by ${(impact * 100).toFixed(1)}%. Splitting it up costs less.`);
  if (quote.spread > 0) {
    warnings.push(`This side pays a trend spread of ${(quote.spread * 100).toFixed(2)}% right now. Waiting for the trend to end avoids it.`);
  }
  const transactions = [];
  if (allowance < amountIn) transactions.push(buildSwapApproveTx(dep, side, amountIn));
  transactions.push(buildSwapTx(dep, key, { side, amountIn, minOut, recipient, deadline }));
  return { side, from: sender, recipient, tokenIn, tokenOut, amountIn, quote, minOut, slippageBps, deadline, allowance, warnings, transactions };
}

// src/lp.ts
import { encodeFunctionData as encodeFunctionData2, getAddress as getAddress3, isAddress as isAddress2, maxUint256 as maxUint2562, zeroAddress as zeroAddress2, zeroHash } from "viem";
var LP_GAS = { approve: 80000n, add: 3000000n, remove: 2500000n };
var LpParamError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "LpParamError";
  }
};
function depositTaken(r0, r1, desired0, desired1) {
  if (r0 === 0n || r1 === 0n) return { amount0: desired0, amount1: desired1 };
  const optimal1 = desired0 * r1 / r0;
  if (optimal1 <= desired1) return { amount0: desired0, amount1: optimal1 };
  return { amount0: desired1 * r0 / r1, amount1: desired1 };
}
function withdrawalOut(shares, r0, r1, supply) {
  if (supply === 0n) return { amount0: 0n, amount1: 0n };
  return { amount0: shares * r0 / supply, amount1: shares * r1 / supply };
}
function redeems(dep, shares, { r0, r1, supply }) {
  const { amount0, amount1 } = withdrawalOut(shares, r0, r1, supply);
  return fromPair(dep, [amount0, amount1]);
}
async function readPool(client, dep) {
  const [[r0, r1], supply] = await Promise.all([
    client.readContract({ address: dep.hook, abi: liquidityAbi, functionName: "reserves" }),
    client.readContract({ address: dep.hook, abi: liquidityAbi, functionName: "totalSupply" })
  ]);
  return { r0, r1, supply };
}
function checkAddress(v, name) {
  if (!isAddress2(v, { strict: false }) || getAddress3(v) === zeroAddress2) throw new LpParamError(`${name} must be a non-zero address`);
  return getAddress3(v);
}
function checkOptions(opts) {
  const slippageBps = opts.slippageBps ?? DEFAULT_SWAP_SLIPPAGE_BPS;
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > MAX_SWAP_SLIPPAGE_BPS) {
    throw new LpParamError(`slippageBps must be an integer in 0..${MAX_SWAP_SLIPPAGE_BPS}`);
  }
  const deadlineSec = opts.deadlineSec ?? DEFAULT_SWAP_DEADLINE_SEC;
  if (!Number.isInteger(deadlineSec) || deadlineSec < 60 || deadlineSec > MAX_SWAP_DEADLINE_SEC) {
    throw new LpParamError(`deadlineSec must be an integer in 60..${MAX_SWAP_DEADLINE_SEC}`);
  }
  return { slippageBps, deadline: BigInt(opts.now ?? Math.floor(Date.now() / 1e3)) + BigInt(deadlineSec) };
}
async function readPosition(client, dep, owner) {
  const who2 = checkAddress(owner, "owner");
  const [pool, shares] = await Promise.all([
    readPool(client, dep),
    client.readContract({ address: dep.hook, abi: liquidityAbi, functionName: "balanceOf", args: [who2] })
  ]);
  const { usdc, weth } = redeems(dep, shares, pool);
  const reserves = fromPair(dep, [pool.r0, pool.r1]);
  const price = usdcPerWeth(dep, reserves);
  return {
    owner: who2,
    shares,
    totalShares: pool.supply,
    sharePct: pool.supply === 0n ? 0 : fromWad(shares * WAD / pool.supply),
    usdc,
    weth,
    valueUsdc: Number(formatLeg(dep, "usdc", usdc)) + Number(formatLeg(dep, "weth", weth)) * price,
    reserves,
    price
  };
}
async function planAddLiquidity(client, dep, from, amount, opts = {}) {
  const sender = checkAddress(from, "from");
  const hasUsdc = amount.usdc !== void 0;
  const hasWeth = amount.weth !== void 0;
  if (hasUsdc === hasWeth) throw new LpParamError("give exactly one side: usdc or weth; the other is sized from the pool's ratio");
  const given = hasUsdc ? amount.usdc : amount.weth;
  if (given <= 0n) throw new LpParamError("amount must be greater than zero");
  const { slippageBps, deadline } = checkOptions(opts);
  const [{ r0, r1, supply }, alUsdc, alWeth] = await Promise.all([
    readPool(client, dep),
    client.readContract({ address: dep.usdc, abi: erc20Abi, functionName: "allowance", args: [sender, dep.hook] }),
    client.readContract({ address: dep.weth, abi: erc20Abi, functionName: "allowance", args: [sender, dep.hook] })
  ]);
  if (supply === 0n || r0 === 0n || r1 === 0n) throw new LpParamError("the pool has not been seeded; the first deposit sets the curve and is not done through this tool");
  const [given0, given1] = toPair(dep, { usdc: amount.usdc, weth: amount.weth });
  const a0 = given0 ?? given1 * r0 / r1;
  const a1 = a0 * r1 / r0;
  const { usdc, weth } = fromPair(dep, [a0, a1]);
  if (usdc === 0n || weth === 0n) throw new LpParamError("too small: one side rounds to zero at the pool's ratio");
  const expectedShares = [a0 * supply / r0, a1 * supply / r1].reduce((a, b) => a < b ? a : b);
  if (expectedShares === 0n) throw new LpParamError("too small: the deposit would mint no shares");
  const warnings = [];
  for (const [sym, al] of [["USDC", alUsdc], ["WETH", alWeth]]) {
    if (al === maxUint2562) warnings.push(`This wallet has an UNLIMITED ${sym} approval to the hook. It is not needed: consider revoking it.`);
  }
  const transactions = [];
  for (const [token, sym, need, have] of [[dep.usdc, "USDC", usdc, alUsdc], [dep.weth, "WETH", weth, alWeth]]) {
    if (have < need) {
      transactions.push({
        chainId: dep.chainId,
        to: token,
        data: encodeFunctionData2({ abi: erc20Abi, functionName: "approve", args: [dep.hook, need] }),
        value: 0n,
        gas: LP_GAS.approve,
        description: `Approve exactly this deposit's ${sym} for the Poincar\xE9 hook`
      });
    }
  }
  const usdcMin = minOutFor(usdc, slippageBps);
  const wethMin = minOutFor(weth, slippageBps);
  const [amount0Min, amount1Min] = toPair(dep, { usdc: usdcMin, weth: wethMin });
  transactions.push({
    chainId: dep.chainId,
    to: dep.hook,
    data: encodeFunctionData2({
      abi: liquidityAbi,
      functionName: "addLiquidity",
      args: [{ amount0Desired: a0, amount1Desired: a1, amount0Min, amount1Min, deadline, tickLower: 0, tickUpper: 0, userInputSalt: zeroHash }]
    }),
    value: 0n,
    gas: LP_GAS.add,
    description: "Add liquidity to the Poincar\xE9 pool"
  });
  return { from: sender, usdc, weth, usdcMin, wethMin, expectedShares, slippageBps, deadline, warnings, transactions };
}
async function planRemoveLiquidity(client, dep, from, amount, opts = {}) {
  const sender = checkAddress(from, "from");
  const hasPct = amount.percent !== void 0;
  const hasShares = amount.shares !== void 0;
  if (hasPct === hasShares) throw new LpParamError("give exactly one of percent or shares");
  if (hasPct && (!Number.isFinite(amount.percent) || amount.percent <= 0 || amount.percent > 100)) {
    throw new LpParamError("percent must be greater than 0 and at most 100");
  }
  const { slippageBps, deadline } = checkOptions(opts);
  const [pool, balance] = await Promise.all([
    readPool(client, dep),
    client.readContract({ address: dep.hook, abi: liquidityAbi, functionName: "balanceOf", args: [sender] })
  ]);
  if (balance === 0n) throw new LpParamError("this address holds no LP shares");
  const shares = hasShares ? amount.shares : amount.percent === 100 ? balance : balance * BigInt(Math.round(amount.percent * 100)) / 10000n;
  if (shares <= 0n) throw new LpParamError("too small: that is zero shares");
  if (shares > balance) throw new LpParamError(`only ${balance} shares are held`);
  const { usdc, weth } = redeems(dep, shares, pool);
  if (usdc === 0n && weth === 0n) throw new LpParamError("too small: the burn would return nothing");
  const usdcMin = minOutFor(usdc, slippageBps);
  const wethMin = minOutFor(weth, slippageBps);
  const [amount0Min, amount1Min] = toPair(dep, { usdc: usdcMin, weth: wethMin });
  return {
    from: sender,
    shares,
    usdc,
    weth,
    usdcMin,
    wethMin,
    slippageBps,
    deadline,
    warnings: [],
    transactions: [{
      chainId: dep.chainId,
      to: dep.hook,
      data: encodeFunctionData2({
        abi: liquidityAbi,
        functionName: "removeLiquidity",
        args: [{ liquidity: shares, amount0Min, amount1Min, deadline, tickLower: 0, tickUpper: 0, userInputSalt: zeroHash }]
      }),
      value: 0n,
      gas: LP_GAS.remove,
      description: "Remove liquidity from the Poincar\xE9 pool"
    }]
  };
}

// src/alerts.ts
var ALERT_EVENTS = ["trend-started", "trend-ended", "trend-flipped", "evidence-building", "spread-engaged", "spread-released"];
var DEFAULT_ALERT_EVENTS = ["trend-started", "trend-ended", "trend-flipped", "spread-engaged", "spread-released"];
function toSnapshot(r) {
  return {
    blockNumber: r.blockNumber,
    price: r.price,
    trend: r.trend,
    level: r.level,
    gated: r.gated,
    withTrendSide: r.withTrendSide,
    evidence: { up: r.evidence.up, down: r.evidence.down, threshold: r.evidence.threshold, progress: r.evidence.progress },
    spread: { buy: r.spread.buy, sell: r.spread.sell }
  };
}
var SNAPSHOT_VERSION = 2;
function serializeSnapshot(s, chainId) {
  return JSON.stringify({ version: SNAPSHOT_VERSION, chainId, ...s, blockNumber: s.blockNumber.toString() }, null, 2) + "\n";
}
var isNum = (v) => typeof v === "number" && Number.isFinite(v);
var isSide = (v) => v === null || v === "buy" || v === "sell";
function parseSnapshot(text, chainId) {
  if (!text) return null;
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!o || o.version !== SNAPSHOT_VERSION || o.chainId !== chainId) return null;
  if (typeof o.blockNumber !== "string" || !/^\d+$/.test(o.blockNumber)) return null;
  if (!isNum(o.price) || !["up", "down", "none"].includes(o.trend) || !["calm", "building", "engaged"].includes(o.level)) return null;
  if (typeof o.gated !== "boolean" || !isSide(o.withTrendSide)) return null;
  const e = o.evidence, sp = o.spread;
  if (!e || !isNum(e.up) || !isNum(e.down) || !isNum(e.threshold) || !isNum(e.progress)) return null;
  if (!sp || !isNum(sp.buy) || !isNum(sp.sell)) return null;
  return {
    blockNumber: BigInt(o.blockNumber),
    price: o.price,
    trend: o.trend,
    level: o.level,
    gated: o.gated,
    withTrendSide: o.withTrendSide,
    evidence: { up: e.up, down: e.down, threshold: e.threshold, progress: e.progress },
    spread: { buy: sp.buy, sell: sp.sell }
  };
}
var pct = (x) => `${(x * 100).toFixed(2)}%`;
var usd = (x) => x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
var who = (s) => s === "buy" ? "buyers" : "sellers";
var maxSpread = (s) => Math.max(s.spread.buy, s.spread.sell);
var chargedSide = (s) => s.spread.buy >= s.spread.sell ? "buy" : "sell";
function calmBefore(next) {
  return {
    ...next,
    trend: "none",
    level: "calm",
    gated: false,
    withTrendSide: null,
    evidence: { ...next.evidence, up: 0, down: 0, progress: 0 },
    spread: { buy: 0, sell: 0 }
  };
}
function alertsBetween(prev, next, rules) {
  if (!prev || next.blockNumber <= prev.blockNumber) return [];
  return collect(prev, next, rules, false);
}
function currentAlerts(next, rules) {
  return collect(calmBefore(next), next, rules, true);
}
function collect(prev, next, rules, fromCalm) {
  const out = [];
  const mid = `Mid ${usd(next.price)} USDC per WETH.`;
  for (const e of diffRegime(prev, next)) {
    if (!rules.events.includes(e.type)) continue;
    switch (e.type) {
      case "trend-started":
        out.push({ type: e.type, snapshot: next, side: e.withTrendSide, summary: `Poincar\xE9: confirmed ${e.trend}-trend; ${who(e.withTrendSide)} push with it. ${mid}` });
        break;
      case "trend-ended":
        out.push({ type: e.type, snapshot: next, summary: `Poincar\xE9: the ${e.previous}-trend ended. ${mid}` });
        break;
      case "trend-flipped":
        out.push({ type: e.type, snapshot: next, side: e.withTrendSide, summary: `Poincar\xE9: the trend flipped from ${e.from} to ${e.to}; ${who(e.withTrendSide)} now push with it. ${mid}` });
        break;
      case "evidence-building":
        out.push({ type: e.type, snapshot: next, summary: `Poincar\xE9: evidence for a${e.direction === "up" ? "n up" : " down"}-trend is building (${Math.round(e.progress * 100)}% of the threshold). ${mid}` });
        break;
      case "spread-engaged":
        out.push({ type: e.type, snapshot: next, side: e.side, summary: `Poincar\xE9: ${who(e.side)} now pay a ${pct(e.spread)} trend spread, kept by LPs. ${mid}` });
        break;
      case "spread-released":
        out.push({ type: e.type, snapshot: next, side: e.side, summary: `Poincar\xE9: the trend spread on ${who(e.side)} was released; they trade at the normal fee again. ${mid}` });
        break;
    }
  }
  if (rules.spreadAbove !== void 0 && maxSpread(prev) < rules.spreadAbove && maxSpread(next) >= rules.spreadAbove) {
    const side = chargedSide(next);
    out.push({ type: "spread-above", snapshot: next, side, threshold: rules.spreadAbove, summary: `Poincar\xE9: the trend spread reached ${pct(rules.spreadAbove)} or more: ${who(side)} pay ${pct(next.spread[side])}. ${mid}` });
  }
  if (rules.priceBelow !== void 0 && next.price > 0 && next.price < rules.priceBelow && (fromCalm || prev.price <= 0 || prev.price >= rules.priceBelow)) {
    out.push({ type: "price-below", snapshot: next, threshold: rules.priceBelow, summary: `Poincar\xE9: the price is below ${usd(rules.priceBelow)} USDC per WETH (now ${usd(next.price)}).` });
  }
  if (rules.priceAbove !== void 0 && next.price > rules.priceAbove && (fromCalm || prev.price <= rules.priceAbove)) {
    out.push({ type: "price-above", snapshot: next, threshold: rules.priceAbove, summary: `Poincar\xE9: the price is above ${usd(rules.priceAbove)} USDC per WETH (now ${usd(next.price)}).` });
  }
  return out;
}
function alertPayload(a, chainId, now = /* @__PURE__ */ new Date()) {
  return {
    source: "poincare-alerts",
    version: 1,
    event: a.type,
    summary: a.summary,
    chainId,
    blockNumber: a.snapshot.blockNumber.toString(),
    price: a.snapshot.price,
    trend: a.snapshot.trend,
    spread: { ...a.snapshot.spread },
    ...a.side ? { side: a.side } : {},
    ...a.threshold !== void 0 ? { threshold: a.threshold } : {},
    at: now.toISOString()
  };
}

// src/dca.ts
import { getAddress as getAddress4 } from "viem";
var DCA_STATUS = [
  "ready",
  "unknown",
  "cancelled",
  "filled",
  "expired",
  "not-started",
  "waiting-for-slot",
  "spread-too-high",
  "trend-against",
  "below-limit",
  "paused",
  // v2 contract only (appended, so every earlier code keeps its number)
  "price-moved"
];
var DCA_STATUS_TEXT = {
  ready: "The next slice can fill now.",
  unknown: "No such order.",
  cancelled: "The order was cancelled; its remaining budget was refunded.",
  filled: "Nothing is left to fill: the order completed, or what was left was refunded (see refunded).",
  expired: "The deadline passed; the unfilled budget can be refunded to the owner.",
  "not-started": "The order has not reached its start time.",
  "waiting-for-slot": "This slot is already filled; the next slice opens at the next slot.",
  "spread-too-high": "The trend spread on this order's side is above its cap; the slice is held.",
  "trend-against": "A trend runs with this order's side (the side the pool charges); the order is paused until it ends.",
  "below-limit": "The pool price is worse than the order's limit price.",
  paused: "The owner paused the order; no slice fills until it is resumed.",
  "price-moved": "A trade earlier in this block moved the price against the order by more than its max slippage; the slice waits for a later block."
};
var statusOf = (code) => DCA_STATUS[code] ?? "unknown";
var MIN_INTERVAL = 60;
var MAX_SLICES = 1e4;
var MAX_AHEAD_SEC = 5n * 365n * 86400n;
var MAX_MIN_PRICE_WAD = (1n << 128n) - 1n;
var DEFAULT_MAX_SPREAD_BPS = 100;
var DEFAULT_LIMIT_TOLERANCE_BPS = 1e3;
var DcaParamError = class extends Error {
  /** The same reason string PoincareDCA reverts with. */
  reason;
  constructor(reason, detail) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = "DcaParamError";
    this.reason = reason;
  }
};
var ZERO = "0x0000000000000000000000000000000000000000";
function limitToMinPriceWad(pool, side, limitPrice) {
  const p = decimalToWad(limitPrice);
  if (p === 0n) throw new DcaParamError("limitPrice", "must be above zero");
  const unit = unitsOf(pool);
  const min = side === "buy" ? WAD * WAD * unit.weth / (p * unit.usdc) : p * unit.usdc / unit.weth;
  if (min === 0n) throw new DcaParamError("limitPrice", "out of range");
  return min;
}
function autoLimitPrice(side, referencePrice, toleranceBps = DEFAULT_LIMIT_TOLERANCE_BPS) {
  if (!Number.isInteger(toleranceBps) || toleranceBps < 0 || toleranceBps >= 1e4) {
    throw new DcaParamError("limitTolerance", "0..9999 bps");
  }
  const ref = decimalToWad(referencePrice);
  if (ref === 0n) throw new DcaParamError("referencePrice", "must be above zero");
  const t = BigInt(toleranceBps);
  const wad = side === "buy" ? ref * (BPS + t) / BPS : ref * (BPS - t) / BPS;
  if (wad === 0n) throw new DcaParamError("referencePrice", "too small");
  return wadToDecimal(wad);
}
function isUnprotectedAcrossBlocks(p) {
  return p.minPriceWad === 0n && p.maxSpreadBps >= 1e4;
}
function minPriceWadToLimit(pool, side, minPriceWad) {
  if (minPriceWad === 0n) return null;
  const unit = unitsOf(pool);
  return fromWad(side === "buy" ? WAD * WAD * unit.weth / (minPriceWad * unit.usdc) : minPriceWad * unit.weth / unit.usdc);
}
function buildOrderParams(pool, input, nowSec = Math.floor(Date.now() / 1e3)) {
  if (input.side !== "buy" && input.side !== "sell") throw new DcaParamError("side", "must be buy or sell");
  const now = BigInt(nowSec);
  const startTime = input.startTime === void 0 ? 0n : BigInt(input.startTime);
  const effectiveStart = startTime === 0n ? now : startTime;
  const slices = input.slices;
  const interval = input.interval;
  const deadline = input.deadline !== void 0 ? BigInt(input.deadline) : input.duration !== void 0 ? effectiveStart + BigInt(Math.max(0, Math.trunc(input.duration))) : effectiveStart + BigInt(Math.max(0, slices)) * BigInt(interval);
  const p = {
    zeroForOne: sideToZeroForOne(pool, input.side),
    amountIn: parseLeg(pool, inputLeg(input.side), input.amount),
    slices,
    interval,
    startTime,
    deadline,
    maxSpreadBps: input.maxSpreadBps ?? DEFAULT_MAX_SPREAD_BPS,
    pauseOnTrend: input.pauseOnTrend ?? false,
    catchUp: input.catchUp ?? true,
    maxSlippageBps: input.maxSlippageBps ?? 50,
    minPriceWad: orderMinPriceWad(pool, input),
    recipient: input.recipient ? getAddress4(input.recipient) : ZERO
  };
  validateOrderParams(p, now, void 0, input.minSlice);
  return p;
}
function withReferencePrice(input, price) {
  if (input.limitPrice !== void 0 || input.referencePrice !== void 0) return input;
  if (!Number.isFinite(price) || price <= 0) return input;
  return { ...input, referencePrice: price };
}
function orderMinPriceWad(pool, input) {
  if (input.limitPrice === null) return 0n;
  if (input.limitPrice !== void 0) return limitToMinPriceWad(pool, input.side, input.limitPrice);
  if (input.referencePrice === void 0) return 0n;
  return limitToMinPriceWad(pool, input.side, autoLimitPrice(input.side, input.referencePrice, input.limitToleranceBps));
}
function validateOrderParams(p, nowSec, dca, minSlice) {
  const start = p.startTime === 0n ? nowSec : p.startTime;
  if (p.amountIn <= 0n) throw new DcaParamError("amountIn");
  if (!Number.isInteger(p.slices) || p.slices <= 0 || p.slices > MAX_SLICES) throw new DcaParamError("slices", `1..${MAX_SLICES}`);
  if (p.amountIn < BigInt(p.slices)) throw new DcaParamError("amountIn below slices");
  if (!Number.isInteger(p.interval) || p.interval < MIN_INTERVAL) throw new DcaParamError("interval", `at least ${MIN_INTERVAL}s`);
  if (start < nowSec) throw new DcaParamError("startTime", "in the past");
  if (start > nowSec + MAX_AHEAD_SEC || p.deadline > nowSec + 2n * MAX_AHEAD_SEC) throw new DcaParamError("startTime", "more than 5 years ahead: dates are in seconds, not milliseconds");
  if (!inBps(p.maxSpreadBps) || !inBps(p.maxSlippageBps)) throw new DcaParamError("bps", "0..10000");
  if (dca && p.recipient.toLowerCase() === dca.toLowerCase()) throw new DcaParamError("recipient");
  const lastPlanned = start + BigInt(p.slices - 1) * BigInt(p.interval);
  if (p.deadline <= lastPlanned) throw new DcaParamError("deadline", "every slice must open before the deadline");
  validateSize(p.amountIn, p.slices, p.minPriceWad, minSlice);
}
function validateSize(budget, slices, minPriceWad, minSlice) {
  if (minPriceWad > MAX_MIN_PRICE_WAD) throw new DcaParamError("minPrice", "limit price out of range");
  if (minSlice !== void 0 && minSlice > 0n && budget / BigInt(slices) < minSlice) {
    throw new DcaParamError("slice size", `each slice must be at least ${minSlice} base units`);
  }
}
var inBps = (v) => Number.isInteger(v) && v >= 0 && v <= 1e4;
function toDcaOrder(pool, id, o) {
  return { ...o, id, side: zeroForOneToSide(pool, o.zeroForOne) };
}
function slotInfo(o, now) {
  const interval = BigInt(o.interval);
  const lastSlot = o.deadline > o.startTime ? (o.deadline - o.startTime - 1n) / interval : 0n;
  let slot = now >= o.startTime ? (now - o.startTime) / interval : 0n;
  if (slot > lastSlot) slot = lastSlot;
  const next = o.startTime + (slot + 1n) * interval;
  return { slot, lastSlot, nextSlotAt: now < o.startTime ? o.startTime : next < o.deadline ? next : 0n };
}
function sliceAmount(o, slot, lastSlot) {
  const base2 = o.scheduleBudget / BigInt(o.slices);
  let amt = base2;
  if (o.catchUp) {
    const slotsLeft = lastSlot - slot + 1n;
    const even = (o.remaining + slotsLeft - 1n) / slotsLeft;
    if (even > amt) amt = even;
  }
  if (o.scheduleFilled + 1 >= o.slices || amt > o.remaining) amt = o.remaining;
  return amt;
}
function buildEditParams(pool, o, input, nowSec = Math.floor(Date.now() / 1e3)) {
  const now = BigInt(nowSec);
  if (o.cancelled || o.remaining === 0n) throw new DcaParamError("closed", "the order is no longer open");
  const slices = input.slices ?? o.slices;
  const interval = input.interval ?? o.interval;
  const startTime = input.startTime === void 0 ? 0n : BigInt(input.startTime);
  const start = startTime === 0n ? now : startTime;
  const deadline = input.deadline !== void 0 ? BigInt(input.deadline) : input.duration !== void 0 ? start + BigInt(Math.max(0, Math.trunc(input.duration))) : start + BigInt(Math.max(0, slices)) * BigInt(interval);
  const p = {
    slices,
    interval,
    startTime,
    deadline,
    maxSpreadBps: input.maxSpreadBps ?? o.maxSpreadBps,
    pauseOnTrend: input.pauseOnTrend ?? o.pauseOnTrend,
    catchUp: input.catchUp ?? o.catchUp,
    maxSlippageBps: input.maxSlippageBps ?? o.maxSlippageBps,
    minPriceWad: input.limitPrice === void 0 ? o.minPriceWad : input.limitPrice === null ? 0n : limitToMinPriceWad(pool, o.side, input.limitPrice)
  };
  validateOrderParams(
    {
      zeroForOne: o.zeroForOne,
      amountIn: o.remaining,
      slices: p.slices,
      interval: p.interval,
      startTime: p.startTime,
      deadline: p.deadline,
      maxSpreadBps: p.maxSpreadBps,
      pauseOnTrend: p.pauseOnTrend,
      catchUp: p.catchUp,
      maxSlippageBps: p.maxSlippageBps,
      minPriceWad: p.minPriceWad,
      recipient: o.recipient
    },
    now,
    void 0,
    input.minSlice
  );
  return p;
}
function planSlice(o, ctx) {
  const plan = { status: "ready", amountIn: 0n, minOut: 0n, slot: 0n, nextSlotAt: 0n };
  const done = (status) => ({ ...plan, status });
  if (o.cancelled) return done("cancelled");
  if (o.remaining === 0n) return done("filled");
  if (ctx.now > o.deadline) return done("expired");
  if (o.paused) return done("paused");
  if (ctx.now < o.startTime) return { ...done("not-started"), nextSlotAt: o.startTime };
  const { slot, lastSlot, nextSlotAt } = slotInfo(o, ctx.now);
  plan.slot = slot;
  plan.nextSlotAt = nextSlotAt;
  plan.amountIn = sliceAmount(o, slot, lastSlot);
  if (o.lastSlotPlusOne > slot) return done("waiting-for-slot");
  if (o.scheduleFilled === 0 && ctx.lastFillAt && ctx.now < ctx.lastFillAt + BigInt(MIN_INTERVAL)) {
    const at = ctx.lastFillAt + BigInt(MIN_INTERVAL);
    return { ...done("waiting-for-slot"), nextSlotAt: at < o.deadline ? at : 0n };
  }
  if (ctx.spreadBps > o.maxSpreadBps) return done("spread-too-high");
  if (o.pauseOnTrend && ctx.trendWithSide) return done("trend-against");
  if (o.maxSlippageBps < 1e4 && ctx.priceMoved) return done("price-moved");
  if (ctx.quoteOut === void 0) return plan;
  const limitOut = o.minPriceWad === 0n ? 0n : (plan.amountIn * o.minPriceWad + WAD - 1n) / WAD;
  if (ctx.quoteOut < limitOut) return done("below-limit");
  const slipOut = ctx.quoteOut * (BPS - BigInt(o.maxSlippageBps)) / BPS;
  plan.minOut = limitOut > slipOut ? limitOut : slipOut;
  return plan;
}
var afterFillFee = (amountIn, feeBps = 0) => amountIn - amountIn * BigInt(feeBps) / BPS;
async function planSliceQuoted(o, ctx, quoteOut) {
  const first = planSlice(o, ctx);
  if (first.status !== "ready" || first.amountIn === 0n) return first;
  let out;
  try {
    out = await quoteOut(afterFillFee(first.amountIn, ctx.fillFeeBps));
  } catch (e) {
    return { ...first, quoteError: safeErrorText(e) };
  }
  return planSlice(o, { ...ctx, quoteOut: out });
}
var spentOf = (o) => o.amountIn - o.remaining - o.refunded;
var progressOf = (o) => o.amountIn === 0n ? 0 : Number(spentOf(o) * 10000n / o.amountIn) / 1e4;

// src/plans.ts
var FREQUENCIES = {
  "5m": 300,
  "15m": 900,
  "1h": 3600,
  "4h": 14400,
  "1d": 86400,
  "1w": 604800
};
var FREQUENCY_LABEL = {
  "5m": "Every 5 min",
  "15m": "Every 15 min",
  "1h": "Hourly",
  "4h": "Every 4 hours",
  "1d": "Daily",
  "1w": "Weekly"
};
var PROTECTIONS = {
  /** Skip a buy while this side pays the trend spread; later buys make it up. The Poincaré default. */
  "spread-guard": { maxSpreadBps: 0, pauseOnTrend: false, catchUp: true },
  /** Also hold while a trend runs with this side, before the spread has even ramped. */
  "trend-pause": { maxSpreadBps: 0, pauseOnTrend: true, catchUp: true },
  /**
   * Buy every period through an ordinary trend, like a plain recurring buy, but hold while this
   * side's spread is above DEFAULT_MAX_SPREAD_BPS (1%). With no cap a pool pushed in the block
   * before a slot fills the slice at the pushed price (battle test F-3); the push arms the spread
   * and the cap holds the slice. To pay any spread, set `maxSpreadBps: 10_000` on the order.
   */
  "always": { maxSpreadBps: DEFAULT_MAX_SPREAD_BPS, pauseOnTrend: false, catchUp: true }
};
var PROTECTION_TEXT = {
  "spread-guard": {
    title: "Spread guard",
    detail: "Never pays the trend spread. A fill that would pay it waits, and later fills catch up so the plan still finishes."
  },
  "trend-pause": {
    title: "Trend pause",
    detail: "Also waits while a trend runs in your direction, before any spread is charged. Most patient."
  },
  always: {
    title: "Always fill",
    detail: "Fills every period through an ordinary trend, like a plain recurring order on an exchange. Waits only while the trend spread on your side is above 1%, which is also what a pushed pool looks like; later fills catch up."
  }
};
function recurringOrder(r) {
  const interval = typeof r.frequency === "number" ? r.frequency : FREQUENCIES[r.frequency];
  const times = BigInt(Math.max(0, Math.trunc(r.count)));
  const per = r.amountPerBuy;
  return {
    side: r.side,
    amount: typeof per === "bigint" ? per * times : wadToDecimal(decimalToWad(per) * times),
    slices: r.count,
    interval,
    startTime: r.startTime,
    ...PROTECTIONS[r.protection ?? "spread-guard"],
    limitPrice: r.limitPrice,
    referencePrice: r.referencePrice,
    limitToleranceBps: r.limitToleranceBps,
    maxSlippageBps: r.maxSlippageBps,
    recipient: r.recipient,
    minSlice: r.minSlice
  };
}
function twapOrder(t) {
  const slices = t.slices ?? twapSlices(t.durationSec);
  const interval = Math.max(60, Math.floor(t.durationSec / slices));
  return {
    side: t.side,
    amount: t.total,
    slices,
    interval,
    startTime: t.startTime,
    duration: t.durationSec,
    ...PROTECTIONS[t.protection ?? "spread-guard"],
    limitPrice: t.limitPrice,
    referencePrice: t.referencePrice,
    limitToleranceBps: t.limitToleranceBps,
    maxSlippageBps: t.maxSlippageBps,
    recipient: t.recipient,
    minSlice: t.minSlice
  };
}
function twapSlices(durationSec) {
  return Math.min(48, Math.max(2, Math.round(durationSec / 300)));
}

// src/dcaClient.ts
import {
  encodeFunctionData as encodeFunctionData3,
  parseEventLogs
} from "viem";
var DCA_GAS = {
  approve: 80000n,
  createOrder: 450000n,
  executeSlice: 1500000n,
  cancel: 200000n,
  closeExpired: 200000n,
  pause: 80000n,
  resume: 80000n,
  editOrder: 150000n
};
var inputToken = (dep, side) => dep[inputLeg(side)];
async function getOrder(client, dep, id) {
  const o = await client.readContract({ address: requireDca(dep), abi: dcaAbi, functionName: "getOrder", args: [id] });
  if (o.owner === "0x0000000000000000000000000000000000000000") return null;
  return toDcaOrder(dep, id, o);
}
async function getOrderIdsOf(client, dep, owner) {
  return client.readContract({ address: requireDca(dep), abi: dcaAbi, functionName: "ordersOf", args: [owner] });
}
async function getOrdersOf(client, dep, owner, limit) {
  const ids = (await getOrderIdsOf(client, dep, owner)).slice(limit === void 0 ? 0 : -limit);
  const orders = await Promise.all(ids.map((id) => getOrder(client, dep, id)));
  return orders.filter((o) => o !== null);
}
async function getOpenOrderIds(client, dep, pageSize = 200n) {
  const dca = requireDca(dep);
  const total = await client.readContract({ address: dca, abi: dcaAbi, functionName: "openOrderCount" });
  const ids = [];
  for (let off = 0n; off < total; off += pageSize) {
    ids.push(...await client.readContract({ address: dca, abi: dcaAbi, functionName: "openOrders", args: [off, pageSize] }));
  }
  return ids;
}
async function previewSlice(client, dep, id) {
  const p = await client.readContract({ address: requireDca(dep), abi: dcaAbi, functionName: "canExecute", args: [id] });
  return {
    status: statusOf(p.status),
    amountIn: p.amountIn,
    quoteOut: p.quoteOut,
    minOut: p.minOut,
    spreadBps: Number(p.spreadBps),
    slot: p.slot,
    nextSlotAt: p.nextSlotAt
  };
}
async function allowanceFor(client, dep, owner, side, atBlock) {
  const read = (blockNumber) => client.readContract({ address: inputToken(dep, side), abi: erc20Abi, functionName: "allowance", args: [owner, requireDca(dep)], blockNumber });
  if (atBlock === void 0) return read();
  for (let attempt = 1; ; attempt++) {
    try {
      return await read(atBlock);
    } catch (e) {
      if (attempt >= 10) throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}
function buildApproveTx(dep, side, amount) {
  return {
    chainId: dep.chainId,
    to: inputToken(dep, side),
    data: encodeFunctionData3({ abi: erc20Abi, functionName: "approve", args: [requireDca(dep), amount] }),
    value: 0n,
    gas: DCA_GAS.approve,
    description: `Approve ${LEG_SYMBOL[inputLeg(side)]} for the DCA contract`
  };
}
function buildCreateOrderTx(dep, p) {
  return {
    chainId: dep.chainId,
    to: requireDca(dep),
    data: encodeFunctionData3({
      abi: dcaAbi,
      functionName: "createOrder",
      args: [{
        zeroForOne: p.zeroForOne,
        amountIn: p.amountIn,
        slices: p.slices,
        interval: p.interval,
        startTime: p.startTime,
        deadline: p.deadline,
        maxSpreadBps: p.maxSpreadBps,
        pauseOnTrend: p.pauseOnTrend,
        catchUp: p.catchUp,
        maxSlippageBps: p.maxSlippageBps,
        minPriceWad: p.minPriceWad,
        recipient: p.recipient
      }]
    }),
    value: 0n,
    gas: DCA_GAS.createOrder,
    description: `Create a DCA order (${p.slices} slices)`
  };
}
var simple = (fn, label) => (dep, id) => ({
  chainId: dep.chainId,
  to: requireDca(dep),
  data: encodeFunctionData3({ abi: dcaAbi, functionName: fn, args: [id] }),
  value: 0n,
  gas: DCA_GAS[fn],
  description: `${label} DCA order #${id}`
});
var executeSlice = simple("executeSlice", "Fill a slice of");
var buildExecuteSliceTx = (dep, id, minOut = 0n) => minOut > 0n && dep.dcaMinOut ? { ...executeSlice(dep, id), data: encodeFunctionData3({ abi: dcaAbi, functionName: "executeSliceMin", args: [id, minOut] }) } : executeSlice(dep, id);
var buildCancelTx = simple("cancel", "Cancel");
var buildPauseTx = simple("pause", "Pause");
var buildResumeTx = simple("resume", "Resume");
function buildEditTx(dep, id, p) {
  return {
    chainId: dep.chainId,
    to: requireDca(dep),
    data: encodeFunctionData3({
      abi: dcaAbi,
      functionName: "editOrder",
      args: [id, {
        slices: p.slices,
        interval: p.interval,
        startTime: p.startTime,
        deadline: p.deadline,
        maxSpreadBps: p.maxSpreadBps,
        pauseOnTrend: p.pauseOnTrend,
        catchUp: p.catchUp,
        maxSlippageBps: p.maxSlippageBps,
        minPriceWad: p.minPriceWad
      }]
    }),
    value: 0n,
    gas: DCA_GAS.editOrder,
    description: `Edit DCA order #${id} (${p.slices} slices)`
  };
}
var buildCloseExpiredTx = simple("closeExpired", "Refund expired");
async function planCreateOrder(client, dep, owner, p, opts = {}) {
  const side = zeroForOneToSide(dep, p.zeroForOne);
  const allowance = await allowanceFor(client, dep, owner, side, opts.atBlock);
  return [...allowance < p.amountIn ? [buildApproveTx(dep, side, p.amountIn)] : [], buildCreateOrderTx(dep, p)];
}
var TxRevertedError = class extends Error {
  constructor(hash) {
    super(`transaction ${hash} reverted`);
    this.hash = hash;
    this.name = "TxRevertedError";
  }
  hash;
};
async function assertChain(client, dep) {
  const id = await client.getChainId();
  if (id !== dep.chainId) throw new WrongChainError(dep.chainId, id);
}
var WrongChainError = class extends Error {
  constructor(expected, actual) {
    super(`expected chain ${expected}, got ${actual ?? "none"}`);
    this.name = "WrongChainError";
  }
};
async function sendTx(wallet, client, tx, opts = {}) {
  const account = opts.account ?? wallet.account;
  if (!account) throw new Error("the wallet client has no account");
  const chain = opts.chain ?? wallet.chain;
  if (chain?.id !== tx.chainId) throw new WrongChainError(tx.chainId, chain?.id);
  const hash = await wallet.sendTransaction({
    account,
    chain,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    gas: tx.gas,
    ...opts.fees
    // explicit caps: the wallet never re-estimates fees at send time
  });
  let replaced;
  const receipt = await client.waitForTransactionReceipt({ hash, timeout: opts.timeoutMs, onReplaced: (r) => {
    if (r.reason !== "repriced") replaced = r.reason;
  } });
  if (replaced) throw new Error(`transaction ${hash} was ${replaced}`);
  if (receipt.status !== "success") throw new TxRevertedError(hash);
  return receipt;
}
function orderIdFromReceipt(dep, receipt) {
  const dca = requireDca(dep).toLowerCase();
  const logs = parseEventLogs({ abi: dcaAbi, eventName: "OrderCreated", logs: receipt.logs.filter((l) => l.address.toLowerCase() === dca) });
  if (!logs.length) throw new Error("no OrderCreated event in this receipt");
  return logs[0].args.id;
}

// src/client.ts
import { createPublicClient, http } from "viem";
import { base, unichainSepolia } from "viem/chains";
function chainOf(dep) {
  const chain = [unichainSepolia, base].find((c) => c.id === dep.chainId);
  if (!chain) throw new Error(`no viem chain for chain id ${dep.chainId}: pass your own publicClient`);
  return chain;
}
function createPoincareClient(opts = {}) {
  const deployment = opts.deployment ?? UNICHAIN_SEPOLIA;
  const orderParams = (input) => buildOrderParams(deployment, { minSlice: deployment.dcaMinSlice?.[inputLeg(input.side)], ...input });
  const editParams = (o, input) => buildEditParams(deployment, o, { minSlice: deployment.dcaMinSlice?.[inputLeg(o.side)], ...input });
  const publicClient = opts.publicClient ?? createPublicClient({ chain: chainOf(deployment), transport: http(opts.rpcUrl ?? deployment.rpcUrl) });
  const wallet = opts.walletClient;
  const needWallet = () => {
    if (!wallet) throw new Error("this call sends a transaction: pass walletClient to createPoincareClient");
    return wallet;
  };
  let lastBlock;
  const send = async (tx) => {
    const r = await sendTx(needWallet(), publicClient, tx);
    if (lastBlock === void 0 || r.blockNumber > lastBlock) lastBlock = r.blockNumber;
    return r;
  };
  const livePrice = async () => {
    const { price } = await readRegime(publicClient, deployment);
    if (!Number.isFinite(price) || price <= 0) throw new DcaParamError("limitPrice", "the pool price could not be read: try again, or set a limit");
    return price;
  };
  const withAutoLimit = async (input) => input.limitPrice !== void 0 || input.referencePrice !== void 0 ? input : withReferencePrice(input, await livePrice());
  const owner = () => {
    const a = needWallet().account?.address;
    if (!a) throw new Error("the wallet client has no account");
    return a;
  };
  return {
    deployment,
    publicClient,
    /** Sign and send one built transaction (swap, LP or DCA) and wait for it; throws on a revert. */
    send,
    /** The regime the next swap of this block would see. */
    regime: () => readRegime(publicClient, deployment),
    /** Report regime changes (trend started/ended/flipped, evidence building, spread engaged/released). */
    watchRegime: (h) => watchRegime(publicClient, deployment, h),
    /** The hook's DetectorSample trace for a block range. */
    history: (fromBlock, toBlock) => regimeHistory(publicClient, deployment, { fromBlock, toBlock }),
    /** Exact-input quote; `amount` in input-token units (USDC to buy, WETH to sell). */
    quote: (side, amount) => quoteExactInput(publicClient, deployment, side, parseLeg(deployment, inputLeg(side), amount)),
    /** The pool key, read from the hook. */
    poolKey: () => readPoolKey(publicClient, deployment),
    swap: {
      /** Quote + slippage floor + unsigned transactions (exact approve if needed, then the swap). Sends nothing. */
      plan: (from, side, amount, opts2) => planSwap(publicClient, deployment, from, side, parseLeg(deployment, inputLeg(side), amount), opts2)
    },
    lp: {
      /** An address's LP shares and what they redeem for right now. */
      position: (owner2) => readPosition(publicClient, deployment, owner2),
      /** Unsigned deposit at the pool's ratio: give one side (usdc or weth), the other is sized for you. */
      planAdd: (from, amount, opts2) => planAddLiquidity(publicClient, deployment, from, {
        usdc: amount.usdc === void 0 ? void 0 : parseLeg(deployment, "usdc", amount.usdc),
        weth: amount.weth === void 0 ? void 0 : parseLeg(deployment, "weth", amount.weth)
      }, opts2),
      /** Unsigned withdrawal: a percentage (1..100) or an exact share count. */
      planRemove: (from, amount, opts2) => planRemoveLiquidity(publicClient, deployment, from, amount, opts2)
    },
    dca: {
      order: (id) => getOrder(publicClient, deployment, id),
      /** An address's orders, oldest first; `limit` keeps only the newest ones. */
      ordersOf: (address, limit) => getOrdersOf(publicClient, deployment, address, limit),
      orderCountOf: (address) => getOrderIdsOf(publicClient, deployment, address).then((ids) => ids.length),
      openOrderIds: () => getOpenOrderIds(publicClient, deployment),
      preview: (id) => previewSlice(publicClient, deployment, id),
      /** Pure: no auto limit unless `input` carries `referencePrice` (see withReferencePrice). */
      params: orderParams,
      /** Unsigned transactions, for any signer. */
      build: {
        /** With no `limitPrice` (and no `referencePrice`), the limit is set DEFAULT_LIMIT_TOLERANCE_BPS
         *  from the current price; pass `limitPrice: null` for none. */
        create: async (from, input) => planCreateOrder(publicClient, deployment, from, orderParams(await withAutoLimit(input))),
        execute: (id) => buildExecuteSliceTx(deployment, id),
        cancel: (id) => buildCancelTx(deployment, id),
        closeExpired: (id) => buildCloseExpiredTx(deployment, id),
        pause: (id) => buildPauseTx(deployment, id),
        resume: (id) => buildResumeTx(deployment, id),
        /** Reads the order, validates the edit like the contract, builds editOrder. */
        edit: async (id, input) => {
          const o = await getOrder(publicClient, deployment, id);
          if (!o) throw new Error(`no DCA order #${id}`);
          return buildEditTx(deployment, id, editParams(o, input));
        }
      },
      /** Approve (exact amount, if needed) and create; resolves to the new order id. */
      create: async (input) => {
        const params = orderParams(await withAutoLimit(input));
        const txs = await planCreateOrder(publicClient, deployment, owner(), params, { atBlock: lastBlock });
        let receipt;
        for (const tx of txs) receipt = await send(tx);
        return orderIdFromReceipt(deployment, receipt);
      },
      execute: (id) => send(buildExecuteSliceTx(deployment, id)),
      cancel: (id) => send(buildCancelTx(deployment, id)),
      closeExpired: (id) => send(buildCloseExpiredTx(deployment, id)),
      pause: (id) => send(buildPauseTx(deployment, id)),
      resume: (id) => send(buildResumeTx(deployment, id)),
      edit: async (id, input) => {
        const o = await getOrder(publicClient, deployment, id);
        if (!o) throw new Error(`no DCA order #${id}`);
        return send(buildEditTx(deployment, id, editParams(o, input)));
      }
    }
  };
}
export {
  ALERT_EVENTS,
  BASE,
  BPS,
  DCA_FILL_FEE_BPS,
  DCA_GAS,
  DCA_STATUS,
  DCA_STATUS_TEXT,
  DEFAULT_ALERT_EVENTS,
  DEFAULT_LIMIT_TOLERANCE_BPS,
  DEFAULT_MAX_SPREAD_BPS,
  DEFAULT_SWAP_DEADLINE_SEC,
  DEFAULT_SWAP_SLIPPAGE_BPS,
  DcaNotDeployedError,
  DcaParamError,
  FREQUENCIES,
  FREQUENCY_LABEL,
  LEG_SYMBOL,
  LP_GAS,
  LpParamError,
  MAX_MIN_PRICE_WAD,
  MAX_SLICES,
  MAX_SWAP_DEADLINE_SEC,
  MAX_SWAP_SLIPPAGE_BPS,
  MIN_INTERVAL,
  PROTECTIONS,
  PROTECTION_TEXT,
  SHARE_DECIMALS,
  SWAP_GAS,
  SwapParamError,
  TxRevertedError,
  UNICHAIN_SEPOLIA,
  WAD,
  WrongChainError,
  afterFillFee,
  alertPayload,
  alertsBetween,
  allowanceFor,
  assertChain,
  autoLimitPrice,
  baseDeployment,
  buildApproveTx,
  buildCancelTx,
  buildCloseExpiredTx,
  buildCreateOrderTx,
  buildEditParams,
  buildEditTx,
  buildExecuteSliceTx,
  buildOrderParams,
  buildPauseTx,
  buildResumeTx,
  buildSwapApproveTx,
  buildSwapTx,
  chainOf,
  classify,
  createPoincareClient,
  currentAlerts,
  dcaAbi,
  decimalToWad,
  deploymentOf,
  depositTaken,
  describeLeg,
  diffRegime,
  erc20Abi,
  formatAmount,
  formatLeg,
  fromPair,
  fromWad,
  getOpenOrderIds,
  getOrder,
  getOrderIdsOf,
  getOrdersOf,
  hookAbi,
  inputLeg,
  isUnprotectedAcrossBlocks,
  lensAbi,
  limitToMinPriceWad,
  liquidityAbi,
  marketPrice,
  marketTrend,
  minOutFor,
  minPriceWadToLimit,
  orderIdFromReceipt,
  outputLeg,
  parseLeg,
  parseSnapshot,
  planAddLiquidity,
  planCreateOrder,
  planRemoveLiquidity,
  planSlice,
  planSliceQuoted,
  planSwap,
  previewSlice,
  progressOf,
  quoteExactInput,
  readPoolKey,
  readPosition,
  readRegime,
  recurringOrder,
  regimeHistory,
  requireDca,
  routerAbi,
  safeErrorText,
  sendTx,
  serializeSnapshot,
  sideToZeroForOne,
  sliceAmount,
  slotInfo,
  spentOf,
  statusOf,
  swapTokens,
  toAmount,
  toDcaOrder,
  toPair,
  toRegime,
  toSnapshot,
  trendOnsets,
  twapOrder,
  twapSlices,
  unitsOf,
  usdcIsToken0,
  usdcPerWeth,
  validateOrderParams,
  wadToBpsUp,
  wadToDecimal,
  watchRegime,
  wethInUsdc,
  withDca,
  withReferencePrice,
  withTrendSide,
  withdrawalOut,
  zeroForOneToSide
};
