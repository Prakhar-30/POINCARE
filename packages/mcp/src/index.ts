#!/usr/bin/env node
/**
 * poincare-mcp: the Poincaré MCP server over stdio. One process serves one network.
 *
 * Environment (all optional; see README.md):
 *   POINCARE_NETWORK             base or unichain-sepolia (default unichain-sepolia)
 *   POINCARE_RPC_URL             RPC endpoint for that network (default: its public RPC)
 *   POINCARE_DCA_ADDRESS         PoincareDCA address override, testnet only
 *   POINCARE_PRIVATE_KEY         YOUR key, for tools called with send=true. Without it, every write
 *                                tool returns unsigned transactions and nothing is ever sent.
 *   POINCARE_MAX_ORDER_USDC      Largest order the key may open, in USDC value (required on base)
 *   POINCARE_ALLOW_MAINNET_SEND  "1" to let that key send on base
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { assertChain, chainOf, createPoincareClient, safeErrorText, sendTx, WrongChainError } from "@poincaretrade/sdk";
import { createPublicClient, createWalletClient, http, parseGwei, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readConfig } from "./config.js";
import { createServer, type Signer } from "./server.js";

/** Base and Unichain sit well under 0.1 gwei. */
const MAX_FEE_PER_GAS = parseGwei("2");

async function main() {
  if (process.argv.length > 2) throw new Error(`unknown argument ${process.argv[2]}: the network is set with POINCARE_NETWORK, see the README`);
  const { deployment, rpcUrl, privateKey, maxOrderUsdc, maxOrderWeth } = readConfig(process.env);
  const direct = http(rpcUrl);
  // nothing is read, and so nothing is built, until the RPC has shown it serves the right chain
  const transport: typeof direct = (opts) => {
    const t = direct(opts);
    let checked = false;
    const request: typeof t.request = async (args) => {
      if (!checked && args.method !== "eth_chainId") {
        const id = Number(await t.request({ method: "eth_chainId" }));
        if (id !== deployment.chainId) throw new WrongChainError(deployment.chainId, id);
        checked = true;
      }
      return t.request(args as never);
    };
    return { ...t, request };
  };
  const publicClient = createPublicClient({ chain: chainOf(deployment), transport }) as PublicClient;
  await assertChain(publicClient, deployment).catch((e) => {
    if (e instanceof WrongChainError) throw new Error(`the RPC does not serve ${deployment.name}: ${e.message}`);
    console.error(`could not reach the RPC yet (${safeErrorText(e)})`);
  });

  let signer: Signer | undefined;
  if (privateKey) {
    const account = privateKeyToAccount(privateKey as Hex);
    const wallet = createWalletClient({ account, chain: chainOf(deployment), transport });
    signer = {
      address: account.address,
      maxOrderUsdc,
      maxOrderWeth,
      send: async (tx) => {
        await assertChain(publicClient, deployment);
        // the RPC suggests the fee, so it is capped: a false one cannot drain the key into gas
        const est = await publicClient.estimateFeesPerGas();
        const cap = (x: bigint) => (x < MAX_FEE_PER_GAS ? x : MAX_FEE_PER_GAS);
        return sendTx(wallet, publicClient, tx, { fees: { maxFeePerGas: cap(est.maxFeePerGas), maxPriorityFeePerGas: cap(est.maxPriorityFeePerGas) } });
      },
    };
  }
  await createServer({ poincare: createPoincareClient({ deployment, publicClient }), signer }).connect(new StdioServerTransport());
  // stdout carries the protocol; status goes to stderr
  console.error(`poincare-mcp ready on ${deployment.name}${signer ? ` (signing as ${signer.address})` : " (read + unsigned txs only)"}`);
}

main().catch((e) => {
  console.error(`poincare-mcp: ${safeErrorText(e)}`);
  process.exit(1);
});
