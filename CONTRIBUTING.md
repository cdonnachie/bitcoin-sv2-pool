# Contributing

Issues and pull requests are welcome. This is a small project; please open an issue
before a large change so neither of us wastes an afternoon.

## Running the tests

```bash
cd dashboard && npm ci && npm test
```

They cover the payout mapping, the pool log parsing, the monitoring-API contract and the
history database. No node, pool or miner is needed.

## Trying a change for real

`compose.regtest.yaml` runs a private chain where nearly every share is a block, so the
whole path — miner, pool, payout — can be checked in seconds. `compose.testnet4.yaml`
runs against a real network. Both are described in the README.

Point a miner at regtest and confirm a block pays the address you expect before sending
anything that touches payouts or block submission.

## What to keep in mind

- **`dashboard/payout.js` decides where block rewards appear to go.** It mirrors SRI's
  own parsing. If you change it, add cases to `dashboard/test/payout.test.js`, and check
  the result against `pool_sv2` on regtest rather than against the tests alone.
- **`dashboard/pool-api.js` is the only file that reads raw pool responses**, and
  `dashboard/sharelog.js` the only one that reads its log. Upstream renames belong in
  those two files, with the old name kept as a fallback.
- **Don't follow `stratumv2/pool_sv2:main`.** The compose files pin a digest. To move to
  a new release, run `scripts/check-pool-image.sh <image>` first, then test block
  submission on regtest, then update the digest in all three compose files.
- The dashboard has no build step and no framework. `dashboard/public` is served as-is,
  so browser code has to run in a browser as written.
- Comments explain *why*. The code already says what.

## Style

Two-space indent, double quotes, semicolons — match the file you are editing. There is
no linter; `node --check` runs over every browser script in CI.
