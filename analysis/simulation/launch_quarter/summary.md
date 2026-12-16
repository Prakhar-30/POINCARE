# Three-month launch backtest

8 tokens, first 90 days of trading at hourly bars, replayed through the hook. LVR is arbitrage profit taken from LPs, as a share of the starting pool value.

## LVR reduction, Poincaré launch pool against plain pools

| Flow | Baseline | LVR baseline (median) | LVR Poincaré (median) | LVR reduced (median) | Tokens reduced | LP value vs baseline (median bps) | Trader cost vs baseline (median) |
|---:|---|---:|---:|---:|---:|---:|---:|
| 0.25% | plain 1% | 5.6% | 4.7% | 8.5% | 8/8 | +210 | +43.8% |
| 0.25% | plain 0.3% | 7.9% | 4.7% | 40.4% | 8/8 | +550 | +379.3% |
| 1.00% | plain 1% | 15.0% | 14.4% | 3.4% | 8/8 | +122 | +9.1% |
| 1.00% | plain 0.3% | 19.9% | 14.4% | 35.0% | 8/8 | +1296 | +264.3% |
| 4.00% | plain 1% | 160.6% | 154.2% | 3.8% | 8/8 | +243 | +6.3% |
| 4.00% | plain 0.3% | 229.8% | 154.2% | 32.6% | 8/8 | +4653 | +260.1% |

## Per token, 1% flow, against plain 1%

| Token | Chain | Quote | Launched | Price after 90 days | LVR plain 1% | LVR Poincaré | Reduced | LP value vs plain 1% (bps) |
|---|---|---|---|---:|---:|---:|---:|---:|
| DGLD | base | USDC | 2026-06-30 | 1.07x | 7.3% | 7.2% | 0.7% | +48 |
| AXONE | base | USDC | 2026-07-28 | 2.61x | 17.9% | 17.0% | 4.8% | +118 |
| LOAMD | base | USDC | 2026-07-28 | 2.04x | 13.9% | 13.3% | 3.7% | +177 |
| TAO | base | USDC | 2026-08-19 | 1.00x | 11.2% | 11.1% | 1.0% | +80 |
| align | base | USDC | 2026-08-20 | 0.10x | 16.2% | 15.4% | 4.4% | +126 |
| ETD | base | USDC | 2026-08-21 | 0.80x | 9.2% | 9.0% | 2.1% | +88 |
| STONKEX | base | WETH | 2026-08-24 | 1.95x | 523.2% | 506.9% | 3.1% | +1470 |
| MDM | base | USDC | 2026-09-14 | 2.37x | 71.7% | 68.3% | 4.6% | +546 |
