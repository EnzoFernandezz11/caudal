import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";

const source = readFileSync(new URL("./geo.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
  },
});
const { buildColoredRiverSegments } = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

const GREEN = "#10B981";
const YELLOW = "#F59E0B";
const RED = "#EF4444";

// Straight ~4.45 km north-south river line (~1.11 km per 0.01 deg lat)
const SAMPLE_LINE = [
  [-64.5, -31.5],
  [-64.5, -31.51],
  [-64.5, -31.52],
  [-64.5, -31.53],
  [-64.5, -31.54],
];

test("returns single base segment when there are no overlays", () => {
  const segs = buildColoredRiverSegments(SAMPLE_LINE, GREEN, 0, []);
  assert.equal(segs.length, 1);
  assert.equal(segs[0].color, GREEN);
  assert.equal(segs[0].priority, 0);
  assert.deepEqual(segs[0].coordinates, SAMPLE_LINE);
});

test("partitions river into contiguous disjoint segments with exact shared boundaries", () => {
  const segs = buildColoredRiverSegments(SAMPLE_LINE, GREEN, 0, [
    { lat: -31.52, lon: -64.5, halfRadiusKm: 0.6, color: YELLOW, priority: 1 },
  ]);

  assert.deepEqual(
    segs.map((s) => s.color),
    [GREEN, YELLOW, GREEN]
  );
  assert.deepEqual(segs[0].coordinates.at(-1), segs[1].coordinates[0]);
  assert.deepEqual(segs[1].coordinates.at(-1), segs[2].coordinates[0]);
  assert.deepEqual(segs[0].coordinates[0], SAMPLE_LINE[0]);
  assert.deepEqual(segs[2].coordinates.at(-1), SAMPLE_LINE.at(-1));
});

test("higher severity overlay wins on overlap without overwriting non-overlapping caution stretch", () => {
  // Center ~2.22 km and ~2.78 km with 0.6 km radius overlap between ~2.18 km and ~2.82 km
  const segs = buildColoredRiverSegments(SAMPLE_LINE, GREEN, 0, [
    { lat: -31.52, lon: -64.5, halfRadiusKm: 0.6, color: YELLOW, priority: 1 },
    { lat: -31.525, lon: -64.5, halfRadiusKm: 0.6, color: RED, priority: 2 },
  ]);

  assert.deepEqual(
    segs.map((s) => s.color),
    [GREEN, YELLOW, RED, GREEN]
  );
  for (let i = 0; i < segs.length - 1; i++) {
    assert.deepEqual(segs[i].coordinates.at(-1), segs[i + 1].coordinates[0]);
  }
});

test("lower-priority caution overlay never downgrades a peligro river", () => {
  const segs = buildColoredRiverSegments(SAMPLE_LINE, RED, 2, [
    { lat: -31.52, lon: -64.5, halfRadiusKm: 0.6, color: YELLOW, priority: 1 },
  ]);

  assert.equal(segs.length, 1);
  assert.equal(segs[0].color, RED);
  assert.equal(segs[0].priority, 2);
});

test("ignores overlays farther than 2 km from the river line", () => {
  // ~0.05 deg lon at -31.5 deg lat is > 4.7 km away
  const segs = buildColoredRiverSegments(SAMPLE_LINE, GREEN, 0, [
    { lat: -31.52, lon: -64.55, halfRadiusKm: 0.6, color: YELLOW, priority: 1 },
  ]);

  assert.equal(segs.length, 1);
  assert.equal(segs[0].color, GREEN);
  assert.deepEqual(segs[0].coordinates, SAMPLE_LINE);
});

test("preventive base (priority 0) allows local yellow hazard overlay (priority 1) to stand out", () => {
  const PREVENTIVE = "#C47F17";
  const segs = buildColoredRiverSegments(SAMPLE_LINE, PREVENTIVE, 0, [
    { lat: -31.52, lon: -64.5, halfRadiusKm: 0.6, color: YELLOW, priority: 1 },
  ]);

  assert.deepEqual(
    segs.map((s) => ({ color: s.color, priority: s.priority })),
    [
      { color: PREVENTIVE, priority: 0 },
      { color: YELLOW, priority: 1 },
      { color: PREVENTIVE, priority: 0 },
    ]
  );
  assert.deepEqual(segs[0].coordinates.at(-1), segs[1].coordinates[0]);
  assert.deepEqual(segs[1].coordinates.at(-1), segs[2].coordinates[0]);
});
