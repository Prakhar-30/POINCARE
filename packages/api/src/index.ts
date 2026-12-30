import { type PoincareDeployment, assertChain, chainOf, createPoincareClient, deploymentOf, withDca } from "@poincaretrade/sdk";
import { createPublicClient, createWalletClient, getAddress, http, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createApiHandler } from "./handler.js";
import { runKeeper } from "./keeper.js";
import { indexDca } from "./indexer.js";

export { safeErrorText } from "@poincaretrade/sdk";
export { createApiHandler } from "./handler.js";
export { runKeeper, type KeeperRun } from "./keeper.js";
export { indexDca, orderRow, statusOfRow, type DcaFillRow, type DcaOrderRow, type IndexRun } from "./indexer.js";
export { clientIp, createCache, createRateLimit, readJson } from "./limits.js";
export { createDb, dbFromEnv, type Db } from "./db.js";
export { indexPool, poolIdOf } from "./poolIndexer.js";
export { createReport, reportFacts } from "./report.js";
export { dcaKeeper, explain, indexer, poincareApi } from "./functions.js";
export { json, jsonSafe, CORS_HEADERS, HttpError } from "./json.js";

export type Env = {
  /** "base" or "unichain-sepolia": no default, so a project cannot run on the wrong chain by omission. */
  network?: string;
  rpcUrl?: string;
  dcaAddress?: string;
  /** Instead of `network`, for tests and local forks. */
  deployment?: PoincareDeployment;
};

export function connect(env: Env) {
  if (!env.deployment && !env.network) throw new Error("POINCARE_NETWORK is not set: use base or unichain-sepolia");
  const shipped = env.deployment ?? deploymentOf(env.network!);
  // the shipped deployment keeps its DCA deploy block (the indexer's starting point)
  const deployment = !env.dcaAddress || getAddress(env.dcaAddress) === shipped.dca ? shipped : withDca(shipped, getAddress(env.dcaAddress));
  const chain = chainOf(deployment);
  const transport = http(env.rpcUrl || deployment.rpcUrl, { timeout: 8_000 });
  // reads made together travel in one multicall: one request, one block
  const publicClient = createPublicClient({ chain, transport, batch: { multicall: true } }) as PublicClient;
  /** How many blocks this chain makes in `seconds`. */
  const blocks = (seconds: number) => BigInt(Math.ceil((seconds * 1000) / deployment.blockMs));
  return { deployment, chain, transport, publicClient, blocks };
}

/** The API request handler, wired to the live deployment. Used by the `poincare-api` edge function. */
export function makeApi(env: Env & { basePath?: string }) {
  const { deployment, publicClient } = connect(env);
  return createApiHandler({ poincare: createPoincareClient({ deployment, publicClient }), basePath: env.basePath });
}

/** One keeper pass with the keeper's key. Used by the `dca-keeper` edge function. */
export function makeKeeper(env: Env & { privateKey: string; maxTx?: number; maxFeeGwei?: number }) {
  const { deployment, chain, transport, publicClient } = connect(env);
  const pk = env.privateKey.trim();
  const account = privateKeyToAccount((pk.startsWith("0x") ? pk : `0x${pk}`) as Hex);
  const walletClient = createWalletClient({ account, chain, transport });
  return async () => {
    await assertChain(publicClient, deployment);
    return runKeeper({ publicClient, walletClient, deployment, maxTx: env.maxTx, maxFeeGwei: env.maxFeeGwei });
  };
}

/** The DCA indexer for the dca-keeper edge function: events from a cursor, in pages the RPC allows. */
export function makeIndexer(env: Env & { maxChunks?: number; chunk?: number }) {
  const { deployment, publicClient, blocks } = connect(env);
  return {
    deployment,
    /** Where a fresh index starts: the DCA deploy block of the shipped deployment, if it is this one. */
    startBlock: deployment.dcaDeployBlock ?? 0n,
    run: async (fromBlock: bigint) => {
      await assertChain(publicClient, deployment);
      return indexDca({ publicClient, deployment, fromBlock, maxChunks: env.maxChunks, chunk: env.chunk ? BigInt(env.chunk) : undefined, confirmations: blocks(10) });
    },
  };
}
