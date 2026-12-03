# Umbrel community app store

This directory is a ready-made [Umbrel community app
store](https://github.com/getumbrel/umbrel-community-app-store) for the stack. Copy its
contents to the root of a separate public repository — Umbrel installs a store from a
repository URL, and the store files have to be at that repository's root:

```
your-repo/
  umbrel-app-store.yml
  sv2-pool/
    umbrel-app.yml
    docker-compose.yml
    exports.sh
    icon.svg
```

Then in umbrelOS: **Settings → App Store → Add community store**, and paste the
repository URL.

Note this package differs from the standalone `docker-compose.yml` at the repository
root: on Umbrel the pool mines on the **Bitcoin Node app**, while the standalone stack
runs its own Bitcoin Core. See "Why it uses the Bitcoin Node app" below.

## What has been verified, and what has not

Verified on a real umbrelOS 2.0.1 install, installed from this community store over
the network:

- adding the store by URL, the app listing, and installing from it;
- the dashboard opening through Umbrel's own `app_proxy`, on the `APP_HOST`/`APP_PORT`
  the manifest declares;
- `POOL_PAYOUT_ADDRESS` appearing under App settings, Advanced, Environment variables,
  with its note;
- the icon resolving — it has to be an absolute URL, see "The icon" below.

Verified in a local environment built to match umbrelOS: the same forced container
naming (umbreld rewrites every `container_name` to the old `<app-id>_<service>_1`
Compose v1 scheme), the same `APP_DATA_DIR` layout, the same fragments umbreld merges
in, the same `docker-compose.umbrel-user-settings.yml` it writes for saved settings,
and the images this manifest references:

- the compose file resolves after Umbrel's container-name patching, and renders
  correctly against the real values the Bitcoin Node app's `exports.sh` supplies;
- `keygen` creates `data/pool/pool.env` as a *file* containing
  `POOL__AUTHORITY_PUBLIC_KEY` and `POOL__AUTHORITY_SECRET_KEY`, leaves it alone on
  later starts, and repairs an install where 1.0.0 left a directory in its place;
- the dashboard serves the authority **public** key, it matches what `keygen` wrote, and
  the secret key appears nowhere in the API;
- container DNS resolves both the `sv2-pool_node_1` form and plain service names;
- the pool refuses to start while `POOL_PAYOUT_ADDRESS` is the placeholder, and says
  exactly where to set it;
- `preflight` reports each condition it can be blocked by, waits rather than failing, and
  proceeds without a restart when the IPC socket appears while it is waiting;
- every container in this app runs as root, so umbreld's root-owned bind sources (see
  "The bundled node could never write its own data directory") are not a problem here;
- against a node reached over IPC the pool loads the authority key and receives block
  templates — on testnet4 at minimum difficulty (`n_bits 0x1d00ffff`);
- `exports.sh` resolves `POOL_STRATUM_PORT` against the real `yq`, and falls back to 3333
  for a missing file, an empty file, no `environment` key, a non-numeric value and an
  out-of-range value; the compose file then publishes that port while the container side
  stays 3333.

Verified on real hardware, mining testnet4 against the Bitcoin Node app, with a Bitaxe
connected:

- the whole path end to end — `preflight` reading Bitcoin Core 30.4.0 over IPC, the pool
  receiving templates, and a Bitaxe submitting shares that the pool accepts;
- per-miner payout routing: the worker's username is its own `tb1` address and the
  dashboard reports `mode: miner, 100%` for it;
- `POOL_STRATUM_PORT`, end to end — a value saved in App settings reached `exports.sh`,
  the published host port and the dashboard's Connect a Miner panel;
- the chain-coloured theme (blue on testnet4) and the suppressed fiat value
  ("Test coins · no market value") in place of a price;
- Prometheus starting, loading its generated scrape config and running alongside the pool;
- the update flow across several store versions, 1.0.0 through 2.2.0.

Still **unverified**:

- [ ] the home-screen widgets rendering on a real home screen — they are verified against
      umbreld's fetch contract and the endpoints answer correctly, but have not been added
      to a home screen;
