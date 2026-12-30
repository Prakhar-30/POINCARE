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
import { createPublicClient, createWalletClient, http, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { readConfig } from "./config.js";
import { createServer, type Signer } from "./server.js";

async function main() {
  const { deployment, rpcUrl, privateKey, maxOrderUsdc, maxOrderWeth } = readConfig(process.env);
  const transport = http(rpcUrl);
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
        return sendTx(wallet, publicClient, tx);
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
