# Security

## Reporting a vulnerability

Report privately through
[GitHub security advisories](https://github.com/cdonnachie/bitcoin-sv2-pool/security/advisories/new),
not as a public issue. I will acknowledge within a week.

This is a hobby project with no guaranteed response time and no bounty. Please say
whether you intend to disclose publicly, and when.

## What matters most here

In rough order of how much damage a flaw would do:

1. **Anything that redirects a block reward.** The coinbase output is built from the
   miner's username, so a bug in `dashboard/payout.js`, or a mismatch between it and
   `pool_sv2`'s own parsing, could show a miner one address while another is paid.
   A solved block is worth about 3 BTC; nothing else here comes close.
2. **The pool authority key** (`POOL_ENV_FILE`). Miners trust its public key. Anyone
   holding the secret key can impersonate your pool to your miners.
3. **Dashboard authentication** (`dashboard/auth.js`): session handling, passkey
   verification, the setup-code flow, lockouts.
4. **Dashboard data exposure.** The dashboard shows payout addresses and per-worker
   hashrate. Reaching any of it without signing in is a vulnerability.

## What is out of scope

- Running with `DASHBOARD_AUTH=off`. That is documented as "only where nothing untrusted
  can reach the dashboard", and it does what it says.
- Exposing port 8332 or 9090 yourself. Both are bound to `127.0.0.1` by default.
- Vulnerabilities in Bitcoin Core or in `pool_sv2`: report those to
  [bitcoin/bitcoin](https://bitcoincore.org/en/contact/) and
  [stratum-mining/sv2-apps](https://github.com/stratum-mining/sv2-apps) respectively.
  Do tell me if this stack configures either of them unsafely.

## Keeping an install safe

- Back up `POOL_ENV_FILE` and keep it `chmod 600`, outside the repository.
- Put the dashboard behind HTTPS (reverse proxy, Tailscale Serve or a tunnel) and only
  set `DASHBOARD_TRUST_PROXY=1` when port 8080 cannot be reached directly.
- Check the Pool Workers panel after setting up a miner: a mistyped payout address is
  not an error, it just quietly pays the pool's own address instead.
