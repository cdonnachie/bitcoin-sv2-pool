const fs = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");
const { openHistory, chainHistoryFile } = require("./history");
const { followShareLog } = require("./sharelog");
const { poolApi } = require("./pool-api");
const { openAuth } = require("./auth");
const { createPayout } = require("./payout");

// Sign-in is on unless DASHBOARD_AUTH=off. If the login database cannot be opened the
// dashboard exits rather than serve pool data without protection.
const authEnabled = (process.env.DASHBOARD_AUTH || "on").toLowerCase() !== "off";
const auth = authEnabled
  ? openAuth(process.env.DASHBOARD_AUTH_DB || "/var/lib/dashboard/auth.db", { trustProxy: process.env.DASHBOARD_TRUST_PROXY === "1" })
  : null;
if (!auth) console.warn("DASHBOARD_AUTH=off: the dashboard is open to anyone who can reach it");

const PROTECTED_PAGES = new Set(["/", "/index.html", "/worker.html", "/settings.html"]);
// Same-origin scripts and styles only, no framing by other sites, no MIME sniffing.
const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "X-Frame-Options": "DENY",
};

const port = Number(process.env.PORT || 8080);
const publicDirectory = path.join(__dirname, "public");
const bitaxeHosts = (process.env.DASHBOARD_BITAXE_HOSTS || "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);
// Bitcoin Core's default RPC port and cookie location for each supported chain. These are
// the defaults for a node this stack runs itself; a node reached over an explicit host,
// port and rpcuser (Umbrel's Bitcoin Node app, which serves every chain on one port)
// overrides both, and then only the chain's name is read from this map.
const chains = {
  mainnet: { rpcPort: 8332, cookieFile: "/data/.cookie" },
  testnet: { rpcPort: 18332, cookieFile: "/data/testnet3/.cookie" },
  testnet4: { rpcPort: 48332, cookieFile: "/data/testnet4/.cookie" },
  signet: { rpcPort: 38332, cookieFile: "/data/signet/.cookie" },
  regtest: { rpcPort: 18443, cookieFile: "/data/regtest/.cookie" },
};
const networkName = process.env.DASHBOARD_NETWORK || "mainnet";
const chain = chains[networkName];
if (!chain) throw new Error(`Unsupported DASHBOARD_NETWORK: ${networkName}`);
// Where to reach Core. The defaults are the bundled node in its own container; pointing
// the stack at a node you already run overrides them (README "Using a node you already
// run"). An explicit rpcuser/rpcpassword is for nodes that do not expose a cookie file.
const rpc = {
  host: process.env.BITCOIN_RPC_HOST || "bitcoin-node",
  port: Number(process.env.BITCOIN_RPC_PORT || chain.rpcPort),
  cookieFile: process.env.BITCOIN_RPC_COOKIE || chain.cookieFile,
  user: process.env.BITCOIN_RPC_USER || "",
  password: process.env.BITCOIN_RPC_PASSWORD || "",
};
// Lifetime history; the dashboard keeps working without it if the database cannot be opened.
let historyDb = null;
try {
  historyDb = openHistory(chainHistoryFile(process.env.DASHBOARD_DB || "/var/lib/dashboard/history.db", networkName));
  historyDb.purge(Date.now());
  setInterval(() => historyDb.purge(Date.now()), 3600_000);
} catch (error) {
  console.error(`History database unavailable: ${error.message}`);
}

// Individual shares from the pool's log file. Log lines name the pool client (connection) and
// channel; the latest pool sample maps those to worker identities. Shares from a connection not
// sampled yet wait up to 5 minutes for it.
const channelIdentity = new Map();
let pendingShares = [];

function flushShares() {
  if (!historyDb || !pendingShares.length) return;
  const now = Date.now();
  const ready = [];
  const waiting = [];
  for (const share of pendingShares) {
    const identity = channelIdentity.get(`${share.client}:${share.channel}`);
    if (identity) ready.push({ ...share, identity });
    else if (now - share.ts < 5 * 60_000) waiting.push(share);
  }
  pendingShares = waiting;
  if (!ready.length) return;
  try {
    historyDb.recordShares(ready);
  } catch (error) {
    console.error(`Share log update failed: ${error.message}`);
  }
}

if (historyDb && process.env.DASHBOARD_POOL_LOG) {
  followShareLog(process.env.DASHBOARD_POOL_LOG, historyDb.logPosition, (shares) => {
    pendingShares.push(...shares);
    flushShares();
  });
}

const shareSnapshots = new Map();
const shareEvents = [];

function requestJson(options, body) {
  return new Promise((resolve, reject) => {
    const request = http.request(options, (response) => {
      let data = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => {
        data += chunk;
      });
      response.on("end", () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          reject(new Error(`HTTP ${response.statusCode}`));
          return;
        }

        try {
          resolve(JSON.parse(data));
        } catch {
          reject(new Error("Response was not valid JSON"));
        }
      });
    });

    request.setTimeout(5_000, () => request.destroy(new Error("Request timed out")));
    request.on("error", reject);
    if (body) request.write(JSON.stringify(body));
    request.end();
  });
}

