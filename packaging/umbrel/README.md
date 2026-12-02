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
```

Then in umbrelOS: **Settings → App Store → Add community store**, and paste the
repository URL.

## What has been verified, and what has not

Verified on a real umbrelOS 2.0.1 install, installed from this community store over
the network:

- adding the store by URL, the app listing, and installing from it;
- the dashboard opening through Umbrel's own `app_proxy`, on the `APP_HOST`/`APP_PORT`
  the manifest declares;
- `POOL_PAYOUT_ADDRESS` and `BITCOIN_NETWORK` appearing under App settings, Advanced,
  Environment variables, with their notes;
- the icon resolving — it has to be an absolute URL, see "The icon" below;
- Bitcoin Core starting and beginning to sync, with the dashboard reading it over RPC
  at `sv2-pool_node_1`.

Verified in a local environment built to match umbrelOS: the same forced container
naming (umbreld rewrites every `container_name` to the old `<app-id>_<service>_1`
Compose v1 scheme), the same `APP_DATA_DIR` layout, the same fragments umbreld merges
in, the same `docker-compose.umbrel-user-settings.yml` it writes for saved settings,
and the images this manifest references:

- the compose file resolves after Umbrel's container-name patching;
- `keygen` creates `data/pool/pool.env` as a *file* containing
  `POOL__AUTHORITY_PUBLIC_KEY` and `POOL__AUTHORITY_SECRET_KEY`, leaves it alone on
  later starts, and repairs an install where 1.0.0 left a directory in its place;
- the dashboard serves the authority **public** key, it matches what `keygen` wrote, and
  the secret key appears nowhere in the API;
- container DNS resolves both the `sv2-pool_node_1` form and plain service names;
- the pool refuses to start while `POOL_PAYOUT_ADDRESS` is the placeholder, and says
  exactly where to set it;
- on either chain the pool loads the authority key, reaches Core over the mining IPC
  socket and receives block templates — on testnet4 at minimum difficulty
  (`n_bits 0x1d00ffff`) through `/data/testnet4/node.sock`.

Still **unverified**:

- [ ] a real Bitaxe connecting on port 3333 and its shares appearing;
- [ ] the update flow from one version of this store to the next;
- [ ] an arm64 host such as Umbrel Home or a Pi — the images are multi-arch, but this
      app has only been exercised on amd64;
- [ ] a block found and accepted by the network.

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

Port 8333 is deliberately not published. Umbrel's Bitcoin Node app binds it, and
publishing it here would make this app fail to start on any Umbrel that has that app
installed. Solo mining needs only outbound peers, which work without it.

Port 3333 is published, because miners have to reach it. No official Umbrel app
publishes 3333 on the host; `bleskomat-server` uses it as its own web UI port, so avoid
installing both.

## Why it bundles its own Bitcoin Core

This app runs its own pruned node (allow about 35 GB) rather than using the Bitcoin Node app
an Umbrel user already runs. That is worth revisiting: as of recent versions, the
Bitcoin Node app *can* expose Core's mining IPC socket. Its `exports.sh` documents the
contract:

```sh
export APP_BITCOIN_IPC_ENABLED="false"          # "true" once the user enables it
export APP_BITCOIN_IPC_SOCKET_RELATIVE_PATH="node.sock"
# Consumers should mount APP_BITCOIN_DATA_DIR read-only:
#   ${APP_BITCOIN_DATA_DIR}:/root/.bitcoin:ro
```

So a `dependencies: [bitcoin]` version of this app is now possible, and would save every
user a second copy of the chain. Two things need checking first, and neither has been tested:

1. **Read-only is the documented mount.** This pool is given its data directory
   read-write because it writes a solved block before submitting it. Whether it works
   against a read-only mount, where only the IPC socket is used, is unverified — and
   getting that wrong fails exactly once, on the block you find.
2. **The setting is off by default.** `APP_BITCOIN_IPC_ENABLED` is `"false"` until the
   user turns IPC on in the Bitcoin Node app, so the app would have to detect that and
   say so clearly rather than failing obscurely.

Note also that Umbrel's own `sv2-ui` app depends on `bitcoin` and mounts its data
directory read-only, but it runs client-side roles (Translator Proxy and Job Declarator
Client), not a pool, so it is not evidence either way for this one.

Until that is tested, bundling a node is the honest choice: it works without asking the
user to change another app's settings.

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

## Choosing the chain

`BITCOIN_NETWORK` is declared with `options: [mainnet, testnet4]`, so umbrelOS offers
the chain as a choice rather than free text. One setting is injected into all three
services that have to agree on it, and each derives what it needs:

- **node** assembles its arguments at start — `-testnet4` and `-prune=5000`, against
  `-prune=20000` on mainnet. Core then uses `/data/testnet4`, binds RPC on 48332 and
  puts the IPC socket at `/data/testnet4/node.sock`.
- **pool** exports `POOL__TEMPLATE_PROVIDER_TYPE__BITCOINCOREIPC__NETWORK` from it, and
  SRI derives the same socket path from that.
- **dashboard** maps it onto `DASHBOARD_NETWORK`, from which it already picks the right
  RPC port and cookie path.

Because each chain lives in its own directory under `/data`, switching back and forth
never mixes them and never re-syncs what is already there. The payout address has to
match the chain — `bc1` on mainnet, `tb1` on testnet4 — and testnet4 costs about 6 GB,
which makes it the cheap way to prove the whole path before committing to mainnet.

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

Note that this address is only the **fallback**: each miner sets its own payout address
as its username, and blocks it finds pay that address directly. See "Who gets paid" in
the main README.

## Image versions

The three `ghcr.io/cdonnachie/bitcoin-sv2-*` images are pinned by digest as well as
tagged, the way `pool_sv2` is, so an install gets exactly the images that were tested
rather than whatever the tag points at later.

When publishing a new version, rebuild, then read the new manifest digests and update
both this file and `version:` in `umbrel-app.yml`, which is what umbrelOS shows and
uses to offer updates:

```bash
docker buildx imagetools inspect ghcr.io/cdonnachie/bitcoin-sv2-dashboard:<tag> --format '{{.Manifest.Digest}}'
```

Pin the multi-arch manifest digest, not a per-platform one, or arm64 hosts will fail to
pull.

## Start9

Start9 packaging is not here. It needs an `s9pk` built with Start9's own SDK and a
wrapper service, which is a larger piece of work than an Umbrel manifest and cannot be
usefully stubbed out. It is worth doing after the Umbrel package has been proven on real
hardware.
