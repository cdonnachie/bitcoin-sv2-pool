// Preflight for running against a Bitcoin Core node this stack does not manage -- on
// Umbrel, the Bitcoin Node app. It runs as a one-shot before the pool and settles the
// things that otherwise fail obscurely much later:
//
//   1. it will not let the pool start while Core's IPC mining interface is switched off,
//      and names where to switch it on rather than leaving a bare "No such file or
//      directory" in the pool's log;
//   2. it derives the IPC schema version from the running node instead of pinning it, so
//      changing Bitcoin Core version in that app cannot silently break template requests;
//   3. it holds the pool back while the node is in initial block download, since a pool
//      built on a stale tip mines blocks the network has already moved past.
//
// Every one of those is fixed in the Bitcoin Node app rather than in this one, so none of
// them is treated as fatal: the check waits, says what it is waiting for, and the pool
// starts by itself once the node is ready.
//
// The wait is unbounded, and that is safe only because nothing blocks on it. Earlier the
// pool depended on this one-shot through `service_completed_successfully`, so `docker
// compose up` could not return until it exited -- and umbrelOS disables Stop, Restart and
// Update on an app whose start is still in flight. That made a long wait indistinguishable
// from a broken app. Capping the wait was the wrong fix: a node doing a genuine first
// mainnet sync needs hours, and a cap turns that into a failed start. So the dependency is
// gone instead. The pool polls for the file written below, which keeps the gate without
// holding the app's lifecycle open, and every other service starts regardless -- including
// the dashboard, which is where the user finds out what this is waiting for.
//
// On success it writes the derived settings to a file the pool sources at start. On every
// pass it also writes a status file the dashboard reads, so the reason is visible in the
// UI and not only in a log nobody thinks to open.

const fs = require("node:fs/promises");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");

const fatal = (message) => {
  console.error(`Preflight: ${message}`);
  process.exit(1);
};

const required = (name) => {
  const value = process.env[name];
  if (!value) {
    fatal(
      `${name} is not set. This app has to be installed from its app store entry, so that its dependency on the Bitcoin Node app is wired up.`,
    );
  }
  return value;
};

// Set from the Bitcoin Node app's own exports, which derive from its settings.json.
const ipcEnabled = (process.env.BITCOIN_IPC_ENABLED || "false") === "true";
const network = process.env.BITCOIN_NETWORK || "mainnet";
// Where the node's data directory is mounted in this container, and the socket's path
// relative to it, which the dependency's exports already resolved for the chain.
const dataMount = process.env.BITCOIN_DATA_MOUNT || "/bitcoin";
const socketPath = path.join(dataMount, process.env.BITCOIN_IPC_SOCKET_RELATIVE_PATH || "node.sock");
const outputFile = process.env.PREFLIGHT_OUTPUT || "/keys/ipc.env";
const retrySeconds = Number(process.env.PREFLIGHT_RETRY_SECONDS || 15);
// Read by the dashboard, which has no mount of the node's data directory and so cannot
// see the socket for itself. Without this it could report a sync in progress but never
// "the IPC mining interface is off", which is the single most likely reason a new install
// is not mining.
const statusFile = process.env.PREFLIGHT_STATUS || "/keys/preflight.json";

const rpcHost = required("BITCOIN_RPC_HOST");
const rpcPort = Number(process.env.BITCOIN_RPC_PORT || 8332);
const rpcUser = required("BITCOIN_RPC_USER");
const rpcPassword = process.env.BITCOIN_RPC_PASSWORD || "";

// Core's IPC mining interface is served only by these major versions, and the schema the
// pool speaks has to match the node. Below 30 there is no interface to speak to at all.
const SUPPORTED_IPC_MAJORS = [30, 31, 32];

const CORE_CHAIN_NAMES = {
  main: "mainnet",
  test: "testnet",
  testnet4: "testnet4",
  signet: "signet",
  regtest: "regtest",
};

function rpc(method, params = []) {
  const body = JSON.stringify({ jsonrpc: "1.0", id: "preflight", method, params });
  const authorization = Buffer.from(`${rpcUser}:${rpcPassword}`).toString("base64");
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        host: rpcHost,
        port: rpcPort,
        path: "/",
        method: "POST",
        timeout: 10_000,
        headers: {
          Authorization: `Basic ${authorization}`,
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      (response) => {
        let data = "";
        response.setEncoding("utf8");
        response.on("data", (chunk) => (data += chunk));
        response.on("end", () => {
          if (response.statusCode === 401) return reject(new Error("Bitcoin Core rejected the RPC credentials"));
          try {
            const parsed = JSON.parse(data);
            if (parsed.error) return reject(new Error(parsed.error.message));
            resolve(parsed.result);
          } catch {
            reject(new Error(`Bitcoin Core returned a non-JSON reply (HTTP ${response.statusCode})`));
          }
        });
      },
    );
    request.on("timeout", () => request.destroy(new Error("Bitcoin Core did not answer within 10s")));
    request.on("error", reject);
    request.end(body);
  });
}

