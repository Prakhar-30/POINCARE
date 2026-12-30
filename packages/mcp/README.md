# @poincaretrade/mcp

An [MCP](https://modelcontextprotocol.io) server that gives Claude, or any MCP client, **Poincaré**'s trend
regime, swaps, liquidity positions and spread-aware DCA orders as 19 tools and 4 strategy prompts. It reads the live pool on Unichain Sepolia and
returns **unsigned** transactions; nothing is ever sent unless you add your own key and the agent calls a
tool with `send: true`.

Full docs: **https://www.poincaretrade.in/docs/mcp**

## Add it

**Claude Code**

```sh
claude mcp add poincare -- npx -y @poincaretrade/mcp@0.2.0
```

**Claude Desktop and other clients** (`mcpServers` in the client's config):

```json
{
  "mcpServers": {
    "poincare": { "command": "npx", "args": ["-y", "@poincaretrade/mcp@0.2.0"] }
  }
}
```

| Variable | Meaning |
|---|---|
| `POINCARE_NETWORK` | `unichain-sepolia` (default) or `base`. Required as soon as a key is set |
| `POINCARE_RPC_URL` | RPC endpoint, https only (default: the network's public RPC). It must answer for the chosen network |
| `POINCARE_DCA_ADDRESS` | Overrides the live PoincareDCA |
| `POINCARE_PRIVATE_KEY` | Optional. With it, tools called with `send: true` broadcast from this key, and owner-only tools refuse orders it does not own. Use a dedicated key holding only what you are happy to delegate |
| `POINCARE_ALLOW_MAINNET_SEND=1` | Needed as well before a key can send on Base |
| `POINCARE_MAX_ORDER_USDC` | Needed as well on Base: the largest order the server may open, in USDC |
| `POINCARE_MAX_ORDER_WETH` | Needed as well on Base: the largest sell in WETH, checked without trusting the RPC's price |

## Tools

`get_regime` · `get_regime_history` · `wait_for_regime_change` · `quote` · `swap_build` ·
`get_position` · `lp_add_build` · `lp_remove_build` · `dca_plan_order` · `dca_create_order` ·
`dca_get_order` · `dca_list_orders` · `dca_preview_slice` · `dca_pause_order` · `dca_resume_order` ·
`dca_edit_order` · `dca_execute_slice` · `dca_cancel_order` · `dca_close_expired`

`swap_build`, `lp_add_build` and `lp_remove_build` only ever return unsigned transactions, with
exact-amount approvals and real minimums. They never send, even with a key configured.

## Sending is two steps

Opening or changing an order with `send: true` first returns a summary and a one-time code; nothing is
sent. A second call with that code, within ten minutes and with the same arguments, sends it. The server
refuses to send to a recipient other than the owner.

## Prompts

`spread_aware_dca` · `lp_guard` · `limit_buy` · `patient_swap`: each sets up one strategy as the
right sequence of tools, with the safety rules built in.

Try: *"Is the Poincaré pool trending right now, and which side pays?"* or *"Plan a DCA that buys 500 USDC
of WETH over a day without ever paying the trend spread."*

MIT licensed (see LICENSE).