- [ ] the Grafana dashboard against real metrics — every query was run against a live
      Prometheus, but with stub data;
- [ ] an arm64 host such as Umbrel Home or a Pi — the images are multi-arch, but this
      app has only been exercised on amd64;
- [ ] a block found and accepted by the network.

### Rejected shares

A small number of `invalid-job-id` rejections is normal and not a fault. On testnet4 the
pool hands out a new job every few seconds, and a miner that submits against the job it
was working on just as the pool rotates away from it gets that error. The first real run
here saw 1 rejection in 697 lifetime shares, about 0.14%. A steady few percent would
instead suggest the miner is lagging behind the job stream.

### The bundled node could never write its own data directory

Up to 1.0.1 this app ran its own Bitcoin Core, and on umbrelOS it never started on either
chain:

```
sv2-pool_node_1 | Error: filesystem error: cannot create directories: Permission denied [/data/testnet4/wallets]
```

umbreld pre-creates every bind-mount source under an app's data root itself
(`#ensureAppDataRootBindSources`, which calls `fse.ensureDir`), and umbreld runs as
**root**, so `app-data/sv2-pool/data/bitcoin` is created root-owned. `bitcoin.Dockerfile`
sets `USER bitcoin` (uid 1000), which then cannot create anything inside it. Umbrel's own
Bitcoin Node app does not hit this because it mounts the data *root*, not a subdirectory
of it.

Every container in this app now runs as root, so the mismatch is gone. The standalone
stack at the repository root is unaffected either way: it uses named volumes, which Docker
creates with the image's own ownership.

### Why a file bind mount is not safe here

Up to 1.0.0 the dashboard bind-mounted `pool.env` as a *file*, and relied on
`depends_on: keygen: condition: service_completed_successfully` to guarantee it existed
first. **That does not work.** Compose *creates* every container before it *starts* any
of them, so the dashboard's container was created first whatever `depends_on` said, and
Docker created the missing bind source as a directory. `keygen`'s `[ -s ... ]` test then
passed — a directory has a non-zero size — so the key pair was never generated at all.
The dashboard logged `EISDIR` and the pool could not source the file.

The dashboard now mounts the *directory* read-only, which is what Docker creates
correctly by itself, and `keygen` clears a leftover empty directory with `rmdir`, which
cannot touch a real key file, before writing. `depends_on` is kept, but only to order
the read after the write, which is all it can actually do.

### Host ports

Port 3333 is published by default, because miners have to reach it, and since 2.1.0 the
host side is settable — see "Making the miner port settable" below. `bleskomat-server`
uses 3333 as its own web UI port, which is the case the setting exists for.

Umbrel's **Stratum V2 UI** app does *not* clash with it, despite also being an SV2 app:
its README and `server/src/docker.ts` put SV1 miners on **34255**, the JDC on 34265 and
monitoring on 9091/9092. Its only 3333s are the addresses of remote pools in its bundled
pool list.

Nothing else is published. Since 2.0.0 this app runs no Bitcoin Core of its own, so the
old conflict with the Bitcoin Node app over port 8333 cannot arise.

The manifest's `port:` is the other host binding, and it is not published by the compose
file: umbreld binds it for the app proxy, from `port:` alone. It was 8080 until 2.2.6,
which could not coexist with Umbrel's **Lightning** app -- lnd's REST interface is
`APP_LIGHTNING_NODE_REST_PORT="8080"` in that app's `exports.sh`, published straight to
the host. Whichever app started second failed to bind.

The original check for a free port only compared against other apps' `port:` fields,
where 8080 genuinely is unused by all 430 of them. That is the wrong set: an app can take
a host port from its `exports.sh` or from a literal in its compose file without ever
declaring it as `port:`. All three are now checked in CI, against a shallow clone of
`umbrel-apps`, and 553 ports turn out to be claimed rather than 430. The app proxy moved
to **21333**, free in all three sets. A network failure skips that check rather than
failing it -- it guards our own choice, and an unrelated change should not go red because
GitHub was briefly unreachable.

