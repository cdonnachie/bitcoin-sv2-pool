# Screenshots for the README

| File | Shot |
| --- | --- |
| `dashboard.png` | The main page: sync status, next block reward and odds, per-worker hashrate, and the Connect a Miner panel. |
| `worker.png` | A single worker's page: hashrate history and every share plotted against the share target. |

Both were taken on 2 December 2026 from a real install: umbrelOS 2.0.1 mining **testnet4**
against the Bitcoin Node app, with one Bitaxe connected at about 1.1 TH/s and 700 shares
behind it. 1538px wide.

Capture them with a miner actually connected. Several panels say nothing without one —
the odds line (`1 in 102.87 per day`) needs a hashrate to divide by, the share-difficulty
scatter needs shares, and the history charts are empty. An idle dashboard undersells the
thing it is meant to show.

## Before publishing a new one

- **Use testnet4 or regtest**, or redact. A mainnet screenshot shows real payout
  addresses and pairs them with your hashrate and uptime. The address in the current
  shots is a testnet throwaway whose key was never kept.
- The worker page and the Pool Workers panel both show a payout address in full. Those
  are the two worth looking at twice.
- Check the corners for anything else: hostnames, tailnet names, browser tabs, bookmarks.
- The authority **public** key is safe to show. It is what miners are configured with.
