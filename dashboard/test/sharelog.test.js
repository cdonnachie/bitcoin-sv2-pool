// Parsing the pool's log is how individual shares and their real difficulty reach the
// dashboard. An SRI release that reworded these lines would silently stop share history,
// so the expected wording is pinned here and in scripts/check-pool-image.sh.
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseLine, shareDifficulty } = require("../sharelog");

// 0x00000000ffff0000... is the difficulty-1 target itself.
const TARGET_1 = `00000000ffff${"0".repeat(52)}`;
const TARGET_2 = `000000007fff${"8".repeat(52)}`;

test("a hash equal to the difficulty-1 target is difficulty 1", () => {
  assert.equal(shareDifficulty(TARGET_1), 1);
});

test("a hash half the target is about difficulty 2", () => {
  assert.ok(Math.abs(shareDifficulty(TARGET_2) - 2) < 0.001);
});

test("a zero hash does not divide by zero", () => {
  assert.equal(shareDifficulty("0".repeat(64)), 0);
});

test("a very low hash gives a very high difficulty", () => {
  const hash = `${"0".repeat(32)}${"f".repeat(32)}`;
  assert.ok(shareDifficulty(hash) > 1e18);
});

const VALID_LINE =
  "2026-10-05T12:00:00.123456Z  INFO pool_sv2::mining_pool: SubmitSharesExtended: valid share " +
  `| downstream_id: 7, channel_id: 3, sequence_number: 42, share_hash: ${TARGET_1}, share_work: 1.5`;

test("a valid share line is parsed in full", () => {
  const share = parseLine(VALID_LINE);
  assert.ok(share, "line should parse");
  assert.equal(share.accepted, true);
  assert.equal(share.client, 7);
  assert.equal(share.channel, 3);
  assert.equal(share.sequence, 42);
  assert.equal(share.hash, TARGET_1);
  assert.equal(share.target, 1.5);
  assert.equal(share.difficulty, 1);
  assert.equal(share.ts, Date.parse("2026-10-05T12:00:00.123456Z"));
});

test("SubmitSharesStandard is parsed as well as Extended", () => {
  const share = parseLine(VALID_LINE.replace("SubmitSharesExtended", "SubmitSharesStandard"));
  assert.ok(share);
  assert.equal(share.accepted, true);
});

test("a rejected share line records its error code", () => {
  const line =
    "2026-10-05T12:00:01.000000Z  WARN pool_sv2::mining_pool: SubmitSharesError: " +
    "downstream_id: 7, channel_id: 3, sequence_number: 43, error_code: difficulty-too-low";
  const share = parseLine(line);
  assert.ok(share);
  assert.equal(share.accepted, false);
  assert.equal(share.reason, "difficulty-too-low");
  assert.equal(share.client, 7);
});

test("unrelated log lines are ignored", () => {
  assert.equal(parseLine("2026-10-05T12:00:02.000000Z  INFO pool_sv2: Starting pool"), null);
  assert.equal(parseLine(""), null);
  assert.equal(parseLine("garbage"), null);
});

test("a truncated share hash is not accepted as a share", () => {
  assert.equal(parseLine(VALID_LINE.replace(TARGET_1, "abc123")), null);
});