### Making the miner port settable

umbrelOS has no native way to let a user set a published port. A declared `environment`
variable is injected into a service's **environment**
(`regenerateUserSettingsCompose()` only ever writes `environment:` and `volumes:`), while
a published port lives in `ports:`, which Docker Compose fills by interpolating the
**shell** environment. The two never meet.

`exports.sh` bridges them. umbreld's app script sources every app's `exports.sh` — the
app's own included — before it runs `docker compose`, and runs compose in that same shell
with no `--env-file`, so anything exported there is what `ports:` interpolates. The
`POOL_STRATUM_PORT` the user saves lands in `app-data/sv2-pool/settings.yml` as

```yaml
environment:
  - name: POOL_STRATUM_PORT
    value: "3334"
```

which `exports.sh` reads with `yq` (a dependency the app script already requires) and
re-exports as `APP_SV2_POOL_STRATUM_PORT`.

Two deliberate choices make that safe. The layout of `settings.yml` is umbreld's own and
undocumented, so every step is guarded and **any** surprise falls back to 3333 rather than
failing the app — verified against the real `yq` for a missing file, an empty file, no
`environment` key, a non-numeric value and an out-of-range value. And the *container* side
of the mapping stays 3333 unconditionally, so a fallback cannot leave the published port
and the listening port disagreeing. Only the host side varies:

```yaml
ports:
  - "${APP_SV2_POOL_STRATUM_PORT:-3333}:3333"
```

The same variable is also injected into the `pool` container's environment, because
umbrelOS always does that for a declared variable. Nothing reads it there.

Changing it needs a restart of the app, since `exports.sh` is sourced at start.

The dashboard is told the resulting host and port through `DASHBOARD_STRATUM_HOST`
(`${DEVICE_DOMAIN_NAME}`, so `umbrel.local` rather than the container name) and
`DASHBOARD_STRATUM_PORT`, and shows them on its "Connect a Miner" panel beside the
authority public key. The port passed there is the **published** one, which is the one a
miner dials and may differ from the 3333 the container listens on.

## Why it uses the Bitcoin Node app

The Bitcoin Node app can expose Bitcoin Core's mining IPC socket, and since umbrelOS
2.0.1 it is a plain switch in that app: **Settings → Interfaces → IPC Mining Interface**.
Its `exports.sh` supplies everything this app needs, all of it derived from that app's own
`settings.json`, so none of it can drift from what the node is actually running:

```sh
export APP_BITCOIN_IPC_ENABLED="false"                 # "true" once the user enables it
export APP_BITCOIN_IPC_SOCKET_RELATIVE_PATH="node.sock" # testnet4/node.sock on testnet4, etc.
export APP_BITCOIN_NETWORK="mainnet"                   # from settings.json .chain
export APP_BITCOIN_NODE_IP="10.21.21.8"
export APP_BITCOIN_RPC_PORT="8332"                     # every chain, not Core's per-chain default
export APP_BITCOIN_RPC_USER / APP_BITCOIN_RPC_PASS
```

Depending on it rather than bundling a node saves every user a second copy of the chain
(about 33 GB here), starts in minutes instead of after a full sync, and removes this app's
own chain setting entirely — the chain follows the node, so the two cannot disagree.

Two consequences are worth being explicit about.

### The node's data directory is mounted read-write

`exports.sh` suggests consumers mount `APP_BITCOIN_DATA_DIR` read-only. **For a pool that
is unsafe.** On a found block SRI runs

```rust
let solutions_dir = solution_block_dir.join("solutions");
if !solutions_dir.exists() {
    std::fs::create_dir_all(&solutions_dir).map_err(...)?;   // aborts the submission
}
```

in `handle_submit_solution`, *before* submitting to Bitcoin Core, and that `?` returns
early. `handle_submit_solution` only ever runs when a block is found, so a read-only mount
drops the first block you ever find and nothing before that moment reveals it. The
archival write *after* a successful submit is not propagated and is harmless by
comparison.

