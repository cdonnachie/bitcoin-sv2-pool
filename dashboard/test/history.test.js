// The history database is what makes worker totals survive restarts, so these tests cover
// the delta accounting: counters that reset must never subtract from a lifetime total, and
// a sampling gap must not be drawn as a spike.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openHistory, chainHistoryFile } = require("../history");

const MINUTE = 60_000;
const DAY = 24 * 3600_000;
const WORKER = "bc1qminer.bitaxe-1";

function freshDb(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2solo-history-"));
  const db = openHistory(path.join(dir, "history.db"));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

const channel = (overrides = {}) => ({
  client_id: 1, channel_id: 1, user_identity: WORKER,
  shares_accepted: 0, shares_rejected: 0, share_work_sum: 0, best_diff: 0, blocks_found: 0,
  ...overrides,
});

test("lifetime totals add only the increase between samples", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel({ shares_accepted: 10, share_work_sum: 100 })], 60, now);
  db.record([channel({ shares_accepted: 25, share_work_sum: 250 })], 120, now + MINUTE);

  const worker = db.worker(WORKER, now + MINUTE);
  assert.equal(worker.accepted, 25, "totals should follow the counter, not double it");
  assert.equal(worker.work, 250);
});

test("a channel whose counters reset is counted from zero, never negatively", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel({ shares_accepted: 100, share_work_sum: 1000 })], 60, now);
  // The miner reconnects on the same channel id and the pool's counters start again.
  db.record([channel({ shares_accepted: 5, share_work_sum: 50 })], 120, now + MINUTE);

  const worker = db.worker(WORKER, now + MINUTE);
  assert.equal(worker.accepted, 105, "the reset sample should add its own count, not a negative delta");
  assert.ok(worker.work >= 1000, "lifetime work must never go down");
});

test("a pool restart starts new channel keys rather than reusing the old totals", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel({ shares_accepted: 100, share_work_sum: 1000 })], 3600, now);
  // Uptime drops far below the previous value: a different pool process, channel ids reused.
  db.record([channel({ shares_accepted: 7, share_work_sum: 70 })], 10, now + MINUTE);

  assert.equal(db.worker(WORKER, now + MINUTE).accepted, 107);
});

test("best difficulty is kept as a maximum, not overwritten", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel({ best_diff: 5000 })], 60, now);
  db.record([channel({ best_diff: 12 })], 120, now + MINUTE);
  assert.equal(db.worker(WORKER, now + MINUTE).best_diff, 5000);
});

test("a first sighting records a connect event", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel()], 60, now);
  db.record([channel()], 120, now + MINUTE);
  const connects = db.events(WORKER).filter((event) => event.type === "connect");
  assert.equal(connects.length, 1, "one connect for one unbroken channel");
});

test("a block found is recorded with the address it paid", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel()], 60, now);
  db.record([channel({ blocks_found: 1, payout: { address: "bc1qminer" } })], 120, now + MINUTE);

  const blocks = db.summary().blockEvents;
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].detail.address, "bc1qminer");
  assert.equal(blocks[0].detail.count, 1);
});

test("a long sampling gap stays out of the per-minute series", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel({ shares_accepted: 1, share_work_sum: 10 })], 60, now - 10 * MINUTE);
  // Ten minutes later: the delta covers the whole gap and would read as one huge minute.
  db.record([channel({ shares_accepted: 500, share_work_sum: 5000 })], 660, now);

  const buckets = db.history(24, now).buckets;
  const work = buckets.reduce((sum, bucket) => sum + (bucket.workers[WORKER]?.accepted || 0), 0);
  assert.equal(work, 0, "the gap delta should not be charted");
  assert.equal(db.worker(WORKER, now).accepted, 500, "but it still counts in the lifetime total");
});

test("shares are de-duplicated by hash when a log line is read twice", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  const share = { ts: now, identity: WORKER, difficulty: 42, target: 1, accepted: true, hash: "a".repeat(64) };
  db.recordShares([share]);
  db.recordShares([share]);
  assert.equal(db.recentShares(WORKER).length, 1);
});

test("recording a share raises the worker's best difficulty", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel()], 60, now);
  db.recordShares([{ ts: now, identity: WORKER, difficulty: 9000, target: 1, accepted: true, hash: "b".repeat(64) }]);
  assert.equal(db.worker(WORKER, now).best_diff, 9000);
});

