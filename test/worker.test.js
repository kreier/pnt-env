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
  computeBackfillHours,
  parseSensorBatch,
  buildFetchUrl,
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

test("computeBackfillHours calculates gap with overlap and caps at 720h", () => {
  const now = 1798700000;
  assert.equal(computeBackfillHours(null, now), 720);
  assert.equal(computeBackfillHours(now - 600, now), 2);
  assert.equal(computeBackfillHours(now - 5 * 3600, now), 6);
  assert.equal(computeBackfillHours(now - 1000 * 3600, now), 720);
});

test("parseSensorBatch parses kreier/wifi HV40 history responses", () => {
  const sample = {
    station_id: "HV40",
    resolution_seconds: 600,
    readings: [
      { timestamp: 1798613400, iso: "2026-12-30T06:50:00.000Z", temp_c: 29.2, humidity: 57.8 },
      { timestamp: 1798614000, iso: "2026-12-30T07:00:00.000Z", temp_c: 29.3, humidity: 57.9 },
      { timestamp: 1798614010, iso: "2026-12-30T07:00:10.000Z", temp_c: 29.4, humidity: 58.0 }, // same bucket overwrites
    ],
  };
  const rows = parseSensorBatch(sample);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { ts: 1798613400, temp_c10: 292, hum_p10: 578 });
  assert.deepEqual(rows[1], { ts: 1798614000, temp_c10: 294, hum_p10: 580 });
  assert.equal(parseSensorBatch({ temp_c: 29.2, humidity: 57.8 }), null);
});

test("buildFetchUrl sets hours param for history endpoints only", () => {
  assert.equal(
    buildFetchUrl("https://wifi.kreier.workers.dev/api/sensors/HV40/desk", 24),
    "https://wifi.kreier.workers.dev/api/sensors/HV40/desk?hours=24"
  );
  assert.equal(
    buildFetchUrl("https://wifi.kreier.workers.dev/api/sensors/HV40/desk?days=7", 12),
    "https://wifi.kreier.workers.dev/api/sensors/HV40/desk?hours=12"
  );
  assert.equal(
    buildFetchUrl("https://wifi.kreier.workers.dev/api/sensors/HV40/desk/latest", 24),
    "https://wifi.kreier.workers.dev/api/sensors/HV40/desk/latest"
  );
});