Pre-creating `solutions/` would make a read-only mount safe, since `create_dir_all` is
then skipped — but there is no way to arrange it. Mounting a writable directory nested
inside the read-only parent was tested and does not work: Docker cannot create the
mountpoint inside a read-only bind and the container fails to start at all. It only works
where the directory already exists on the host, which needs the write access we were
trying to avoid.

`bitcoin-core-sv2`'s own README documents the same requirement — the application "writes a
`solutions/` directory next to the socket, so it needs write access to that directory
anyway" — so read-write is upstream's expectation, not a shortcut taken here. Only the
`pool` service gets it; `preflight` mounts the same directory read-only, and the dashboard
does not mount it at all.

Note that Umbrel's own `sv2-ui` app mounts `APP_BITCOIN_DATA_DIR` read-only and runs a Job
Declarator Client over the same `BitcoinCoreIpc` code path, so it appears to have this
same latent block-loss bug. That is not this app's to fix, but it is worth knowing.

### The Bitcoin Core version is read, not assumed

The mining IPC schema has to match the node: `stratum-apps` accepts `30`, `31` or `32` and
rejects anything else at startup, and below v30.2 there is no interface at all. The
Bitcoin Node app lets the user choose any version from v29.5 to v32.1 and change it later,
so pinning a version here would break the day they switch.

`preflight` therefore reads it from the running node — `getnetworkinfo.version`, which Core
encodes as `major * 10000 + minor * 100 + patch`, so 30.4.0 is `300400` — and writes the
major to `data/pool/ipc.env`, which the pool sources at start.

## What preflight checks

`dashboard/preflight.js` runs as a one-shot before the pool, as a `preflight` service using
the dashboard image, and gates it through `service_completed_successfully`. It refuses to
let the pool start when:

- Bitcoin Core's IPC socket does not accept a connection. It **connects** rather than
  calling `stat()`, which matters: a unix socket file outlives the process that opened it,
  so a Bitcoin Core that crashed on start leaves a socket behind that exists but refuses
  every connection. A `stat()` passes on that, and the pool was then started only to fail
  with `CannotConnectToUnixSocket(..., "Connection refused")` and restart forever with
  nothing saying why. The three cases are told apart: `ECONNREFUSED` means the node is not
  running and points at its own log; `ENOENT` names the IPC Mining Interface setting when
  `APP_BITCOIN_IPC_ENABLED` is false, or asks for a restart of the Bitcoin Node app when it
  is true;
- its RPC cannot be reached, or rejects the credentials;
- its Bitcoin Core serves no IPC schema the pool understands;
- the chain Core reports disagrees with the chain this app was started for;
- it is still in initial block download, since mining on a tip the network has moved past
  wastes every share — **except on regtest**, see below.

Every one of those is fixed in the Bitcoin Node app rather than this one, so none of them is
treated as fatal: the check logs what it is waiting for, repeats every 15 seconds, and the
pool starts by itself once the node is ready. A broken install — a missing
`BITCOIN_RPC_HOST` or `BITCOIN_RPC_USER`, meaning the dependency was never wired up —
exits immediately, because nothing about it will change by waiting.

### The app starts; mining is what waits

**Nothing blocks on preflight, and that is the whole point.** The pool used to depend on it
through `service_completed_successfully`. That holds `docker compose up` open until
preflight exits, and umbrelOS disables Stop, Restart *and Update* on an app whose start has
not returned — so a node that was merely syncing was indistinguishable from a broken app,
with no control left but uninstall. 2.2.1 did exactly that on regtest: an app that could
not be stopped or updated, and the fix was inside the update it could not install.

Capping the wait (2.2.3, `PREFLIGHT_DEADLINE_SECONDS`) was the wrong fix, and it traded one
failure for another: a genuine first mainnet sync takes hours, so a five-minute cap turns
an ordinary first run into a failed start. The dependency is gone instead:

- `preflight` still gates mining, and now waits indefinitely, because nothing is waiting
  on it;
- the pool polls for the `ipc.env` preflight writes, so the gate is the same but it is the
  pool's own container that waits, not the app's lifecycle;