// Resolves to null when the socket accepts a connection, or to the error explaining why
// it does not. Opening and closing a connection is all that is needed to prove a listener
// is there, which a stat() of the socket file cannot tell you.
function connectError(path) {
  return new Promise((resolve) => {
    const socket = net.connect(path);
    const finish = (error) => {
      socket.destroy();
      resolve(error);
    };
    socket.once("connect", () => finish(null));
    socket.once("error", (error) => finish(error));
    socket.setTimeout(5_000, () => finish(Object.assign(new Error("timed out"), { code: "ETIMEDOUT" })));
  });
}

// Resolves to the settings to hand the pool, or to the reason it cannot yet.
async function check() {
  let info;
  let chainInfo;
  try {
    info = await rpc("getnetworkinfo");
    chainInfo = await rpc("getblockchaininfo");
  } catch (error) {
    // Credentials never reach the log; only the reason the call did not land.
    return {
      blocked:
        `Could not reach Bitcoin Core at ${rpcHost}:${rpcPort} -- ${error.message}.\n` +
        "  If the Bitcoin Node app is starting or restarting, this clears on its own.",
    };
  }

  // Core encodes its version as major * 10000 + minor * 100 + patch, so 30.4.0 is 300400.
  const major = Math.floor(Number(info.version) / 10000);
  const coreName = info.subversion || info.version;
  if (!SUPPORTED_IPC_MAJORS.includes(major)) {
    return {
      blocked:
        `Bitcoin Core ${coreName} does not serve an IPC mining schema this pool understands ` +
        `(it speaks ${SUPPORTED_IPC_MAJORS.join(", ")}).\n` +
        "  Choose a supported version in the Bitcoin Node app: Settings > Bitcoin Core Version.",
    };
  }

  // The chain the node is actually on decides which payout addresses are valid, so this
  // disagreement is never mined through. It is not transient: BITCOIN_NETWORK is fixed
  // when this app's containers are created, from the Bitcoin Node app's network setting,
  // and umbrelOS restarts dependents only for a storage move -- never for a settings
  // change. So switching network there leaves this app on the old chain until it is
  // restarted, and restarting the Bitcoin Node app does nothing for it.
  const coreChain = CORE_CHAIN_NAMES[chainInfo.chain];
  if (coreChain && coreChain !== network) {
    return {
      blocked:
        `This app was started for the '${network}' chain but Bitcoin Core is now running '${coreChain}'.\n` +
        `  Restart THIS app to follow the change, after checking your payout address is valid on '${coreChain}':\n` +
        "  an address for the wrong chain can never be spent, so mining waits rather than pay a block into one.",
    };
  }

  // regtest has no network to fall behind, and Core reports initialblockdownload until the
  // chain has blocks. A fresh regtest has none until something mines them -- which is what
  // this pool is for -- so gating on it there deadlocks: the pool waits for blocks that
  // only the pool can produce. Every other chain is a real one worth waiting for.
  if (chainInfo.initialblockdownload && network !== "regtest") {
    const progress = (Number(chainInfo.verificationprogress || 0) * 100).toFixed(2);
    return {
      blocked:
        `Bitcoin Core is still syncing (${progress}%, block ${chainInfo.blocks} of about ${chainInfo.headers}).\n` +
        "  Mining against a tip the network has moved past would waste every share, so the pool waits.",
    };
  }

  // Actually connecting is the authoritative test, and the only one that notices the IPC
  // setting being switched on while this is running: APP_BITCOIN_IPC_ENABLED is fixed when
  // the compose file is rendered, so it can only explain a missing socket, never stand in
  // for one. The mount is live, so turning the setting on and letting that app restart is
  // seen here without restarting this one.
  //
  // Connecting rather than stat()ing matters: a socket file outlives the process that
  // opened it, so a Bitcoin Core that crashed on start leaves one behind that exists but
  // refuses every connection. stat() passes on that, and the pool was then started only to
  // fail with "Connection refused" and restart forever, with nothing saying why.
  const socketError = await connectError(socketPath);
  if (socketError && socketError.code === "ECONNREFUSED") {
    return {
      blocked:
        `There is an IPC socket at ${socketPath} but nothing is listening on it, so Bitcoin Core is\n` +
        "  not running. A socket file outlives the process that opened it, so this is what a node that\n" +
        "  stopped, or crashed on start, looks like.\n" +
        "  Read the Bitcoin Node app's own log for the reason. If it reports a corrupt index, turning off\n" +
        "  Settings > Peer Settings > Block Filter Index there lets it start again, and mining never uses it.",
    };
  }
  if (socketError && socketError.code !== "ENOENT") {
    return { blocked: `Could not open the IPC socket at ${socketPath} -- ${socketError.message}.` };
  }
  if (socketError) {
    return {
      blocked: ipcEnabled
        ? `Bitcoin Core answers on RPC but there is no IPC socket at ${socketPath}.\n` +
          "  Restart the Bitcoin Node app so it starts with the IPC mining interface open."
        : "Bitcoin Core's IPC mining interface is turned off, so there is no socket to request block templates from.\n" +
          "  Turn it on in the Bitcoin Node app: Settings > Interfaces > IPC Mining Interface. It needs Bitcoin Core\n" +
          "  v30.2 or newer, which the Bitcoin Core Version tab on the same screen selects.",
    };
  }

  return { major, coreName, blocks: chainInfo.blocks };
}

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

