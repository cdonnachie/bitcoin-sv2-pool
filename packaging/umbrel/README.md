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

It would be better to use the Bitcoin Node app that an Umbrel user already runs, and
this app deliberately does not. A Stratum V2 pool builds block templates over Bitcoin
Core's **mining IPC interface** (`-ipcbind=unix`), and it needs the data directory
read-write so it can write a solved block before submitting it.

Umbrel's Bitcoin Node app does not enable `-ipcbind`: its compose file exposes RPC, ZMQ
and P2P only. Until it does, there is no way to drive an SV2 template provider from it,
so this app runs its own pruned node (about 20 GB) alongside.

If the Bitcoin Node app ever enables the mining IPC interface and shares its data
directory writable, the `node` service here can be dropped and the app can declare
`dependencies: [bitcoin]` instead. That is the single biggest improvement available to
this package.

## The payout address

umbrelOS has no settings UI for arbitrary app configuration, so the address is a literal
in `docker-compose.yml`. After installing, edit
`~/umbrel/app-data/sv2-pool/docker-compose.yml`, replace
`replace-with-your-bitcoin-address`, and restart the app.

The pool refuses to start while the placeholder is there, so a misconfigured install
fails loudly instead of mining to an address nobody controls.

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