- every other service starts regardless — above all the dashboard, which is where the
  user finds out what is being waited for;
- preflight also writes `preflight.json`, which the dashboard reads to explain itself. It
  has no mount of the node's data directory and so cannot test the IPC socket for itself,
  which is the single most likely reason a new install is not mining.

So the app is always startable, always reachable, and says on its front page why it is not
mining. The general lesson is worth keeping: anything a compose dependency waits on holds
the app's whole lifecycle open, not just its own container — and on umbrelOS an app whose
start never returns cannot be stopped, restarted or updated.

### A chain switched under a running app

`APP_BITCOIN_NETWORK` is read from the Bitcoin Node app's own `data/app/settings.json` when
*this* app's compose file is rendered, and umbreld restarts dependent apps only for a
storage move — `getDependentAppsInStopOrder()` has no other caller. Nothing restarts this
app when that setting changes, so switching network in the Bitcoin Node app leaves this one
configured for the old chain until it is restarted by hand.

That is **not** fixed by following the node automatically, and deliberately so: the payout
address is chain-specific, so an app that quietly followed the node onto mainnet would mine
to a `tb1` address and the reward could never be spent. Both preflight and the dashboard
therefore refuse to mine, name both chains, and say to restart this app after checking the
payout address is valid on the new one. Restarting the *Bitcoin Node* app does nothing for
it, which is what the message used to advise.

Initial block download is not waited for on **regtest**. Core reports
`initialblockdownload` until the chain has blocks, and a fresh regtest has none until
something mines them — which is the pool's job. Gating on it there deadlocks: the pool
waits for blocks only the pool can produce. 2.2.1 did exactly that, reporting
`still syncing (0.00%, block 0 of about 0)` forever. Every other chain is a real one whose
tip is worth waiting for, so the check still applies there. Verified both ways against a
node reporting a fresh chain with `initialblockdownload: true`: regtest starts the pool,
testnet4 waits.

A real connection to the socket is the authoritative test, deliberately. `APP_BITCOIN_IPC_ENABLED`
is fixed when umbreld renders the compose file, so it can only ever *explain* a missing
socket; it cannot notice the setting being switched on. The mount is live, so switching it
on and letting the Bitcoin Node app restart is picked up without restarting this app. That
is verified, as are the stale-socket and missing-socket cases, against real unix sockets on
Linux.

Note what this cannot cover: `preflight` is a one-shot, so if the node dies *after* it has
passed, nothing re-runs it and the pool simply restarts in a loop. The pool's log says
`CannotConnectToUnixSocket(..., "Connection refused")` in that case, which means the same
thing — look at the Bitcoin Node app, not at this one. Restarting this app re-runs the
check and gives the longer explanation.

## Where the settings actually appear

umbrelOS reads `manifest.environment` **only in the app settings path**. There is no
prompt during install, so an app that needs a value before it will start has to say so:
the description, and the pool's own error message, both name the path, which is

> App settings → *the app* → Advanced → Environment variables

and the declared variables show there under "Suggested by this app".

## The icon

A community-store app must set `icon:` to an absolute URL. umbreld's only fallback is

