import { type PoincareDeployment, deploymentOf, withDca } from "@poincaretrade/sdk";
import { getAddress } from "viem";

export type Config = { deployment: PoincareDeployment; rpcUrl: string; privateKey?: string; maxOrderUsdc?: number };

/** The server's settings from the environment. With a key set, the network must be named, so an
 *  update of this package can never move a testnet key onto mainnet. */
export function readConfig(env: Record<string, string | undefined>): Config {
  const network = env.POINCARE_NETWORK?.trim();
  const pk = env.POINCARE_PRIVATE_KEY?.trim();
  if (pk && !network) throw new Error("POINCARE_PRIVATE_KEY is set: also set POINCARE_NETWORK (base or unichain-sepolia)");
  let deployment = deploymentOf(network || "unichain-sepolia");

  const maxOrderUsdc = env.POINCARE_MAX_ORDER_USDC === undefined ? undefined : Number(env.POINCARE_MAX_ORDER_USDC);
  if (maxOrderUsdc !== undefined && !(maxOrderUsdc > 0)) throw new Error("POINCARE_MAX_ORDER_USDC must be a positive number");
  if (deployment.testnet) {
    if (env.POINCARE_DCA_ADDRESS) deployment = withDca(deployment, getAddress(env.POINCARE_DCA_ADDRESS));
  } else {
    if (env.POINCARE_DCA_ADDRESS) throw new Error("POINCARE_DCA_ADDRESS is only for testnets");
    if (pk && env.POINCARE_ALLOW_MAINNET_SEND !== "1") throw new Error("a key on mainnet also needs POINCARE_ALLOW_MAINNET_SEND=1");
    if (pk && maxOrderUsdc === undefined) throw new Error("a key on mainnet also needs POINCARE_MAX_ORDER_USDC");
  }

  const rpcUrl = env.POINCARE_RPC_URL?.trim() || deployment.rpcUrl;
  const url = new URL(rpcUrl);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) throw new Error("POINCARE_RPC_URL must use https");
  if (pk && !/^(0x)?[0-9a-fA-F]{64}$/.test(pk)) throw new Error("POINCARE_PRIVATE_KEY is not a 32-byte hex key");
  return { deployment, rpcUrl, privateKey: pk && (pk.startsWith("0x") ? pk : `0x${pk}`), maxOrderUsdc };
}
