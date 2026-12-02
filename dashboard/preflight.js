// Preflight for running against a Bitcoin Core node this stack does not manage -- on
// Umbrel, the Bitcoin Node app. It runs as a one-shot before the pool and settles the
// things that otherwise fail obscurely much later:
//
//   1. it will not let the pool start while Core's IPC mining interface is switched off,
//      and names where to switch it on rather than leaving a bare "No such file or
//      directory" in the pool's log;
//   2. it derives the IPC schema version from the running node instead of pinning it, so
//      changing Bitcoin Core version in that app cannot silently break template requests;
//   3. it will not let the pool start while the node is in initial block download, since
//      a pool built on a stale tip mines blocks the network has already moved past.
//
// Every one of those is fixed in the Bitcoin Node app rather than in this one, so none of
// them is treated as fatal straight away: the check waits and says what it is waiting for,
// and the pool starts by itself once the node is ready. The wait is bounded, though. The
// pool depends on this one-shot completing, so `docker compose up` blocks until it exits,
// and umbrelOS disables Stop, Restart and Update on an app whose start has not returned.
// An unbounded wait therefore wedges the app rather than merely delaying it.
//
// On success it writes the derived settings to a file the pool sources at start.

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
// The pool waits on this one-shot through `service_completed_successfully`, so
// `docker compose up` does not return until it exits -- and umbrelOS disables every
// control on an app whose start is still in flight. Waiting indefinitely therefore wedges
// the app: no Stop, no Restart, no Update, nothing but a reinstall. Give up after this
// long instead, so a node that is never going to be ready leaves the app merely failed,
// which is a state the user can act on.
const deadlineSeconds = Number(process.env.PREFLIGHT_DEADLINE_SECONDS || 300);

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

  // The chain the node is actually on decides which payout addresses are valid, so a
  // disagreement with what the dependency exported is worth waiting out.
  const coreChain = CORE_CHAIN_NAMES[chainInfo.chain];
  if (coreChain && coreChain !== network) {
    return {
      blocked:
        `The Bitcoin Node app reports the '${network}' chain but Bitcoin Core is running '${coreChain}'.\n` +
        "  Restart the Bitcoin Node app so the two agree.",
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

async function main() {
  let lastBlocked = null;
  let attempts = 0;
  const giveUpAt = Date.now() + deadlineSeconds * 1000;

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
      console.log(
        `Preflight: Bitcoin Core ${result.coreName} on ${network}, IPC schema v${result.major}, ` +
          `socket ${socketPath}, block ${result.blocks}. Starting the pool.`,
      );
      return;
    }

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

    if (Date.now() + retrySeconds * 1000 >= giveUpAt) {
      console.error(
        `Preflight: giving up after ${deadlineSeconds >= 120 ? Math.round(deadlineSeconds / 60) + " minutes" : deadlineSeconds + " seconds"}.\n` +
          "  The app is left stopped rather than stuck starting, because umbrelOS cannot offer Stop,\n" +
          "  Restart or Update while a start is still running. Fix the cause above and start the app again.",
      );
      process.exit(1);
    }

    await sleep(retrySeconds);
  }
}

main().catch((error) => fatal(`unexpected failure -- ${error.message}`));
