# Screenshots for the README

The dashboard is the main reason someone would pick this over another solo stack, and
right now nobody can see it without installing it. This is the one thing that cannot be
produced from the repository itself.

## What to capture

| File | Shot |
| --- | --- |
| `dashboard.png` | The main page with at least one miner connected: sync status, next block reward and odds, per-worker hashrate. |
| `worker.png` | A single worker's page, showing the share history and best share. |

Full window, light or dark — whichever the dashboard looks better in — and at least
1400px wide so it stays readable on GitHub.

## Before publishing them

- **Use testnet4 or regtest**, or redact. A mainnet screenshot shows real payout
  addresses, and pairs them with your hashrate and your uptime.
- Check the corners for anything else: hostnames, tailnet names, browser tabs,
  bookmarks, a fiat balance you would rather not share.
- The Pool Workers panel shows each worker's payout address. That is the panel worth
  looking at twice.

## Then add them to the README

Put this just under the bullet list at the top of `README.md`:

```markdown
![The dashboard](docs/images/dashboard.png)
```

Keep the alt text descriptive; it is what screen readers and a failed image load show.