```ts
icon: app.icon ?? `https://getumbrel.github.io/umbrel-apps-gallery/${app.id}/icon.svg`
```

(`app-repository.ts`, next to a `TODO: make this work for custom repos`), and that
gallery only holds official apps, so everyone else gets a 404 and a blank tile.

It cannot be served from `raw.githubusercontent.com`, which returns every file as
`text/plain` with `X-Content-Type-Options: nosniff` whatever the extension, so no
browser will render it as an image. This store publishes the icon with GitHub Pages,
which serves `image/svg+xml` — the same mechanism Umbrel's own gallery uses.

The same applies to `gallery:` entries: umbreld only rewrites bare filenames into
gallery URLs when the store id is `umbrel-app-store`, so a community store has to give
full URLs there too.

### Copying the authority key over plain HTTP

Umbrel serves this dashboard on a LAN address over plain HTTP, which is **not** a secure
context, so `navigator.clipboard` is not merely blocked there — it does not exist, and
every call throws. The Copy button's first version caught that and told people to select
the text by hand, which is not copying.

`public/clipboard.js` falls back to `document.execCommand("copy")`, which is deprecated
but works in every browser and needs no secure context. Two things it depends on: the
off-screen textarea must stay rendered (`display: none` or `visibility: hidden` cannot
hold a selection, and the copy silently does nothing), and the call must happen inside a
real user gesture, which a button's own click handler satisfies.

Verified by hiding `navigator.clipboard` to reproduce the plain-HTTP case, clicking the
button for real, and pasting back with Ctrl+V: the key arrived on the system clipboard
intact. If copying is refused outright the value is left selected and the button says
"Press Ctrl+C" rather than claiming success.

The dashboard serves the same icon as its own favicon. That needed the same content-type
care: the dashboard sends `nosniff` too, so `contentType()` in `dashboard/server.js` has to
return `image/svg+xml` for it rather than falling through to `text/html`.

## Home-screen widgets

Two are declared, `mining` (`four-stats`) and `reward` (`text-with-progress`). umbrelOS
lets three widgets be enabled at once **across all apps**
(`MAX_ALLOWED_WIDGETS` in umbreld's `widgets/routes.ts`), so two is deliberate: it leaves
room for one from the Bitcoin Node app.

How umbreld fetches them decides the design. From `App.getWidgetData`:

```ts
const url = new URL(`http://${widgetMetadata.endpoint}`)
const service = url.hostname
url.hostname = await this.getContainerIp(service)
const response = await fetch(url)
```

So the `endpoint` hostname is a **compose service name** (`dashboard`), which umbreld
resolves to that container's IP, and the request is a plain server-side `GET` carrying no
session. Two consequences:

- The widget routes sit **before** the dashboard's sign-in gate, so they keep working when
  `DASHBOARD_AUTH` is on. Verified: with auth enabled, both widget endpoints answer 200
  while `/api/status` still returns 401.
- They must therefore be safe to serve unauthenticated. They carry aggregate numbers only
  — hashrate, channel count, share counts, best share difficulty, the next block's reward
  and height — and never the payout address, the authority key, or anything a worker's
  username contains.

The response shape is fixed by umbrelOS, not by us: `four-stats` takes exactly four items
of `{title, text, subtext}`, and `text-with-progress` takes
`{title, text, subtext, progressLabel, progress}` with `progress` from 0 to 1. The other
types available are `text-with-buttons`, `two-stats-with-guage` (sic), `three-stats`,
`list` and `list-emoji`. `refresh` is parsed by `ms`, so `"30s"` is valid.

The response must carry its own `refresh`, as a string like `"30s"`. umbreld runs it
through `ms()` on the way back out:

```ts
widgetData = await ctx.apps.getApp(appId).getWidgetData(widgetName)
widgetData.refresh = ms(widgetData.refresh)
```

It reads that field from the **response**, not from the manifest's copy of it, so omitting
it makes every fetch throw `ms(undefined)`. The widget then renders as empty dashes on the
home screen with nothing to explain it but an `INTERNAL_SERVER_ERROR` for `widget.data` in
umbrelOS's own log. 2.2.0 shipped with exactly that bug; CI now boots the image and checks
both responses, since it is only visible end to end.

Both endpoints degrade rather than fail: with no pool and no node reachable they still
return a valid widget showing `0 H/s` and `--`, because a widget that errors just shows
umbrelOS's own failure state and says nothing useful.

## Grafana

`pool_sv2` serves Prometheus metrics on port 9090, but Grafana cannot use them directly:
its Prometheus data source queries a Prometheus server's API, not a `/metrics` page, and
umbrelOS has no Prometheus app. So this app runs its own, scraping `pool:9090` every 15
seconds.

Nothing is published to the host. Every Umbrel app's default network is
`umbrel_main_network`, declared `external: true` in the fragment umbreld merges into every
app, so the Grafana app reaches it by container name. In Grafana, add a Prometheus data
source with the URL

```
http://sv2-pool_prometheus_1:9090
```

then import the dashboard and pick that data source when prompted.

Nobody needs this repository to get it. The dashboard's own page carries a **Charts in
Grafana** panel showing that URL with a copy button and a link that downloads the
dashboard JSON, which is built into the image from `packaging/grafana/sv2-pool.json` so
there is only ever one copy of it. The panel appears only when `DASHBOARD_PROMETHEUS_URL`
is set, which the Umbrel package does and the standalone stack does not.

Grafana cannot be declared an optional dependency: umbrelOS has only `dependencies:`, a
flat list of app IDs that must *all* be installed first, so listing `grafana` would stop
this app installing for everyone who does not want charts. The packaging skill says the
same -- do not list optional integrations there. The dashboard charts pool hashrate, hashrate per worker, shares per
minute split by accepted and rejected, the reject ratio, blocks found and uptime.

### Every sample says which chain it came from

`pool_sv2`'s metrics carry no chain. Change the Bitcoin Node app's network and the series
run straight through the switch, so a year of mainnet hashrate and an afternoon of regtest
read as one history -- and "blocks found" stops meaning anything at all.

The scrape job therefore stamps `chain: ${APP_BITCOIN_NETWORK}` onto every target, so a
switch ends the old series and starts new ones. The shipped dashboard has a **Chain**
variable over `label_values(sv2_uptime_seconds, chain)` and every panel is scoped to it,
aggregating `by (chain)` so no stat can silently blend two networks. Its `All` value is
the regex `.*`, which matches a series whose `chain` label is absent as well as one that
has it -- that is what keeps history recorded before this label existed visible.

The dashboard's own SQLite history does the same thing by file: `history-<chain>.db`, one
per network. Switch to testnet4 and the totals start clean; switch back and the mainnet
history is exactly where it was left. A database written before the split is adopted by
whichever chain is running at the first start after the upgrade, together with its `-wal`
and `-shm` -- renaming the database alone would strand transactions committed before an
unclean stop.

Two details that matter in the compose file:

- **It runs as root.** `prom/prometheus` runs as `nobody` (65534), and umbreld pre-creates
  every bind source under the app's data root as root, so `nobody` cannot write its own
  database — the same failure that stopped the bundled Bitcoin Core from ever starting.
- **The scrape config is written at start, not shipped as a file.** A file bind mount would
  be created as a *directory* by Docker if it were ever missing, which is how 1.0.0 lost
  its authority key pair.

Retention is 90 days or 512 MB, whichever comes first. The metrics are few and cheap:
roughly 5 MB a month.

The pool exports the **`sv2_client_*`** family, not `sv2_server_*`. Both are defined in
`stratum-apps/src/monitoring/prometheus_metrics.rs`, but a pool only ever emits the client
one, counting the miners connected to it:

```
sv2_client_hashrate_total          sv2_client_channel_hashrate
sv2_client_channels                sv2_clients_total
sv2_client_shares_accepted_total   sv2_client_shares_rejected_total
sv2_client_blocks_found_total      sv2_uptime_seconds
```

Labels matter as much as the names. `sv2_client_channel_hashrate` and both share counters
carry `channel_id`, `client_id` and `user_identity`, and the rejected counter also carries
`error_code`, so anything combining them has to `sum()` first or the division happens
per-series. `user_identity` is the miner's payout address, which makes a better legend
than a channel number.

The dashboard shipped in 2.2.0 queried the `sv2_server_*` names, and every panel but
uptime read "No data" on a real install. The names had been read from the source, where
both families exist, and the stub used to test it was written from the same assumption, so
it confirmed the assumption rather than the system. Every query is now checked against a
real pool with a miner on it, through Grafana's own data source proxy.

## The coinbase tag

`POOL_SIGNATURE` is settable from the app's settings like the payout address, and needs no
`exports.sh` trick, because it is an ordinary environment variable on the `pool` service
rather than a published port.

Two things the entrypoint does with it before the pool starts, both because the cost of
getting it wrong is a permanent record in a block:

- **It strips a leading `Sv2/`.** The library writes the tag as `Sv2/<pool>/<miner>/`
  itself, so a value of `Sv2/CraigD` would reach the chain as `Sv2/Sv2/CraigD/`. That is
  the obvious thing to type when someone is told the tag "looks like `Sv2/CraigD`", so the
  prefix is removed and the substitution is logged rather than silently written twice.
- **It refuses a tag over 32 characters.** `MAX_SCRIPT_SIG_SIZE` is 100 bytes, shared with
  the template's coinbase prefix, the `OP_PUSHBYTES` opcodes, the `Sv2///` wrapper, the
  miner's own tag and the extranonce. SRI does not reject an over-long tag at startup: it
  fails in `fits_script_sig_budget` when a miner opens a channel, returning
  `ScriptSigSizeTooLarge`, so the pool looks healthy while every miner is turned away. 32
  leaves room for a full extranonce and a miner tag.

