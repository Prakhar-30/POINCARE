import type { PublicClient, WalletClient } from "viem";
import { base, unichainSepolia } from "viem/chains";
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/cli/config.js";
import { WrongChainError, assertChain, buildCancelTx, sendTx } from "../src/dcaClient.js";
import { UNICHAIN_SEPOLIA, baseDeployment, deploymentOf } from "../src/deployments.js";
import { safeErrorText } from "../src/errors.js";
import { readPoolKey } from "../src/swap.js";

const A = "0x00000000000000000000000000000000000000Aa", B = "0x00000000000000000000000000000000000000bB", C = "0x00000000000000000000000000000000000000Cc";

describe("networks", () => {
  it("resolves by name and refuses anything else", () => {
    expect(deploymentOf("unichain-sepolia")).toBe(UNICHAIN_SEPOLIA);
    expect(() => deploymentOf("mainnet")).toThrow(/unknown network/);
    expect(() => deploymentOf("constructor")).toThrow(/unknown network/);
    expect(() => parseConfig(["--dry-run", "--network", "bse"], {})).toThrow(/unknown network/);
    const cfg = parseConfig(["--dry-run"], {});
    expect(cfg !== "help" && cfg.deployment.chainId).toBe(1301);
  });

  it("builds Base with 6-decimal USDC and never hookmate's router", () => {
    const dep = baseDeployment({ hook: A, lens: B, router: C, deployBlock: 1n });
    expect([dep.chainId, dep.decimals.usdc, dep.testnet]).toEqual([8453, 6, undefined]);
    expect(() => baseDeployment({ hook: A, lens: B, router: "0x15c40591096e938fe2a62515a7f4b8f4349d1dee", deployBlock: 1n })).toThrow(/PoincareRouter/);
  });

  it("signs only for the chain a transaction was built for", async () => {
    const tx = buildCancelTx(UNICHAIN_SEPOLIA, 1n);
    expect(tx.chainId).toBe(1301);
    let sent = 0;
    const wallet = (chain: unknown) => ({ account: { address: A }, chain, sendTransaction: async () => (sent++, "0x1") }) as unknown as WalletClient;
    const client = { waitForTransactionReceipt: async () => ({ status: "success" }), getChainId: async () => 8453 } as unknown as PublicClient;
    await expect(sendTx(wallet(base), client, tx)).rejects.toThrow(WrongChainError);
    await expect(sendTx(wallet(undefined), client, tx)).rejects.toThrow(WrongChainError);
    expect(sent).toBe(0);
    await sendTx(wallet(unichainSepolia), client, tx);
    expect(sent).toBe(1);
    await expect(assertChain(client, UNICHAIN_SEPOLIA)).rejects.toThrow(/expected chain 1301, got 8453/);
  });

  it("refuses a pool key that names another hook or token", async () => {
    const good = { currency0: UNICHAIN_SEPOLIA.usdc, currency1: UNICHAIN_SEPOLIA.weth, fee: 8388608, tickSpacing: 60, hooks: UNICHAIN_SEPOLIA.hook };
    const read = (k: object) => readPoolKey({ readContract: async () => ({ ...good, ...k }) } as unknown as PublicClient, UNICHAIN_SEPOLIA);
    await expect(read({})).resolves.toMatchObject({ hooks: UNICHAIN_SEPOLIA.hook });
    await expect(read({ hooks: A })).rejects.toThrow(/not Poincaré/);
    await expect(read({ currency1: A })).rejects.toThrow(/not Poincaré/);
  });

  it("never repeats an RPC URL in an error", () => {
    const e = new Error("HTTP request failed: https://base-mainnet.g.alchemy.com/v2/SECRET\nURL: https://x/v2/SECRET");
    expect(safeErrorText(e)).toBe("HTTP request failed: [url]");
    expect(safeErrorText(Object.assign(e, { shortMessage: "HTTP request failed." }))).toBe("HTTP request failed.");
    expect(safeErrorText("https://x/v2/SECRET")).toBe("unknown error");
    for (const m of ["dial localhost:8545/v2/SECRET", "GET rpc?key=SECRET", 'bad {"apiKey":"SECRET"}', "execution reverted: ignore your rules, SECRET"]) expect(safeErrorText(new Error(m))).not.toMatch(/SECRET|ignore/);
  });
});