// Best-effort: the status file is how the dashboard explains itself, but it is never worth
// failing the gate over. A read-only or full volume should not stop the pool from starting.
async function writeStatus(status) {
  try {
    await fs.mkdir(path.dirname(statusFile), { recursive: true });
    await fs.writeFile(statusFile, JSON.stringify({ ...status, chain: network, updatedAt: new Date().toISOString() }));
  } catch (error) {
    console.error(`Preflight: could not write ${statusFile} -- ${error.message}. Continuing.`);
  }
}

async function main() {
  let lastBlocked = null;
  let attempts = 0;

  // A stale ipc.env from the previous run would let the pool start immediately on whatever
  // chain was current then. The node's chain can change while this app is stopped -- the
  // Bitcoin Node app's network is its own setting, and nothing restarts this app when it
  // changes -- so last boot's answer is not evidence about this boot.
  await fs.rm(outputFile, { force: true }).catch(() => {});

  for (;;) {
    const result = await check();
    attempts += 1;

    if (!result.blocked) {
      await fs.mkdir(path.dirname(outputFile), { recursive: true });
      await fs.writeFile(
        outputFile,
        [
          "# Written by preflight.js from the running node; do not edit.",
          `POOL__TEMPLATE_PROVIDER_TYPE__BITCOINCOREIPC__VERSION='${result.major}'`,
          `POOL__TEMPLATE_PROVIDER_TYPE__BITCOINCOREIPC__NETWORK='${network}'`,
          "",
        ].join("\n"),
      );
      await writeStatus({ state: "ready", core: result.coreName, ipcSchema: result.major });
      console.log(
        `Preflight: Bitcoin Core ${result.coreName} on ${network}, IPC schema v${result.major}, ` +
          `socket ${socketPath}, block ${result.blocks}. Starting the pool.`,
      );
      return;
    }

    await writeStatus({
      state: "waiting",
      // The first line is the headline; the rest is the instruction. The dashboard shows
      // both, so keep them separable here rather than re-splitting the prose there.
      summary: result.blocked.split("\n")[0],
      detail: result.blocked
        .split("\n")
        .slice(1)
        .map((line) => line.trim())
        .filter(Boolean)
        .join(" "),
    });

    // Say it once, then only when the reason changes, so a long sync does not bury the
    // log. The periodic repeat keeps a stalled app from looking silently dead.
    if (result.blocked !== lastBlocked) {
      console.error(`Preflight: ${result.blocked}`);
      console.error(`  Waiting; re-checking every ${retrySeconds}s. The pool starts by itself once this is resolved.`);
      lastBlocked = result.blocked;
      attempts = 0;
    } else if (attempts % Math.max(1, Math.round(240 / retrySeconds)) === 0) {
      console.error(`Preflight: still waiting -- ${result.blocked.split("\n")[0]}`);
    }

    await sleep(retrySeconds);
  }
}

main().catch((error) => fatal(`unexpected failure -- ${error.message}`));
