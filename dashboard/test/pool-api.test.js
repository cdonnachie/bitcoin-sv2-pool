// pool-api.js is the only file that reads raw pool responses, so it is where an SRI
// release that renames a field has to be absorbed. These tests fix the normalized shape
// the rest of the dashboard depends on, and check that checkContract really does notice
// a missing or retyped field rather than passing everything.
const test = require("node:test");
const assert = require("node:assert/strict");
const { CONTRACT, poolApi, checkContract, normalizeChannel, normalizeGlobal } = require("../pool-api");

test("normalizeGlobal reads the nested sv2_clients counters", () => {
  assert.deepEqual(
    normalizeGlobal({ uptime_secs: 120, sv2_clients: { total_clients: 2, total_channels: 3, total_hashrate: 1.5e12 } }),
    { total_clients: 2, total_channels: 3, total_hashrate: 1.5e12, uptime_secs: 120 },
  );
});

test("normalizeGlobal survives an empty or malformed response", () => {
  assert.deepEqual(normalizeGlobal({}), { total_clients: 0, total_channels: 0, total_hashrate: 0, uptime_secs: 0 });
  assert.deepEqual(normalizeGlobal(null), { total_clients: 0, total_channels: 0, total_hashrate: 0, uptime_secs: 0 });
  assert.equal(normalizeGlobal({ uptime_secs: "not a number" }).uptime_secs, 0);
});

test("normalizeChannel fills every field the dashboard reads", () => {
  const channel = normalizeChannel({ channel_id: 3, user_identity: "bc1q.worker", share_work_sum: 12.5 }, 7);
  assert.equal(channel.client_id, 7);
  assert.equal(channel.channel_id, 3);
  assert.equal(channel.user_identity, "bc1q.worker");
  assert.equal(channel.share_work_sum, 12.5);
  // Absent fields become zeroes and empty values, never undefined.
  for (const key of Object.keys(CONTRACT["/api/v1/clients/{client_id}/channels"]).map((f) => f.split(".").pop())) {
    assert.notEqual(channel[key], undefined, `${key} should be present`);
  }
  assert.deepEqual(channel.shares_rejected_by_reason, {});
});

test("normalizeChannel rejects a non-object rejection breakdown", () => {
  assert.deepEqual(normalizeChannel({ shares_rejected_by_reason: "oops" }, 1).shares_rejected_by_reason, {});
});

test("channels() merges extended and standard channels across clients", async () => {
  const responses = {
    "/api/v1/clients?limit=100": { items: [{ client_id: 1 }, { client_id: 2 }] },
    "/api/v1/clients/1/channels?limit=100": { extended_channels: [{ channel_id: 10, user_identity: "a" }] },
    "/api/v1/clients/2/channels?limit=100": { standard_channels: [{ channel_id: 20, user_identity: "b" }] },
  };
  const channels = await poolApi(async (path) => responses[path]).channels();
  assert.deepEqual(channels.map((c) => [c.client_id, c.channel_id, c.user_identity]), [[1, 10, "a"], [2, 20, "b"]]);
});

test("channels() returns nothing when no miner is connected", async () => {
  assert.deepEqual(await poolApi(async () => ({ items: [] })).channels(), []);
});

// A minimal spec that satisfies CONTRACT, used as the baseline the negative cases break.
function validSpec() {
  // Built fresh per call site: extended and standard channels must not share one object,
  // or a test that breaks a field in one would silently break it in both.
  const channel = () => ({
    type: "object",
    properties: Object.fromEntries(
      Object.entries({
        channel_id: "integer", user_identity: "string", nominal_hashrate: "number", target_hex: "string",
        shares_accepted: "integer", shares_rejected: "integer", shares_rejected_by_reason: "object",
        share_work_sum: "number", best_diff: "number", blocks_found: "integer",
      }).map(([name, type]) => [name, { type }]),
    ),
  });
  const json = (schema) => ({ get: { responses: { 200: { content: { "application/json": { schema } } } } } });
  return {
    paths: {
      "/api/v1/global": json({ type: "object", properties: {
        uptime_secs: { type: "integer" },
        sv2_clients: { type: "object", properties: {
          total_clients: { type: "integer" }, total_channels: { type: "integer" }, total_hashrate: { type: "number" },
        } },
      } }),
      "/api/v1/health": json({ type: "object", properties: { status: { type: "string" } } }),
      "/api/v1/clients": json({ type: "object", properties: { items: { type: "array", items: { type: "object", properties: { client_id: { type: "integer" } } } } } }),
      "/api/v1/clients/{client_id}/channels": json({ type: "object", properties: {
        extended_channels: { type: "array", items: channel() },
        standard_channels: { type: "array", items: channel() },
      } }),
    },
  };
}

test("checkContract passes a spec that has everything", () => {
  assert.deepEqual(checkContract(validSpec()), []);
});

test("checkContract reports a renamed field", () => {
  const spec = validSpec();
  const channels = spec.paths["/api/v1/clients/{client_id}/channels"].get.responses[200].content["application/json"].schema;
  const properties = channels.properties.extended_channels.items.properties;
  properties.share_work = properties.share_work_sum;
  delete properties.share_work_sum;
  const problems = checkContract(spec);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /share_work_sum is missing/);
});

test("checkContract reports a retyped field", () => {
  const spec = validSpec();
  spec.paths["/api/v1/health"].get.responses[200].content["application/json"].schema.properties.status = { type: "integer" };
  assert.match(checkContract(spec).join("\n"), /status is integer, expected string/);
});

test("checkContract reports a removed endpoint", () => {
  const spec = validSpec();
  delete spec.paths["/api/v1/global"];
  assert.match(checkContract(spec).join("\n"), /endpoint or its 200 response is missing/);
});

test("checkContract accepts an integer where a number is expected, but not the reverse", () => {
  const spec = validSpec();
  const global = spec.paths["/api/v1/global"].get.responses[200].content["application/json"].schema;
  global.properties.sv2_clients.properties.total_hashrate = { type: "integer" };
  assert.deepEqual(checkContract(spec), []);
  global.properties.uptime_secs = { type: "number" };
  assert.match(checkContract(spec).join("\n"), /uptime_secs is number, expected integer/);
});

test("checkContract follows $ref and nullable oneOf wrappers", () => {
  const spec = validSpec();
  const health = spec.paths["/api/v1/health"].get.responses[200].content["application/json"];
  spec.components = { schemas: { Health: health.schema } };
  health.schema = { oneOf: [{ type: "null" }, { $ref: "#/components/schemas/Health" }] };
  assert.deepEqual(checkContract(spec), []);
});

test("checkContract reports everything missing for an empty spec", () => {
  assert.ok(checkContract({}).length >= Object.keys(CONTRACT).length);
});
