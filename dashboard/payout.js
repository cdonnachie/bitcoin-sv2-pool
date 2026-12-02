// Where a channel's block reward goes, from its miner username.
//
// This mirrors SRI's PayoutMode parsing (stratum-apps/src/payout.rs). It is the most
// consequential code in the dashboard: a username the pool reads differently from this
// file would show a miner an address that is not the one being paid. Kept in its own
// module so every branch is covered by test/payout.test.js without a node running.
//
// createPayout({ poolAddress, isValidAddress }) -> payoutFor(identity)
//   poolAddress    the operator's own address, paid when a username names no valid one
//   isValidAddress async (address) -> boolean, normally Core's validateaddress, which
//                  also settles whether an address belongs to the chain in use

function createPayout({ poolAddress = "", isValidAddress }) {
  if (typeof isValidAddress !== "function") throw new TypeError("isValidAddress is required");

  return async function payoutFor(identity) {
    const toPool = (reason) => ({ mode: "pool", address: poolAddress, minerPercent: 0, reason });
    const text = String(identity ?? "");

    // "<address>" or "<address>.<worker>": the whole reward goes to that address.
    const legacy = text.split(".")[0];
    if (await isValidAddress(legacy)) return { mode: "miner", address: legacy, minerPercent: 100 };

    const [prefix, kind, third, fourth] = text.split("/");
    if (prefix === "sri" && kind === "solo") {
      return (await isValidAddress(third))
        ? { mode: "miner", address: third, minerPercent: 100 }
        : { mode: "invalid", address: third || "", minerPercent: 0, reason: "invalid sri/solo address; the pool rejects this channel" };
    }
    if (prefix === "sri" && kind === "donate") {
      if (fourth === undefined) return toPool("sri/donate: full donation to the pool");
      const percentage = Number(third);
      if (!Number.isInteger(percentage) || percentage < 1 || percentage > 99 || !(await isValidAddress(fourth))) {
        return { mode: "invalid", address: fourth, minerPercent: 0, reason: "invalid sri/donate username; the pool rejects this channel" };
      }
      return { mode: "split", address: fourth, minerPercent: 100 - percentage, poolPercent: percentage };
    }
    if (prefix === "sri") return { mode: "invalid", address: "", minerPercent: 0, reason: "unknown sri/ username; the pool rejects this channel" };
    return toPool("no valid address in the username");
  };
}

module.exports = { createPayout };