// Core rewrites its cookie file on every restart, so it is read for each call rather
// than cached; an explicit user and password is used instead when one is configured.
async function rpcAuthorization() {
  if (rpc.user) return Buffer.from(`${rpc.user}:${rpc.password}`).toString("base64");
  const cookie = (await fs.readFile(rpc.cookieFile, "utf8")).trim();
  return Buffer.from(cookie).toString("base64");
}

async function bitcoinRpc(method, params = []) {
  const authorization = await rpcAuthorization();
  const response = await requestJson(
    {
      host: rpc.host,
      port: rpc.port,
      path: "/",
      method: "POST",
      headers: {
        Authorization: `Basic ${authorization}`,
        "Content-Type": "application/json",
      },
    },
    { jsonrpc: "1.0", id: "dashboard", method, params },
  );

  if (response.error) throw new Error(response.error.message);
  return response.result;
}

function bitaxeStatus(host) {
  return requestJson({ host, port: 80, path: "/api/system/info", method: "GET" })
    .then((info) => ({
      host,
      online: true,
      info: {
        model: `Bitaxe ${info.boardVersion || ""}`.trim(),
        asicModel: info.ASICModel,
        hashRate: info.hashRate,
        temp: info.temp,
        sharesAccepted: info.sharesAccepted,
        sharesRejected: info.sharesRejected,
        sharesPending: info.sharesPending,
        bestDiff: info.bestDiff,
        bestSessionDiff: info.bestSessionDiff,
        errorPercentage: info.errorPercentage,
        frequency: info.frequency,
        coreVoltage: info.coreVoltage,
      },
    }))
    .catch((error) => ({ host, online: false, error: error.message }));
}

function recordShareEvent(channel, type, count) {
  shareEvents.unshift({
    channelId: channel.channel_id,
    user: channel.user_identity || "unknown worker",
    type,
    count,
    timestamp: new Date().toISOString(),
  });
  shareEvents.length = Math.min(shareEvents.length, 30);
}

// Where each channel's block reward goes; see dashboard/payout.js. Core's validateaddress
// settles whether an address is valid on the chain this node follows, and each answer is
// cached because a username is re-checked on every pool sample.
// POOL_PAYOUT_ADDRESS is the fallback so a packaged install (see packaging/umbrel)
// can set the operator's address once for every service.
const poolAddress = process.env.DASHBOARD_POOL_ADDRESS || process.env.POOL_PAYOUT_ADDRESS || "";
const addressChecks = new Map();

async function isValidAddress(address) {
  if (!address) return false;
  if (!addressChecks.has(address)) {
    const result = await bitcoinRpc("validateaddress", [address]);
    addressChecks.set(address, Boolean(result.isvalid));
  }
  return addressChecks.get(address);
}

const payoutFor = createPayout({ poolAddress, isValidAddress });

