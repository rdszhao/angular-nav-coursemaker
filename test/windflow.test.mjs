// The moving lines of the wind (js/windflow.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { blend, createLines, createWindFlow, COLOURS } from "../js/windflow.js";

const close = (a, b, d = 0.01) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);
const grid = (f, gap = 60, w = 300, h = 300) => {
  const out = [];
  for (let x = 0; x <= w; x += gap) for (let y = 0; y <= h; y += gap) out.push({ x, y, ...f(x, y) });
  return out;
};

test("the colours are the arrows' colours", () => {
  const css = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.deepEqual(COLOURS, [0, 1, 2, 3, 4, 5].map((b) => new RegExp(`\\.w${b} \\{ --w: (#\\w+)`).exec(css)[1]));
});

test("wind from the north goes down the screen, from the west to the right", () => {
  for (const [dir, u, v] of [[0, 0, 10], [270, 10, 0], [180, 0, -10], [90, -10, 0]]) {
    const w = blend(grid(() => ({ speed: 10, dir })), 300, 300)(150, 140);
    close(w.u, u);
    close(w.v, v);
  }
});

test("between two winds is a mix, near each it is that wind, and north does not average to south", () => {
  const at = blend(grid((x) => ({ speed: x < 150 ? 5 : 15, dir: 270 })), 300, 300);
  close(at(10, 150).u, 5, 0.6);
  close(at(290, 150).u, 15, 0.6);
  assert.ok(at(150, 150).u > 6 && at(150, 150).u < 14);
  const north = blend(grid((x) => ({ speed: 10, dir: x % 120 ? 350 : 10 })), 300, 300)(150, 150);
  assert.ok(north.v > 9);
});

test("no wind is made up far from the samples or off the map", () => {
  const at = blend(grid(() => ({ speed: 10, dir: 0 }), 40, 120, 120), 600, 300);
  assert.ok(at(60, 60));
  assert.equal(at(400, 60), null);
  assert.equal(at(-1, 60), null);
  assert.equal(at(NaN, 60), null);
  assert.equal(blend([], 300, 300)(10, 10), null);
});

test("one sample, also when it came back several times, is the wind of the whole map", () => {
  const s = { x: 40, y: 500, speed: 12, dir: 270 };
  const at = blend([s, { ...s }], 300, 300);
  close(at(290, 5).u, 12);
});

test("lines go with the wind, longer in more wind, stand in a calm, and stay on the map", () => {
  const run = (kn) => {
    const lines = createLines();
    const at = blend(grid(() => ({ speed: kn, dir: 270 })), 300, 300);
    for (let i = 0; i < 90; i++) lines.step(at, 300, 300, 1 / 30);
    return lines.all;
  };
  const longest = (ls) => Math.max(...ls.map(({ way }) => way.at(-2) - way[0]));
  const ten = run(10);
  assert.ok(ten.length > 50);
  for (const { way } of ten) {
    assert.ok(way.at(-2) >= way[0]);
    close(way.at(-1), way[1]);
    assert.ok(way.at(-2) <= 302);
  }
  close(longest(ten), 32, 2);
  close(longest(run(20)), 64, 3);
  assert.equal(longest(run(0)), 0);
  assert.deepEqual([...new Set(ten.map((l) => l.band))].filter((b) => b !== 2 && b !== 0), []);
});

// a map 300 by 200 whose pixels are 1000 a degree
function onMap({ still, canvas = true } = {}) {
  const on = {};
  const calls = { strokes: 0, clears: 0, frames: [], cancelled: [] };
  const ctx = new Proxy({}, { get: (o, k) => (k in o ? o[k] : (...a) => { if (k === "stroke") calls.strokes++; if (k === "clearRect") calls.clears++; return a; }), set: (o, k, v) => { o[k] = v; return true; } });
  const el = { style: {}, setAttribute() {}, getContext: () => (canvas ? ctx : null) };
  const map = {
    at: [37, 179.9], zoom: 12, pane: null,
    on(type, fn) { (on[type] ||= []).push(fn); },
    fire(type) { (on[type] || []).forEach((f) => f()); },
    createPane() { return (map.pane = { style: {}, children: [], appendChild(c) { this.children.push(c); } }); },
    getSize: () => ({ x: 300, y: 200 }),
    getZoom: () => map.zoom,
    getCenter: () => ({ lat: map.at[0], lng: map.at[1] }),
    containerPointToLayerPoint: () => ({ x: 0, y: 0 }),
    containerPointToLatLng: () => ({ lat: map.at[0] + 0.1, lng: map.at[1] - 0.15 }),
    project: (ll) => ({ x: ll.lng * 1000, y: -ll.lat * 1000 }),
    latLngToContainerPoint: ([lat, lon]) => { calls.lon = lon; return { x: (lon - map.at[1]) * 1000 + 150, y: (map.at[0] - lat) * 1000 + 100 }; },
  };
  const L = { DomUtil: { create: () => el, setPosition() {} } };
  const flow = createWindFlow({ map, L, still, frame: (fn) => calls.frames.push(fn), cancel: (id) => calls.cancelled.push(id) });
  let t = 1000;
  const run = (n) => { for (let i = 0; i < n; i++) calls.frames.at(-1)(t += 33); };
  return { map, flow, calls, run };
}
const HERE = [{ lat: 37, lon: 179.9, speed: 12, dir: 270 }, { lat: 37, lon: -179.98, speed: 12, dir: 270 }];

test("nothing runs before the first forecast, nor after the wind is off", () => {
  const { map, flow, calls, run } = onMap();
  map.fire("moveend");
  map.fire("resize");
  assert.equal(calls.frames.length, 0);
  flow.show(HERE);
  run(10);
  assert.ok(calls.strokes > 0);
  assert.ok(calls.lon > 180, "a sample past 180 degrees is on the copy of the world shown");
  flow.show(HERE);
  assert.equal(calls.cancelled.length, 0, "another hour goes on with the same lines");
  const n = calls.frames.length;
  flow.clear();
  assert.deepEqual(calls.cancelled, [n]);
  map.fire("moveend");
  assert.equal(calls.frames.length, n);
});

test("no lines while the map zooms, then lines again", () => {
  const { map, flow, calls, run } = onMap();
  flow.show(HERE);
  run(10);
  map.fire("zoomstart");
  const n = calls.strokes;
  run(5);
  assert.equal(calls.strokes, n);
  map.zoom = 13;
  map.fire("moveend");
  run(5);
  assert.ok(calls.strokes > n);
});

test("less motion wanted, or no canvas: no lines and no errors", () => {
  for (const o of [{ still: { matches: true } }, { canvas: false }]) {
    const { map, flow, calls } = onMap(o);
    flow.show(HERE);
    map.fire("moveend");
    flow.clear();
    assert.equal(calls.frames.length, 0);
  }
});