Both were verified against `dash`, the shell in the pool image, with the guard extracted
verbatim from the compose file: the default, a plain name, the three spellings of a
`Sv2/` prefix, exactly 32 characters, 33, and a prefixed value that is still too long
after stripping.

## The payout address

The manifest declares `POOL_PAYOUT_ADDRESS` as a user-editable environment variable, so
it is set from the app's own settings in umbrelOS:

```yaml
environment:
  - name: POOL_PAYOUT_ADDRESS
    services: [pool, dashboard]
    note: ...
```

umbreld applies the saved value onto each listed service
(`service.environment[name] = value`), overriding the placeholder in
`docker-compose.yml`. Nothing has to be edited over SSH, which also keeps the app within
the official App Store standard that setup be possible from the browser alone.

This was verified by injecting the value the way umbreld does: the pool then starts and
both the pool and the dashboard receive the address. The compose file defines
`environment` as a **map**, not a list, which matters — umbreld assigns by key.

On an umbrelOS without this feature the field is ignored and the placeholder in
`~/umbrel/app-data/sv2-pool/docker-compose.yml` applies, so the old path still works.
Either way the pool refuses to start while the placeholder is there, so a misconfigured
install fails loudly instead of mining to an address nobody controls.

The address has to match the chain the Bitcoin Node app is running — `bc1` on mainnet,
`tb1` on testnet4. There is no chain setting in this app to get wrong, but there is still
an address.