// The SV2 authority public key, which every miner has to be configured with. When the
// dashboard is given the pool's key file it reads the public line once at startup and
// shows it, so the operator does not have to go looking on disk for it. The secret key
// on the next line is never read.
const authorityKeyFile = process.env.DASHBOARD_POOL_KEY_FILE || "";
let authorityPublicKey = null;
if (authorityKeyFile) {
  fs.readFile(authorityKeyFile, "utf8")
    .then((text) => {
      const match = /^POOL__AUTHORITY_PUBLIC_KEY=(.+)$/m.exec(text);
      authorityPublicKey = match ? match[1].trim() : null;
      if (!authorityPublicKey) console.warn(`No POOL__AUTHORITY_PUBLIC_KEY in ${authorityKeyFile}`);
    })
    .catch((error) => console.warn(`Pool key file ${authorityKeyFile}: ${error.message}`));
}

// Per-channel history of submitted work over the last 10 minutes. The pool only reports a
// coarse vardiff-based hashrate, so measure the real one from accepted share work.
const workHistory = new Map();
const HASHRATE_WINDOW_MS = 10 * 60_000;

function trackWork(key, channel, now) {
  const work = Number(channel.share_work_sum) || 0;
  const shares = Number(channel.shares_accepted || 0) + Number(channel.shares_rejected || 0);
  let entry = workHistory.get(key);
  // A drop in the counters means the channel was reopened, so start a fresh history.
  if (!entry || work < entry.samples.at(-1).work) entry = { firstSeen: now, lastShareAt: null, samples: [] };
  const last = entry.samples.at(-1);
  if (last && (work > last.work || shares > last.shares)) entry.lastShareAt = now;
  entry.samples.push({ t: now, work, shares });
  while (entry.samples.length > 2 && now - entry.samples[1].t >= HASHRATE_WINDOW_MS) entry.samples.shift();
  workHistory.set(key, entry);

  // Each unit of share difficulty represents 2^32 hashes on average.
  const oldest = entry.samples[0];
  const seconds = (now - oldest.t) / 1000;
  channel.measured_hashrate = seconds >= 60 ? ((work - oldest.work) * 2 ** 32) / seconds : null;
  channel.measured_window_secs = Math.round(seconds);
  channel.last_share_at = entry.lastShareAt ? new Date(entry.lastShareAt).toISOString() : null;
  channel.first_seen_at = new Date(entry.firstSeen).toISOString();
}

// All pool data goes through pool-api.js, which maps the raw monitoring API to stable fields.
const poolMonitor = poolApi((path) => requestJson({ host: "pool", port: 9090, path, method: "GET" }));

async function shareActivity() {
  const [channels, global] = await Promise.all([poolMonitor.channels(), poolMonitor.global()]);
  await Promise.all(channels.map(async (channel) => {
    channel.payout = await payoutFor(String(channel.user_identity || ""));
  }));
  const activeKeys = new Set();
  const activeWork = new Set();
  const now = Date.now();
  let accepted = 0;
  let rejected = 0;

  for (const channel of channels) {
    const key = `${channel.channel_id}:${channel.user_identity}`;
    const previous = shareSnapshots.get(key);
    const acceptedNow = Number(channel.shares_accepted || 0);
    const rejectedNow = Number(channel.shares_rejected || 0);
    accepted += acceptedNow;
    rejected += rejectedNow;
    activeKeys.add(key);
    const workKey = `${channel.client_id}:${channel.channel_id}`;
    activeWork.add(workKey);
    trackWork(workKey, channel, now);

    if (previous) {
      if (acceptedNow > previous.accepted) recordShareEvent(channel, "accepted", acceptedNow - previous.accepted);
      if (rejectedNow > previous.rejected) recordShareEvent(channel, "rejected", rejectedNow - previous.rejected);
    }
    shareSnapshots.set(key, { accepted: acceptedNow, rejected: rejectedNow });
  }

  for (const key of shareSnapshots.keys()) {
    if (!activeKeys.has(key)) shareSnapshots.delete(key);
  }
  for (const key of workHistory.keys()) {
    if (!activeWork.has(key)) workHistory.delete(key);
  }

  for (const channel of channels) channelIdentity.set(`${channel.client_id}:${channel.channel_id}`, String(channel.user_identity || ""));
  flushShares();

  let totals = null;
  let recent = null;
  if (historyDb) {
    try {
      historyDb.record(channels, global.uptime_secs, now);
      for (const channel of channels) channel.lifetime = historyDb.worker(String(channel.user_identity || ""), now);
      totals = historyDb.summary();
      recent = historyDb.recentShares(null, 30);
    } catch (error) {
      console.error(`History update failed: ${error.message}`);
    }
  }

  return { accepted, rejected, channels, events: shareEvents, totals, recent };
}

