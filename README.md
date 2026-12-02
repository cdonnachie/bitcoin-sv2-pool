# Bitcoin V2 Solo Pool

A self-hosted solo mining stack for Stratum V2 miners such as the Bitaxe:

- **Bitcoin Core 30** with its IPC mining interface, supplying block templates;
- **SRI `pool_sv2`**, the Stratum V2 reference pool, paying each block to the miner's
  own address;
- a **dashboard**: sync status, next block reward and odds, per-worker hashrate,
  payouts, individual shares and their difficulty, with lifetime history.

![The dashboard: chain synchronisation at 100%, pool hashrate, the next block's reward
and odds, and the host, port and authority key a miner connects
with.](docs/images/dashboard.png)

Everything runs in Docker Compose. Linux is the intended host; see
[Docker Desktop](#docker-desktop-windows-and-macos) for Windows and macOS.

## What you need

| | |
| --- | --- |
| **Host** | Linux on x86-64 or arm64 — a mini PC, an old laptop, a Raspberry Pi 5. Docker Desktop on Windows and macOS works too ([notes](#docker-desktop-windows-and-macos)). |
| **Disk** | Allow about 35 GB: roughly 21 GB of recent blocks (`BITCOIN_PRUNE_MIB`) plus the chainstate, indexes and the dashboard's history. An SSD; Core's databases are slow on spinning disks and painful on SD cards. |
| **Memory** | 2 GB works. 4 GB is comfortable, and makes the initial sync quicker. |
| **Time** | The initial block download takes hours to a few days depending on the host and connection. Everything else is minutes. |
| **Miners** | Any Stratum V2 miner with extended channels. Tested with Bitaxe running AxeOS. |

Images are published for `linux/amd64` and `linux/arm64`, so a Pi 5 or an Apple Silicon
Mac needs no extra work.

## Quick start

```bash
git clone https://github.com/cdonnachie/bitcoin-sv2-pool && cd bitcoin-v2solo
cp .env.example .env        # then edit it: addresses, payout address, signature
scripts/preflight.sh        # checks .env before anything starts
```

`scripts/preflight.sh` catches the mistakes that nothing else complains about: a payout
address for the wrong network, a placeholder never replaced, a key file left
world-readable, a bind address that is not on this host. Run it again after any change
to `.env`; once the node is up it also has Core check the payout address properly.

### 1. Node

```bash
docker compose up --build -d bitcoin-node
docker compose logs -f bitcoin-node
```

Bitcoin Core keeps its data in the Docker volume `bitcoin-v2solo-data`: blocks,
chainstate, peers and the Unix IPC socket the pool uses. It runs pruned by default
(`BITCOIN_PRUNE_MIB`, about 20 GB of recent blocks), which is fully compatible with the
pool; turning pruning off later means downloading the chain again. The wallet is
disabled: the pool pays a solved block's coinbase straight to the payout address.

Compose gives Core up to 10 minutes to shut down. Stop it with
`docker compose stop bitcoin-node`, never by killing the container, or its databases
can be corrupted.

RPC (`8332`) is bound to `127.0.0.1` on the host and reachable only by the other
containers. Port `8333` takes Bitcoin peers; forwarding it from the internet gets you
inbound peers and new blocks sooner.

#### Using a node you already run

`compose.external-node.yaml` points the pool and dashboard at an existing Bitcoin Core
instead of starting one here:

```bash
docker compose -f compose.yaml -f compose.external-node.yaml   --profile pool --profile dashboard up -d
```

Your node has to be **Bitcoin Core 30 or newer**, started with the mining IPC interface
and an RPC listener the containers can reach:

```
bitcoin -m node -ipcbind=unix -server=1 -rpcbind=0.0.0.0 -rpcallowip=172.16.0.0/12
```

Set `EXTERNAL_NODE_DATADIR` in `.env` to that node's data directory. The pool mounts it
**read-write** — it reads the IPC socket and writes each solved block there before
submitting it — so the containers' user (uid 1000) must be able to write it. Pruning is
fine, and so is `-disablewallet`: the pool never touches the wallet.

If the node's RPC is somewhere other than the Docker host, set `BITCOIN_RPC_HOST` and
`BITCOIN_RPC_PORT`. For a node with no cookie file, set `BITCOIN_RPC_USER` and
`BITCOIN_RPC_PASSWORD` instead.

An older Core, or one started without `-ipcbind`, cannot serve Stratum V2 templates at
all; use the bundled node above.

### 2. Pool keys

The pool proves its identity to miners with an SV2 authority key pair. Create it once,
outside the repository:

```bash
docker compose --profile tools build sv2-keygen
mkdir -p /opt/secrets && chmod 700 /opt/secrets
docker compose --profile tools run --rm -T sv2-keygen > /opt/secrets/pool.env
chmod 600 /opt/secrets/pool.env
grep PUBLIC /opt/secrets/pool.env      # the public key miners are given
```

Back up `pool.env`. Do not generate new keys once miners are configured: a new key
pair changes the public key every miner trusts.

The dashboard also shows the public key under **Settings**, so you do not have to go
looking for it on disk when setting up another miner.

### 3. Pool

Start the pool once the node has finished its initial sync
(`initialblockdownload` is `false`):

```bash
docker exec bitcoin-v2solo-node bitcoin-cli -datadir=/data getblockchaininfo
docker compose --profile pool up -d pool
docker compose logs -f pool
```

In AxeOS, add an SV2 pool: host `POOL_BIND_ADDRESS` (or the public address that reaches
it), port `3333`, the authority public key, and Extended Channels. Use your payout
address as the username, optionally followed by a worker name:
`bc1q….bitaxe-1`.

The dashboard's **Connect a Miner** panel shows the host, the port and the authority
public key together, with a button to copy the key. The key is also on the Security page,
but that is not where you go to wire up a miner.

#### Knowing which chain you are on

The dashboard's accent colour follows the chain, so a testnet console cannot be mistaken
for a mainnet one at a glance — which matters, because a payout address that does not
match the chain is not a recoverable mistake. The hues follow mempool.space's own network
colours, lifted to accent strength since theirs are badge backgrounds:

| Chain | Accent |
| --- | --- |
| mainnet | Bitcoin orange `#f7931a` |
| testnet, testnet4 | blue `#4d9ae8` |
| signet | magenta `#c457ab` |
| regtest | grey `#97a1b2` |

Until the chain is known the accent is a neutral slate, so a dashboard never wears
mainnet's orange before it has confirmed it is on mainnet.

Each worker has its own page, reached from the Pool Workers panel. It plots every share
against the pool's share target and marks the best one, which on a solo pool is the only
real measure of how close you have come.

![A worker's page: hashrate history, and every share plotted by difficulty against the
share target, with the best share marked.](docs/images/worker.png)

#### Who gets paid

Each miner's username decides the payout of the blocks it finds, so other people can
mine here to their own address. `POOL_PAYOUT_ADDRESS` is only the pool's address.
Verified on regtest with real blocks for the first and last rows:

| Username | Block reward |
| --- | --- |
| `<address>` or `<address>.<worker>` | 100% to that address |
| `sri/solo/<address>/<worker>` | 100% to that address |
| `sri/donate/<percent>/<address>/<worker>` | `<percent>` to the pool, the rest to the address |
| `sri/donate/<worker>`, or no valid address (for example a typo) | 100% to `POOL_PAYOUT_ADDRESS` |

A mistyped address silently pays the pool, so check the dashboard's Pool Workers panel:
each worker shows the address its blocks pay, and anything paying the pool is
highlighted.

### 4. Dashboard

```bash
docker compose --profile pool --profile dashboard up -d dashboard
```

Open `http://<DASHBOARD_BIND_ADDRESS>:8080`. It also listens on `127.0.0.1:8080` for a
reverse proxy on the same host, or for `tailscale serve --bg 8080`.

#### Sign-in

The dashboard requires sign-in (it shows payout addresses and worker details):

1. On first start it prints a one-time setup code to its log:
   `docker logs bitcoin-v2solo-dashboard 2>&1 | grep 'setup code'`.
   Enter it with a new password (10+ characters) on the login page. Without the code,
   whoever reaches a fresh install first cannot claim it.
2. Sessions last 30 days and survive restarts. Five failed attempts from one address
   lock it out for 15 minutes.
3. **Passkeys** (Face ID, Windows Hello, phones, security keys) can be added under
   Security once the dashboard is opened over **HTTPS with a domain name**: behind a
   reverse proxy, Tailscale Serve (`https://<host>.ts.net`) or a tunnel. Browsers do not
   allow passkeys on plain HTTP or IP addresses; the password works everywhere.
4. Forgot the password: `docker exec bitcoin-v2solo-dashboard node reset-password.js`
   removes it and signs everyone out (passkeys are kept); the dashboard then prints a
   new setup code.

A ready-made nginx site with Let's Encrypt HTTPS is in
[`deploy/nginx/mining-dashboard.conf`](deploy/nginx/mining-dashboard.conf).

Behind your own reverse proxy, set `DASHBOARD_TRUST_PROXY=1` so the dashboard uses the
proxy's `X-Forwarded-*` headers for rate limiting and secure cookies, but only if
clients cannot reach port 8080 directly. `DASHBOARD_AUTH=off` disables sign-in; use it
only where nothing untrusted can reach the dashboard.

Set `DASHBOARD_BITAXE_HOSTS` to the miners' IP addresses if the dashboard can reach
them, for temperature, error rate and clock settings.

## Network exposure

| Port | Service | Expose? |
| --- | --- | --- |
| 3333 | SV2 pool | To your miners. It can be public: SV2 connections are encrypted and authenticated by the authority key. |
| 8333 | Bitcoin P2P | Public is fine and helps block propagation |
| 8080 | Dashboard | Requires sign-in. Best behind HTTPS (reverse proxy or Tailscale Serve), which also enables passkeys |
| 8332, 9090 | Core RPC, pool monitoring | Never; bound to `127.0.0.1` |

A bind address chooses the interface, not who may connect: use the host or router
firewall to limit access. Docker-published ports bypass the host's `INPUT` chain, so
put such rules in `DOCKER-USER` or in the firewall in front of the host.

## Dashboard data

The dashboard keeps a SQLite database in the `bitcoin-v2solo-dashboard-data` volume
(`/var/lib/dashboard/history.db`), so worker totals survive pool restarts, miner
reconnects and dashboard rebuilds:

- lifetime accepted and rejected shares, total work, all-time best share and blocks
  found for each worker (by username);
- per-minute share work and best share per worker, kept 90 days
  (`/api/history?hours=24`);
- individual shares with their actual difficulty, kept 7 days (`/api/shares`);
- connect events (90 days) and blocks found (kept forever).

Individual shares come from the pool's log: the pool writes it to `/logs/pool.log` in
the `bitcoin-v2solo-pool-logs` volume, and each valid share's hash gives its difficulty
(difficulty-1 target ÷ hash). The dashboard empties the file once it has read past
50 MB. Docker's own container logs are capped at 5 × 20 MB per service.

Back the database up with a consistent copy while the dashboard runs:

```bash
docker run --rm -v bitcoin-v2solo-dashboard-data:/v alpine sh -c \
  "apk add -q sqlite && sqlite3 /v/history.db '.backup /v/history-backup.db'"
```

To value the next block reward, the dashboard fetches the BTC price from
`https://mempool.space/api/v1/prices` once an hour; this is its only request outside
your network. `DASHBOARD_FIAT` chooses the currency.

On any chain but mainnet the price is neither fetched nor shown — test coins have no
market value, so a fiat figure beside a testnet reward would be the one number on the
page that is simply false. A test setup therefore makes **no** outbound request at all.

## Updating

Releases are tagged, and each one publishes images for `linux/amd64` and `linux/arm64`
to `ghcr.io/cdonnachie/bitcoin-sv2-pool-{core,dashboard,keygen}`. Tracking tags rather
than `main` means you choose when anything changes:

```bash
git fetch --tags && git checkout v1.0.0
docker compose --profile pool --profile dashboard up -d
```

To build from source instead, add `--build`. Dashboard-only changes need nothing else
restarted:

```bash
git pull && docker compose --profile pool --profile dashboard up -d --build --no-deps dashboard
```

Use the full `up -d --build` only when a change touches the node or the pool (the
compose files or Dockerfiles); it restarts them.

Back up the key file at `POOL_ENV_FILE` before any upgrade. Nothing here regenerates
it, but losing it means every miner has to be reconfigured.

### Upgrading the pool image

`compose.yaml` pins `stratumv2/pool_sv2` by digest, so nothing changes until you choose
to. Don't follow `:main` (development builds, several a day). Watch
https://github.com/stratum-mining/sv2-apps/releases, then check a candidate first:

```bash
scripts/check-pool-image.sh stratumv2/pool_sv2:v0.9.0
```

It verifies the log lines the dashboard parses and, running the candidate against the
regtest node, every monitoring API field the dashboard reads, using the image's own
OpenAPI spec. `dashboard/pool-api.js` is the only code that reads raw pool responses, so
a renamed field is fixed there. After the check passes, test block submission on regtest
(below), then put the printed digest in the compose files and restart the pool.

## Testing the mining path

### regtest smoke test

`compose.regtest.yaml` runs a private regtest chain with its own pool on port `3335`.
Nearly every share is a block, so within seconds it shows whether the pool, the miner
and the payout work together. It has no peers, so it cannot prove the network would
accept a block; use testnet4 for that.

A fresh regtest node stays in initial block download until it has one block. Create a
wallet, mine that block, then set `REGTEST_PAYOUT_ADDRESS`:

```bash
docker compose -f compose.regtest.yaml up -d bitcoin-node
alias rcli='docker exec bitcoin-v2solo-regtest-node bitcoin-cli -regtest -datadir=/data'
rcli -named createwallet wallet_name=regtest-payout load_on_startup=true
rcli -rpcwallet=regtest-payout getnewaddress
rcli generatetoaddress 1 <bcrt1 address>
docker compose -f compose.regtest.yaml --profile pool up -d pool
```

Point a miner at port `3335` with the same authority public key and a `bcrt1` address
as its username, then check that blocks pay it:

```bash
rcli getblockchaininfo
rcli scantxoutset start '["addr(<bcrt1 address>)"]'
```

### testnet4 trial

`compose.testnet4.yaml` runs a separate testnet4 node, pool (port `3334`) and dashboard
(port `8081`), its own Compose project with its own volumes. testnet4 allows a
minimum-difficulty block after 20 minutes without one, so a single Bitaxe can find real
blocks, though other miners race for the same windows. Set `TESTNET4_PAYOUT_ADDRESS` in
`.env` to a `tb1` address first.

```bash
docker compose -f compose.testnet4.yaml up -d bitcoin-node
docker exec bitcoin-v2solo-testnet4-node bitcoin-cli -testnet4 -datadir=/data getblockchaininfo
docker compose -f compose.testnet4.yaml --profile pool --profile dashboard up -d
```

Once synced, point a miner at port `3334` with a `tb1` address as its username. When the
pool logs `Block Found`, confirm on mempool.space/testnet4 that the block is in the
chain, pays that address and carries your `POOL_SIGNATURE` followed by `testnet4`,
written as `Sv2/<signature> testnet4/` (see "Your name in the coinbase" below).

### Your name in the coinbase

`POOL_SIGNATURE` is written into the coinbase of any block this pool finds. The Stratum V2
library assembles the tag itself, as

```
Sv2/<pool signature>/<miner tag>/
```

so the value is **just the name**: set `CraigD` and the chain shows `Sv2/CraigD/`. Do not
write `Sv2/CraigD`, or it reaches the chain as `Sv2/Sv2/CraigD/`. The Umbrel package strips
a leading `Sv2/` and says so in its log; the standalone stack passes the value through
unchanged, so get it right here.

Keep it to 32 characters or fewer. A coinbase `scriptSig` may hold only 100 bytes, shared
with the block height, this tag and the extranonce, and SRI refuses an over-long one with
`ScriptSigSizeTooLarge` — not at startup, but later, when a miner opens a channel, which
looks like the miner being rejected for no reason. The Umbrel package checks the length
before the pool starts for exactly that reason.

## Docker Desktop (Windows and macOS)

The stack runs under Docker Desktop too, with two differences:

- Keep Bitcoin Core's data in the named volume, as configured. Do not bind-mount a host
  folder instead: Docker Desktop's file sharing is slow for Core's databases and does
  not reliably make their writes durable (a bind-mounted node here once lost its block
  index on restart). To put the data on another drive, move Docker Desktop's disk image
  (Settings → Resources → Advanced → Disk image location).
- On Windows, run the shell commands above from Git Bash or WSL; PowerShell can corrupt
  binary pipes. Limit access to the published ports with a Windows Firewall block rule
  for remote addresses outside your LAN; block rules override Docker Desktop's own
  allow rules.

## Running it somewhere else

[`packaging/umbrel`](packaging/umbrel) is an Umbrel community app store for the stack,
published at [cdonnachie/sv2-app-store](https://github.com/cdonnachie/sv2-app-store).
Add that URL under **App Store → Community App Stores** in umbrelOS to install it. The
payout address is set from the app's own settings, so nothing needs editing over SSH.

Unlike the standalone stack here, that package does not run its own Bitcoin Core: it
mines on Umbrel's Bitcoin Node app over the mining IPC socket, so there is no second copy
of the chain and no sync to wait through. The one thing to turn on there is **Settings →
Interfaces → IPC Mining Interface**, and the app waits and says so until it is. Why it
mounts that node's data directory read-write, and how it reads the Core version rather
than assuming one, are written up in that directory's README.

## Development

```bash
cd dashboard && npm ci && npm test
```

The tests cover the payout mapping, the pool log parsing, the monitoring-API contract
and the history database, and need no node, pool or miner. CI additionally builds every
image for both architectures and re-runs `scripts/check-pool-image.sh` against the
pinned pool image; a weekly job checks the newest SRI release and opens an issue if it
no longer matches what the dashboard reads.

See [CONTRIBUTING.md](CONTRIBUTING.md) before changing anything that touches payouts.

## License

MIT; see [LICENSE](LICENSE).
