# Official Umbrel App Store package

The package to submit to [getumbrel/umbrel-apps](https://github.com/getumbrel/umbrel-apps),
as opposed to [`packaging/umbrel`](../umbrel), which is the community-store copy. Copy
`sv2-pool/` to the root of a fork of that repository and open a pull request.

`docker-compose.yml` and `exports.sh` are byte-identical to the community package, and CI
fails if they drift. Only the manifest differs, and only in metadata.

## What the official manifest changes, and why

| Change | Reason |
| --- | --- |
| no `icon:` | Official icons live in Umbrel's own assets repo, outside the package. No app in the store sets it. |
| no `installSize:` | No app in the store sets it either. |
| `releaseNotes: ""` | Required for a new package. |
| `gallery: []` | The Umbrel team adds screenshots before merge. |
| `submission: ""` | Set to the pull request URL once it exists. |
| field order | Follows the order in `.agents/skills/umbrel-package-app/SKILL.md`. |

`manifestVersion` stays at **1.1**, deliberately. The skill says to raise it when a package
relies on newer app-framework behaviour, which reads as though `storage.dataRoot` and the
`environment:` settings UI (both umbrelOS 2.0) would require `2.0`. The store says
otherwise: of 425 apps, 208 use `storage:` and 18 use `environment:` at plain
`manifestVersion: 1`, while every one of the 21 apps declaring 2.x does so for
`requiresHttps`, which the skill explicitly gates on 2.0. Those two fields degrade rather
than break — an older umbrelOS ignores the settings UI and the compose defaults apply — so
raising the version would only refuse installs that would otherwise work. `sv2-ui`, the
closest app in the store, is also 1.1.

## How we check against the store's gates

| Gate | This package |
| --- | --- |
| Opens to a useful web UI without SSH | the dashboard, with a Connect a Miner panel |
| `linux/amd64` and `linux/arm64` images | both built and published per release |
| Data persists under `${APP_DATA_DIR}` | `data/{pool,pool-logs,dashboard,prometheus}` |
| No host Docker socket, privileged mode, or host networking | none used |
| `port:` unique across the store | `21333`; checked against every app's `port:`, every `APP_*_PORT` in an `exports.sh`, and every literal host publish in a compose file |

## Two things a reviewer will reasonably question

**The Bitcoin Node app's data directory is mounted read-write.** Only the `pool` service
gets it; `preflight` mounts the same path read-only and the dashboard does not mount it at
all. It is required, not convenient: on a found block SRI runs
`create_dir_all("<socket dir>/solutions")` in `handle_submit_solution` *before* submitting
to Bitcoin Core and aborts if it fails, so a read-only mount silently drops the first block
the pool ever finds, and nothing before that moment reveals it. `bitcoin-core-sv2`'s own
README states the requirement: the application "writes a `solutions/` directory next to the
socket, so it needs write access to that directory anyway". A writable directory nested
inside a read-only parent was tested and does not work — Docker cannot create the mountpoint
and the container will not start.

Worth raising in the same breath: `sv2-ui` mounts `APP_BITCOIN_DATA_DIR` read-only and runs
a Job Declarator Client over the same `BitcoinCoreIpc` code path, so it appears to have this
same latent block-loss bug.

**Host port 3333 collides with `bleskomat-server`**, which claims 3333 as its manifest
`port:`, so `app_proxy` binds it on the host. 3333 is the de-facto Stratum port, which is
why it is the default here, and since 2.1.0 it is user-settable through `POOL_STRATUM_PORT`
without touching compose. If the reviewers would rather avoid the clash outright, 3331,
3332, 3337 and 3338 are free.

## Regenerating

The manifest is derived from the community one so the description, settings and widgets
have a single source of truth. After changing anything under
`packaging/umbrel/sv2-pool`, run from the repository root:

```bash
python3 packaging/umbrel-official/build.py
```

CI fails if the compose file or `exports.sh` drift, or if the manifest regains `icon:`,
`installSize:` or non-empty `releaseNotes:`. It does not check the prose. Forgetting to
run it is the expected mistake, which is why the check exists and names the command.