// Building a block template is real work for Core, so reuse the summary for 30 seconds,
// unless a new block has arrived since it was built.
let rewardCache = { at: 0, tip: null, value: null };

async function blockReward() {
  const tip = await bitcoinRpc("getbestblockhash");
  if (rewardCache.value && rewardCache.tip === tip && Date.now() - rewardCache.at < 30_000) return rewardCache.value;
  const template = await bitcoinRpc("getblocktemplate", [{ rules: ["segwit"] }]);
  const fees = template.transactions.reduce((sum, transaction) => sum + transaction.fee, 0);
  const value = {
    height: template.height,
    coinbaseValue: template.coinbasevalue,
    fees,
    subsidy: template.coinbasevalue - fees,
    transactions: template.transactions.length,
  };
  rewardCache = { at: Date.now(), tip: template.previousblockhash, value };
  return value;
}

// BTC price for valuing the block reward. Fetched hourly from mempool.space (no API key);
// on failure the last price is kept and the fetch is retried after 10 minutes.
//
// Only mainnet coins have a market value, so on a test chain the price is neither fetched
// nor reported: pricing a testnet reward in dollars is actively misleading, and it would
// be the one number on the page that is simply false. Skipping the fetch also means a
// test setup makes no outbound request to mempool.space at all.
const priceEnabled = networkName === "mainnet";
const fiat = (process.env.DASHBOARD_FIAT || "USD").toUpperCase();
let price = null;
let priceNextFetch = 0;