Note that this address is only the **fallback**: each miner sets its own payout address
as its username, and blocks it finds pay that address directly. See "Who gets paid" in
the main README.

## Image versions

The `ghcr.io/cdonnachie/bitcoin-sv2-*` images are pinned by digest as well as tagged, the
way `pool_sv2` is, so an install gets exactly the images that were tested rather than
whatever the tag points at later.

When publishing a new version, rebuild, then read the new manifest digests and update
both this file and `version:` in `umbrel-app.yml`, which is what umbrelOS shows and
uses to offer updates:

```bash
docker buildx imagetools inspect ghcr.io/cdonnachie/bitcoin-sv2-dashboard:<tag> --format '{{.Manifest.Digest}}'
```

Pin the multi-arch manifest digest, not a per-platform one, or arm64 hosts will fail to
pull.

`bitcoin-sv2-core` is still built and published for the standalone stack, but this app no
longer references it.

## Submitting to the official App Store

[`packaging/umbrel-official`](../umbrel-official) holds the package for
[getumbrel/umbrel-apps](https://github.com/getumbrel/umbrel-apps). It shares this
package's `docker-compose.yml` and `exports.sh` byte for byte, enforced by CI, and
differs only in manifest metadata: no `icon:` or `installSize:` (no app in the official
store sets either), empty `releaseNotes:`, and the field order the official packaging
skill prescribes. That directory's README covers the store's gates and the two points a
reviewer is likely to raise.

## Start9

Start9 packaging is not here. It needs an `s9pk` built with Start9's own SDK and a
wrapper service, which is a larger piece of work than an Umbrel manifest and cannot be
usefully stubbed out. It is worth doing after the Umbrel package has been proven on real
hardware.
