import test from "node:test";
import assert from "node:assert/strict";
import {
  bucketTimestamp,
  toDeciInt,
  fromDeciInt,
  parseSensorPayload,
  generateDemoRows,
  computeSummary,
  downsampleRows,
} from "../src/worker.js";

test("bucketTimestamp floors to 10-minute intervals", () => {
  assert.equal(bucketTimestamp(1700000000), 1699999800);
  assert.equal(bucketTimestamp(1700000400), 1700000400);
  assert.equal(bucketTimestamp(1700000999), 1700000400);
});

test("integer x10 scaling preserves 1 decimal precision", () => {
  assert.equal(toDeciInt(24.34), 243);
  assert.equal(toDeciInt(24.36), 244);
  assert.equal(fromDeciInt(243), 24.3);
  assert.equal(fromDeciInt(652), 65.2);
});

test("parseSensorPayload handles common API formats", () => {
  // Open-Meteo style
  assert.deepEqual(
    parseSensorPayload({
      current: { temperature_2m: 31.4, relative_humidity_2m: 68.5 },
    }),
    { tempC: 31.4, humPct: 68.5 }
  );

  // Generic flat JSON
  assert.deepEqual(
    parseSensorPayload({ temperature: 25.1, humidity: 55.9 }),
    { tempC: 25.1, humPct: 55.9 }
  );

  // Explicit dot paths
  assert.deepEqual(
    parseSensorPayload(
      { sensors: [{ val: { t: "29.7", rh: "72.3" } }] },
      "sensors.0.val.t",
      "sensors.0.val.rh"
    ),
    { tempC: 29.7, humPct: 72.3 }
  );
});

test("generateDemoRows and computeSummary produce valid 24h metrics", () => {
  const rows = generateDemoRows(24, 1767159600);
  assert.equal(rows.length, 145);
  assert.equal(rows[0].source, "demo");

  const summary = computeSummary(rows);
  assert.ok(summary.stats24h.temp_max_c >= summary.stats24h.temp_min_c);
  assert.ok(summary.stats24h.hum_max_pct >= summary.stats24h.hum_min_pct);
  assert.ok(["up", "down", "flat"].includes(summary.trend.temp_dir));
  assert.ok(["up", "down", "flat"].includes(summary.trend.hum_dir));
});

test("downsampleRows caps long histories while preserving endpoints", () => {
  const rows = generateDemoRows(168, 1767159600);
  const sampled = downsampleRows(rows, 100);
  assert.ok(sampled.length <= 101);
  assert.equal(sampled[sampled.length - 1].ts, rows[rows.length - 1].ts);
});