async function refreshPrice() {
  if (!priceEnabled) return;
  if (Date.now() < priceNextFetch) return;
  priceNextFetch = Date.now() + 10 * 60_000;
  try {
    const response = await fetch("https://mempool.space/api/v1/prices", { signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const prices = await response.json();
    if (!Number.isFinite(prices[fiat])) throw new Error(`no ${fiat} price in response`);
    price = { currency: fiat, value: prices[fiat], time: prices.time * 1000, source: "mempool.space" };
    priceNextFetch = Date.now() + 60 * 60_000;
  } catch (error) {
    console.warn(`BTC price fetch failed: ${error.message}`);
  }
}

if (priceEnabled) {
  refreshPrice();
  setInterval(refreshPrice, 60_000);
}

// Sample share counters on a fixed timer, so each interval yields one event per
// channel no matter how many browsers are polling the dashboard.
let latestShares = { error: "Local SV2 share activity: waiting for first sample" };

async function sampleShares() {
  try {
    latestShares = { value: await shareActivity() };
  } catch (error) {
    latestShares = { error: `Local SV2 share activity: ${error.message}` };
  }
}

sampleShares();
setInterval(sampleShares, 10_000);

async function capture(name, operation) {
  try {
    return { value: await operation() };
  } catch (error) {
    return { error: `${name}: ${error.message}` };
  }
}

// Core's own name for a chain is not the name the Bitcoin Node app exports for it.
const CORE_CHAIN_NAMES = {
  main: "mainnet",
  test: "testnet",
  testnet4: "testnet4",
  signet: "signet",
  regtest: "regtest",
};

const preflightStatusFile = process.env.DASHBOARD_PREFLIGHT_STATUS || null;

async function preflightStatus() {
  if (!preflightStatusFile) return null;
  try {
    return JSON.parse(await fs.readFile(preflightStatusFile, "utf8"));
  } catch {
    // Missing before preflight's first pass, and on a stack that runs no preflight at all.
    // Neither is an error worth surfacing.
    return null;
  }
}

// Why the pool is not mining, in the order that matters. The dashboard stays up whatever
// the answer: an app that will not start is an app whose status page you cannot read, and
// every reason here is fixed somewhere else -- in the Bitcoin Node app, or in this app's
// settings -- so the one thing this page must do is say which.
async function miningGate(blockchain) {
  if (!blockchain) {
    return {
      available: false,
      severity: "wait",
      short: "Node unreachable",
      summary: "Cannot reach Bitcoin Core",
      detail: "The Bitcoin Node app may be starting, restarting or stopped. This clears on its own once it answers.",
    };
  }

  // Checked before sync, because it is the one case where mining would be actively harmful
  // rather than merely futile. The chain is fixed when this app's containers are created,
  // from the Bitcoin Node app's own network setting, and umbrelOS restarts dependents only
  // for a storage move -- never for a settings change. So the two really can diverge.
  const coreChain = CORE_CHAIN_NAMES[blockchain.chain] || blockchain.chain;
  if (coreChain !== networkName) {
    return {
      available: false,
      severity: "action",
      short: `Restart for ${coreChain}`,
      summary: `Your Bitcoin Node app is on ${coreChain}, but this app started on ${networkName}`,
      detail:
        `Restart this app to follow the change. Check your payout address first: it has to be valid on ${coreChain}, ` +
        "and an address for the wrong chain can never be spent. Mining waits rather than pay a block to an unusable address.",
    };
  }

  // regtest reports initialblockdownload until something mines the first block, which is
  // this pool's job, so waiting there would deadlock on work only the pool can do.
  if (blockchain.initialblockdownload && networkName !== "regtest") {
    const progress = (Number(blockchain.verificationprogress || 0) * 100).toFixed(2);
    return {
      available: false,
      severity: "wait",
      short: "Syncing",
      summary: `Bitcoin Core is still syncing -- ${progress}%`,
      detail:
        `Block ${blockchain.blocks} of about ${blockchain.headers}. Mining on a tip the network has moved past would ` +
        "waste every share, so the pool waits. It starts by itself when the sync finishes; there is nothing to do here.",
    };
  }

  // Anything left is something only preflight can see: the dashboard has no mount of the
  // node's data directory, so it cannot test the IPC socket itself.
  const preflight = await preflightStatus();
  if (!preflight) {
    return {
      available: false,
      severity: "wait",
      short: "Checking your node",
      summary: "Checking your Bitcoin Node app",
      detail: "The first check has not reported yet. This is normal for a few seconds after a start.",
    };
  }
  if (preflight.state !== "ready") {
    return {
      available: false,
      // Preflight reports what only it can see: the IPC mining interface switched off,
      // an unsupported Core version, a socket nothing listens on. All need a change in
      // the Bitcoin Node app, so none of them clear on their own.
      severity: "action",
      short: "Mining unavailable",
      summary: preflight.summary || "Waiting for your Bitcoin Node app",
      detail: preflight.detail || "",
    };
  }

  return { available: true, severity: "ok", short: "Ready to mine", summary: "Mining", detail: "" };
}

async function status() {
  const [blockchain, mining, reward, network, pool, health, bitaxes, shares] = await Promise.all([
    capture("Bitcoin Core blockchain", () => bitcoinRpc("getblockchaininfo")),
    capture("Bitcoin Core mining", () => bitcoinRpc("getmininginfo")),
    capture("Bitcoin Core block template", blockReward),
    capture("Bitcoin Core network", () => bitcoinRpc("getnetworkinfo")),
    capture("Pool statistics", poolMonitor.global),
    capture("Pool health", poolMonitor.health),
    capture("Bitaxe fleet", () => Promise.all(bitaxeHosts.map(bitaxeStatus))),
    latestShares,
  ]);

  const results = [blockchain, mining, reward, network, pool, health, bitaxes, shares];
  return {
    chain: networkName,
    // Whether the pool can mine at all, and if not, why. Everything below describes the
    // pool; this describes whether any of it is running.
    miningGate: await miningGate(blockchain.value || null),
    authorityPublicKey,
    // What a miner has to be pointed at. The host is only known when something tells the
    // dashboard (on Umbrel, the device's own domain name); otherwise the page falls back
    // to the address the browser already reached it on, which is right far more often
    // than not. The port is the published one, which may differ from the container's.
    stratum: {
      host: process.env.DASHBOARD_STRATUM_HOST || null,
      port: Number(process.env.DASHBOARD_STRATUM_PORT) || 3333,
    },
    // Where a Grafana on the same machine reaches the Prometheus that scrapes this pool.
    // Only set where something actually runs one, so the panel stays hidden otherwise.
    prometheusUrl: process.env.DASHBOARD_PROMETHEUS_URL || null,
    blockchain: blockchain.value || null,
    network: network.value || null,
    mining: mining.value || null,
    reward: reward.value || null,
    price,
    pool: pool.value || null,
    health: health.value || null,
    bitaxes: bitaxes.value || [],
    shares: shares.value || { accepted: 0, rejected: 0, channels: [], events: [] },
    errors: results.flatMap((result) => result.error ? [result.error] : []),
    updatedAt: new Date().toISOString(),
  };
}

// Umbrel home-screen widgets. umbreld fetches these itself, server side, from the
// container IP behind the compose service name in the manifest's `endpoint`, and sends no
// cookies with the request -- so they are deliberately outside the sign-in gate below.
// Nothing here is private: aggregate hashrate and share counts only, never the payout
// address, the authority key, or anything a worker's username carries.
//
// The shapes are fixed by umbrelOS: `four-stats` takes exactly four items of
// {title, text, subtext}, and `text-with-progress` takes {title, text, subtext,
// progressLabel, progress} with progress from 0 to 1.
async function widgetMining() {
  const [pool, shares] = await Promise.all([
    poolMonitor.global().catch(() => null),
    shareActivity().catch(() => null),
  ]);
  const workers = Number(pool?.total_channels) || 0;
  const best = Math.max(0, ...(shares?.channels || []).map((channel) => Number(channel.best_diff) || 0));
  return {
    type: "four-stats",
    // umbreld runs ms() over this field of the *response*, not the manifest's copy of it
    // (widgets/routes.ts: `widgetData.refresh = ms(widgetData.refresh)`), so leaving it out
    // makes every fetch throw ms(undefined) and the widget renders as empty dashes.
    refresh: "30s",
    link: "",
    items: [
      { title: "Hashrate", text: hashrateText(Number(pool?.total_hashrate) || 0), subtext: "pool total" },
      { title: "Workers", text: String(workers), subtext: workers === 1 ? "channel" : "channels" },
      { title: "Shares", text: compactNumber(Number(shares?.accepted) || 0), subtext: `${Number(shares?.rejected) || 0} rejected` },
      { title: "Best share", text: best ? compactNumber(best) : "--", subtext: "difficulty" },
    ],
  };
}

async function widgetReward() {
  const [reward, chain] = await Promise.all([
    blockReward().catch(() => null),
    bitcoinRpc("getblockchaininfo").catch(() => null),
  ]);
  const gate = await miningGate(chain);
  // The reward and height below come from the node's own block template, so the chain
  // named here has to be the node's too, not the one this app was started for. They are
  // the same except when the Bitcoin Node app's network changed under a running pool --
  // which is exactly when a card reading "signet" over testnet4's numbers misleads.
  const coreChain = chain ? CORE_CHAIN_NAMES[chain.chain] || chain.chain : networkName;
  const progress = Math.min(1, Math.max(0, Number(chain?.verificationprogress) || 0));
  return {
    type: "text-with-progress",
    refresh: "60s",
    link: "",
    title: `Next block · ${coreChain}`,
    text: reward ? `${(reward.coinbaseValue / 1e8).toFixed(4)} BTC` : "--",
    subtext: reward ? `height ${reward.height}, ${reward.transactions} txs` : "waiting for a template",
    // "Ready to mine" has to mean it. Sync alone does not: the home screen said the pool
    // was ready while the dashboard three inches away showed a red banner saying mining
    // was blocked. Both now answer from the same gate.
    progressLabel: gate.short,
    progress,
  };
}

// Widget cells are narrow, so these keep to a few characters rather than being exact.
function hashrateText(hashes) {
  const units = [["EH/s", 1e18], ["PH/s", 1e15], ["TH/s", 1e12], ["GH/s", 1e9], ["MH/s", 1e6]];
  for (const [unit, size] of units) {
    if (hashes >= size) return `${(hashes / size).toFixed(hashes / size >= 100 ? 0 : 2)} ${unit}`;
  }
  return `${Math.round(hashes)} H/s`;
}

function compactNumber(value) {
  if (value >= 1e12) return `${(value / 1e12).toFixed(1)}T`;
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
  return String(Math.round(value));
}

function contentType(file) {
  if (file.endsWith(".css")) return "text/css; charset=utf-8";
  if (file.endsWith(".js")) return "application/javascript; charset=utf-8";
  // The favicon has to carry its real type: responses go out with nosniff, so an SVG
  // served as text/html is not rendered as an image by any browser.
  if (file.endsWith(".svg")) return "image/svg+xml";
  if (file.endsWith(".json")) return "application/json; charset=utf-8";
  return "text/html; charset=utf-8";
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, "http://dashboard");
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
  const sendJson = (code, body) => {
    response.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(body));
  };

  // Before the gate on purpose: umbreld fetches these with no session. See the builders
  // above for why that is safe.
  if (url.pathname === "/api/widget/mining" || url.pathname === "/api/widget/reward") {
    try {
      const data = url.pathname.endsWith("mining") ? await widgetMining() : await widgetReward();
      return sendJson(200, data);
    } catch (error) {
      console.error(`Widget ${url.pathname} failed: ${error.message}`);
      return sendJson(503, { error: "Widget data unavailable" });
    }
  }

  // Sign-in endpoints, then the gate: pool data and pages need a session; static assets
  // (code and styles, which are public in the repository anyway) do not.
  if (!auth && url.pathname === "/api/auth/state") return sendJson(200, { disabled: true, authenticated: true, configured: true });
  if (auth && (await auth.handle(request, response, url))) return;
  if (auth && !auth.authenticated(request)) {
    if (url.pathname.startsWith("/api/")) return sendJson(401, { error: "Sign in required" });
    if (PROTECTED_PAGES.has(url.pathname)) {
      response.writeHead(302, { Location: `/login.html?next=${encodeURIComponent(url.pathname + url.search)}`, "Cache-Control": "no-store" });
      response.end();
      return;
    }
  }

  if (url.pathname === "/api/history") {
    if (!historyDb) return sendJson(503, { error: "History database unavailable" });
    const hours = Math.min(2160, Math.max(1, Number(url.searchParams.get("hours")) || 24));
    const worker = url.searchParams.get("worker");
    // Workers are listed in first-seen order, which fixes each one's chart color.
    return sendJson(200, { ...historyDb.history(hours, Date.now(), worker), workers: historyDb.workers().map((row) => row.identity) });
  }

  if (url.pathname === "/api/shares") {
    if (!historyDb) return sendJson(503, { error: "History database unavailable" });
    const hours = Math.min(168, Math.max(1, Number(url.searchParams.get("hours")) || 24));
    return sendJson(200, { shares: historyDb.sharesSince(url.searchParams.get("worker") || "", Date.now() - hours * 3600_000) });
  }

  if (url.pathname === "/api/worker") {
    if (!historyDb) return sendJson(503, { error: "History database unavailable" });
    const identity = url.searchParams.get("id") || "";
    const now = Date.now();
    const lifetime = historyDb.worker(identity, now);
    if (!lifetime) return sendJson(404, { error: "Unknown worker" });
    const channel = (latestShares.value?.channels || []).find((item) => item.user_identity === identity) || null;
    return sendJson(200, {
      identity,
      lifetime,
      channel,
      payout: channel?.payout || await payoutFor(identity),
      events: historyDb.events(identity, 50),
      shares: historyDb.recentShares(identity, 40),
      workers: historyDb.workers().map((row) => row.identity),
    });
  }

  if (request.url === "/api/status") {
    const payload = await status();
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(payload));
    return;
  }

  // Resolve the path and refuse anything outside public/ (e.g. /../../etc/passwd).
  let file = null;
  try {
    file = path.resolve(publicDirectory, decodeURIComponent(url.pathname === "/" ? "index.html" : url.pathname.slice(1)));
  } catch {
    // Malformed percent-encoding.
  }
  if (!file || !file.startsWith(publicDirectory + path.sep)) {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
    return;
  }

  try {
    const content = await fs.readFile(file);
    response.writeHead(200, { "Content-Type": contentType(file), "Cache-Control": "no-store" });
    response.end(content);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    response.end("Not found");
  }
});

server.listen(port, "0.0.0.0", () => {
  console.log(`Mining dashboard (${networkName}) listening on port ${port}`);
});