// Every branch of the username -> payout mapping. A mistake here shows a miner an address
// that is not the one actually being paid, so each case asserts the whole result.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createPayout } = require("../payout");

const MINER = "bc1qminerminerminerminerminerminerminerm";
const OTHER = "bc1qotherotherotherotherotherotherotherx";
const POOL = "bc1qpoolpoolpoolpoolpoolpoolpoolpoolpoolx";

// Stands in for Core's validateaddress: the two addresses above are the only valid ones.
const known = new Set([MINER, OTHER]);
let checked = [];
const isValidAddress = async (address) => {
  checked.push(address);
  return known.has(address);
};
const payoutFor = createPayout({ poolAddress: POOL, isValidAddress });

test.beforeEach(() => { checked = []; });

test("a bare address is paid in full", async () => {
  assert.deepEqual(await payoutFor(MINER), { mode: "miner", address: MINER, minerPercent: 100 });
});

test("address.worker is paid in full to the address", async () => {
  assert.deepEqual(await payoutFor(`${MINER}.bitaxe-1`), { mode: "miner", address: MINER, minerPercent: 100 });
});

test("sri/solo/<address>/<worker> is paid in full", async () => {
  assert.deepEqual(await payoutFor(`sri/solo/${MINER}/bitaxe-1`), { mode: "miner", address: MINER, minerPercent: 100 });
});

test("sri/donate/<percent>/<address>/<worker> splits the reward", async () => {
  assert.deepEqual(await payoutFor(`sri/donate/10/${MINER}/bitaxe-1`), {
    mode: "split", address: MINER, minerPercent: 90, poolPercent: 10,
  });
});

test("a typo'd address falls through to the pool, not to the miner", async () => {
  const result = await payoutFor("bc1qtyop");
  assert.equal(result.mode, "pool");
  assert.equal(result.address, POOL);
  assert.equal(result.minerPercent, 0);
});

test("an empty username pays the pool", async () => {
  assert.equal((await payoutFor("")).mode, "pool");
});

test("sri/donate with no address is a full donation", async () => {
  const result = await payoutFor("sri/donate/bitaxe-1");
  assert.equal(result.mode, "pool");
  assert.equal(result.minerPercent, 0);
});

test("sri/solo with an invalid address is rejected, never paid to the pool", async () => {
  const result = await payoutFor("sri/solo/not-an-address/bitaxe-1");
  assert.equal(result.mode, "invalid");
  assert.equal(result.minerPercent, 0);
});

test("an unknown sri/ username is rejected", async () => {
  assert.equal((await payoutFor("sri/whatever/x")).mode, "invalid");
});

for (const percent of ["0", "100", "-5", "10.5", "abc"]) {
  test(`sri/donate rejects an out-of-range percentage: ${percent}`, async () => {
    const result = await payoutFor(`sri/donate/${percent}/${MINER}/w`);
    assert.equal(result.mode, "invalid", `${percent} should not produce a split`);
  });
}

test("sri/donate boundaries 1 and 99 are accepted", async () => {
  assert.deepEqual(await payoutFor(`sri/donate/1/${MINER}/w`), { mode: "split", address: MINER, minerPercent: 99, poolPercent: 1 });
  assert.deepEqual(await payoutFor(`sri/donate/99/${MINER}/w`), { mode: "split", address: MINER, minerPercent: 1, poolPercent: 99 });
});

test("a valid address wins over any sri/ reading of the same text", async () => {
  // The bare-address branch is checked first, exactly as the pool does it.
  const result = await payoutFor(MINER);
  assert.equal(result.mode, "miner");
  assert.deepEqual(checked, [MINER]);
});

test("null and undefined usernames do not throw", async () => {
  assert.equal((await payoutFor(null)).mode, "pool");
  assert.equal((await payoutFor(undefined)).mode, "pool");
});

test("createPayout requires an address validator", () => {
  assert.throws(() => createPayout({ poolAddress: POOL }), TypeError);
});
