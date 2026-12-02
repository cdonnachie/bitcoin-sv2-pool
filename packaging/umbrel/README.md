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

The app has been run end to end in a local environment built to match umbrelOS: the
same forced container naming (umbreld rewrites every `container_name` to the old
`<app-id>_<service>_1` Compose v1 scheme), the same `APP_DATA_DIR` layout, and the
images this manifest references. The following were confirmed there:

- the compose file resolves after Umbrel's container-name patching;
- `keygen` creates `data/pool/pool.env` as a *file* containing
  `POOL__AUTHORITY_PUBLIC_KEY` and `POOL__AUTHORITY_SECRET_KEY`, and leaves it alone on
  later starts;
- `dashboard` waits for `keygen` to finish, so Docker never turns that bind mount into
  a directory (it would, if the dashboard started first, and the key would silently
  never appear);
- the dashboard answers on the exact `APP_HOST`/`APP_PORT` the manifest declares;
- container DNS resolves both the `sv2-pool_node_1` form and plain service names;
- the dashboard serves the authority **public** key, it matches what `keygen` wrote, and
  the secret key appears nowhere in the API;
- Bitcoin Core 30.2 starts pruned to the configured 20000 MiB and the dashboard reads it
  over RPC at `sv2-pool_node_1`;
- the pool refuses to start while `POOL_PAYOUT_ADDRESS` is the placeholder, and names
  the file to edit;
- with a valid address the pool loads the authority key, reaches Core over the mining
  IPC socket on the shared volume, and receives a block template.

Still **unverified**, because it needs a real umbrelOS install:

- [ ] Umbrel's own `app_proxy` in front of the dashboard (a stub stood in for it);
- [ ] installing from a community store URL, the app tile, and the update flow;
- [ ] a real Bitaxe connecting on port 3333 and its shares appearing;
- [ ] an arm64 host such as Umbrel Home or a Pi — the images are multi-arch, but this
      app has only been exercised on amd64.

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
