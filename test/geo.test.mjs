import { test } from "node:test";
import assert from "node:assert/strict";
import { distance, bearing, simplify, roles, legs, spaced } from "../js/geo.js";

const pts = (list) => list.map(([lat, lon]) => ({ lat, lon }));

// Test course from the simulator work.
const C = pts([[21.2850, -157.8400], [21.2850, -157.8050], [21.2400, -157.7700], [21.2800, -157.7300]]);
// A 16.5 degree bend: once skipped as "not a turn", now a waypoint like any other.
const G = pts([[21.2850, -157.8400], [21.2700, -157.8150], [21.2550, -157.7600]]);
// C with an extra point 10 m north of the middle of the first leg: part of the owner's ideal line.
const withMid = [C[0], { lat: 21.2850 + 10 / 111195, lon: -157.8225 }, ...C.slice(1)];

test("every point is a waypoint", () => {
  assert.deepEqual(roles(C), ["start", "waypoint", "waypoint", "finish"]);
});

test("a gentle bend is a waypoint", () => {
  assert.deepEqual(roles(G), ["start", "waypoint", "finish"]);
});

test("a point close to the straight line is a waypoint", () => {
  assert.deepEqual(roles(withMid), ["start", "waypoint", "waypoint", "waypoint", "finish"]);
});

test("simplify keeps first, corners and last (used for recorded tracks)", () => {
  assert.deepEqual(simplify(withMid), [0, 2, 3, 4]);
});

test("distance and bearing of the first leg", () => {
  assert.ok(Math.abs(distance(C[0], C[1]) - 3626) < 15);
  assert.ok(Math.abs(bearing(C[0], C[1]) - 90) < 0.5);
  assert.ok(Math.abs(bearing(C[1], C[2]) - 144) < 1);
});

test("legs run from waypoint to waypoint", () => {
  const l = legs(C);
  assert.equal(l.length, 3);
  assert.equal(l[0].label, "1 → 2");
  assert.equal(l[1].label, "2 → 3");
  assert.equal(l[2].label, "3 → 4");
  assert.ok(Math.abs(l[0].metres - 3626) < 15);
  assert.ok(Math.abs(l[0].bearing - 90) < 0.5);
});

test("a gentle bend makes its own leg", () => {
  const l = legs(G);
  assert.deepEqual(l.map((x) => x.label), ["1 → 2", "2 → 3"]);
  assert.equal(l[0].to, 1);
});

test("a point under 10 m from the previous one is dropped, as the watch does", () => {
  const near = [C[0], { lat: C[0].lat, lon: C[0].lon + 5 / 103600 }, ...C.slice(1)];
  assert.deepEqual(roles(near), ["start", "dropped", "waypoint", "waypoint", "finish"]);
  assert.equal(legs(near)[0].from, 0);
  assert.equal(legs(near)[0].to, 2);
});

test("leg labels number the kept waypoints 1 to N, skipping a dropped point", () => {
  const near = [C[0], { lat: C[0].lat, lon: C[0].lon + 5 / 103600 }, ...C.slice(1)];
  const l = legs(near);
  assert.deepEqual(l.map((x) => x.label), ["1 → 2", "2 → 3", "3 → 4"]);
  for (const x of l) assert.doesNotMatch(x.label, /Start|Finish|S|F/);
});

test("over 64 points the watch keeps every other one, so the page does too", () => {
  const zz = Array.from({ length: 90 }, (_, i) => ({ lat: 21.3 + (i % 2) * 50 / 111195, lon: -157.8 + i * 30 / 103600 }));
  const r = roles(zz);
  assert.equal(r[1], "dropped");
  assert.equal(r[3], "dropped");
  assert.equal(r[2], "waypoint");
});

test("no points, one point, two points", () => {
  assert.deepEqual(roles([]), []);
  assert.deepEqual(roles([C[0]]), ["start"]);
  assert.deepEqual(legs([]), []);
  assert.deepEqual(legs([C[0]]), []);
  assert.deepEqual(roles(C.slice(0, 2)), ["start", "finish"]);
});

// The watch measures the 10 m spacing on a flat plane around the first point (Course.mc local()),
// with east-west metres scaled by the cosine of the first point's latitude. Far from the first
// point that differs from the true distance, and the page must agree with the watch.
test("spacing is measured on the watch's plane around the first point", () => {
  const east6m = 6 / (111195 * Math.cos(60 * Math.PI / 180));   // 6 m east at 60 N, in degrees
  const course = pts([[0, 0], [30, 0], [60, 0], [60, east6m], [60, 1]]);
  // on the watch's plane those 6 m are 12 m (cos 0 / cos 60), so it keeps the point
  assert.deepEqual(roles(course), ["start", "waypoint", "waypoint", "waypoint", "finish"]);
});

test("spaced gives the watch's kept indices, at most 64 of them", () => {
  const line = Array.from({ length: 200 }, (_, i) => ({ lat: 21.3, lon: -157.8 + i * 30 / 103600 }));
  assert.equal(spaced(line, Infinity).length, 200);
  const kept = spaced(line);
  assert.ok(kept.length <= 64);
  assert.equal(spaced(line.slice(0, 64)).length, 64);
  assert.equal(spaced(line.slice(0, 66)).length, 34);
  // full, and the finish is 5 m past the last kept point: it takes its place
  const close = [...line.slice(0, 64), { lat: 21.3, lon: line[63].lon + 5 / 103600 }];
  assert.deepEqual(spaced(close).slice(-2), [62, 64]);
  assert.equal(kept[0], 0);
  assert.equal(kept[kept.length - 1], 199);
});

test("simplify of a 30,000-point zigzag finishes quickly", () => {
  const zz = Array.from({ length: 30000 }, (_, i) => ({ lat: 21.3 + (i % 2) * 0.001, lon: -157.8 + i * 0.0001 }));
  const t = performance.now();
  const keep = simplify(zz);
  assert.ok(keep.length > 29000);
  assert.ok(performance.now() - t < 3000, `took ${Math.round(performance.now() - t)} ms`);
});