test("rejected shares are stored with their reason and kept apart from accepted ones", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.recordShares([
    { ts: now, identity: WORKER, difficulty: 10, target: 1, accepted: true, hash: "c".repeat(64) },
    { ts: now, identity: WORKER, accepted: false, reason: "difficulty-too-low", client: 1, channel: 1, sequence: 9 },
  ]);
  const shares = db.recentShares(WORKER);
  assert.equal(shares.length, 2);
  assert.equal(shares.filter((share) => share.reason === "difficulty-too-low").length, 1);
  // sharesSince is the chart feed and must exclude rejects.
  assert.equal(db.sharesSince(WORKER, now - MINUTE).length, 1);
});

test("purge drops old shares but keeps blocks found forever", (t) => {
  const db = freshDb(t);
  const now = Date.now();
  db.record([channel()], 60, now - 120 * DAY);
  db.record([channel({ blocks_found: 1 })], 120, now - 119 * DAY);
  db.recordShares([{ ts: now - 8 * DAY, identity: WORKER, difficulty: 10, target: 1, accepted: true, hash: "d".repeat(64) }]);
  db.recordShares([{ ts: now, identity: WORKER, difficulty: 11, target: 1, accepted: true, hash: "e".repeat(64) }]);

  db.purge(now);

  assert.equal(db.recentShares(WORKER).length, 1, "shares older than 7 days are dropped");
  assert.equal(db.summary().blockEvents.length, 1, "blocks are kept forever");
  assert.equal(db.worker(WORKER, now).accepted, 0);
});

test("the share-log position round-trips so a restart resumes", (t) => {
  const db = freshDb(t);
  assert.equal(db.logPosition.get(), null);
  db.logPosition.set({ inode: 7, offset: 1234 });
  assert.deepEqual(db.logPosition.get(), { inode: 7, offset: 1234 });
});

test("an existing database is reopened without losing its totals", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2solo-history-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "history.db");
  const now = Date.now();

  const first = openHistory(file);
  first.record([channel({ shares_accepted: 40, share_work_sum: 400 })], 60, now);
  first.close();

  const reopened = openHistory(file);
  assert.equal(reopened.worker(WORKER, now).accepted, 40);
  reopened.close();
});

// Switching the Bitcoin Node app's network must not blend two chains' lifetime totals into
// one unreadable history, and must not throw the old chain's away either.
test("history keeps one database per chain", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2solo-chain-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = path.join(dir, "history.db");

  assert.equal(chainHistoryFile(base, "testnet4"), path.join(dir, "history-testnet4.db"));
  assert.equal(chainHistoryFile(base, "mainnet"), path.join(dir, "history-mainnet.db"));
});

test("a database from before the split is adopted by the running chain, write-ahead log and all", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2solo-chain-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = path.join(dir, "history.db");
  fs.writeFileSync(base, "legacy");
  fs.writeFileSync(base + "-wal", "uncheckpointed");
  fs.writeFileSync(base + "-shm", "shared");

  const adopted = chainHistoryFile(base, "signet");
  assert.equal(adopted, path.join(dir, "history-signet.db"));
  assert.equal(fs.readFileSync(adopted, "utf8"), "legacy");
  // The -wal holds transactions committed before an unclean stop; leaving it behind under
  // the old name would silently drop them.
  assert.equal(fs.readFileSync(adopted + "-wal", "utf8"), "uncheckpointed");
  assert.equal(fs.readFileSync(adopted + "-shm", "utf8"), "shared");
  assert.equal(fs.existsSync(base), false);
});

test("switching chains and back leaves each history where it was", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2solo-chain-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const base = path.join(dir, "history.db");

  // A long-running mainnet install upgrades: its database is adopted as mainnet's.
  fs.writeFileSync(base, "mainnet totals");
  assert.equal(fs.readFileSync(chainHistoryFile(base, "mainnet"), "utf8"), "mainnet totals");

  // Switched to testnet4: a fresh database, and the legacy file is not stolen a second time.
  const testnet = chainHistoryFile(base, "testnet4");
  assert.equal(fs.existsSync(testnet), false);
  fs.writeFileSync(testnet, "testnet totals");

  // Switched back: the mainnet history is exactly as it was left.
  assert.equal(fs.readFileSync(chainHistoryFile(base, "mainnet"), "utf8"), "mainnet totals");
});
