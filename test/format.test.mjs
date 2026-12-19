import { test } from "node:test";
import assert from "node:assert/strict";
import { toWatch, fromWatch, parseGpx, reduceImport, importGpx, review, SETTING_LIMIT, MAX_IMPORT, snap, watchProblem } from "../js/format.js";

const pts = (list) => list.map(([lat, lon]) => ({ lat, lon }));
const C = pts([[21.285, -157.84], [21.285, -157.805], [21.24, -157.77], [21.28, -157.73]]);

const gpxWithWptAndRtept = `<?xml version="1.0"?>
<gpx version="1.1"><wpt lat="21.1" lon="-157.1"><name>a</name></wpt><wpt lat="21.2" lon="-157.2"/>
<rte><rtept lat="21.3" lon="-157.3"></rtept><rtept lat="21.4" lon="-157.4"/><rtept lat="21.5" lon="-157.5"/></rte></gpx>`;
const gpxTrkOnly = `<gpx><trk><trkseg>
<trkpt lat="21.30" lon="-157.80"><ele>0</ele></trkpt><trkpt lat="21.31" lon="-157.80"/>
<trkpt lat="21.32" lon="-157.80"/><trkpt lat="21.33" lon="-157.80"/></trkseg></trk></gpx>`;

// n points along a straight line going east, about 1 m apart.
const denseLine = (n) => Array.from({ length: n }, (_, i) => ({ lat: 21.3, lon: -157.8 + i * 0.00001 }));
// n points going east, then n points going north from the corner.
const denseL = (n) => [...denseLine(n), ...Array.from({ length: n }, (_, i) => ({ lat: 21.3 + (i + 1) * 0.00001, lon: -157.8 + (n - 1) * 0.00001 }))];

test("watch string has 5 decimals and no spaces", () => {
  assert.equal(toWatch([{ lat: 21.285, lon: -157.84 }, { lat: 21.28501234, lon: -157.805 }]), "21.28500,-157.84000;21.28501,-157.80500");
});

test("watch string round trip", () => {
  assert.deepEqual(fromWatch(toWatch(C)), C);
});

test("reading a watch string skips junk and incomplete pairs", () => {
  assert.deepEqual(fromWatch(" 21.1, -157.1 ;\n21.2,-157.2; 21.3 ;abc"), pts([[21.1, -157.1], [21.2, -157.2]]));
});

test("gpx prefers route points, which are not a recorded track", () => {
  assert.deepEqual(parseGpx(gpxWithWptAndRtept), { points: pts([[21.3, -157.3], [21.4, -157.4], [21.5, -157.5]]), isTrack: false });
});

test("gpx falls back to track points, marked as a recorded track", () => {
  const g = parseGpx(gpxTrkOnly);
  assert.equal(g.points.length, 4);
  assert.equal(g.isTrack, true);
});

test("gpx falls back to waypoints", () => {
  assert.deepEqual(parseGpx(`<gpx><wpt lat="1" lon="2"/><wpt lat="3" lon="4"/></gpx>`), { points: pts([[1, 2], [3, 4]]), isTrack: false });
});

test("gpx with single quotes and lon before lat", () => {
  assert.deepEqual(parseGpx(`<trkpt lon='-157.8' lat='21.3'/>`).points, pts([[21.3, -157.8]]));
});

test("gpx with no points gives an empty list", () => {
  assert.deepEqual(parseGpx("<gpx></gpx>"), { points: [], isTrack: false });
});

test("import of a dense straight track keeps 2 points", () => {
  assert.equal(reduceImport(denseLine(1000)).length, 2);
});

test("import of a dense track with one corner keeps 3", () => {
  const r = reduceImport(denseL(1000));
  assert.equal(r.length, 3);
  assert.ok(toWatch(r).length < SETTING_LIMIT);
});

test("setting limit is 16000", () => {
  assert.equal(SETTING_LIMIT, 16000);
});

test("gpx skips a point at exactly 0,0 (written before a GPS fix)", () => {
  assert.deepEqual(parseGpx(`<trkpt lat="0" lon="0"/><trkpt lat="21.3" lon="-157.8"/><trkpt lat="21.4" lon="-157.8"/>`).points, pts([[21.3, -157.8], [21.4, -157.8]]));
});

test("snap rounds to the 5 decimals the watch reads", () => {
  assert.deepEqual(snap({ lat: 21.123456789, lon: -157.000004 }), { lat: 21.12346, lon: -157 });
});

test("snapped points survive the trip through the watch text unchanged", () => {
  const raw = [{ lat: 21.2850049, lon: -157.8400051 }, { lat: 21.28500001, lon: -157.80500999 }];
  const snapped = raw.map(snap);
  assert.deepEqual(fromWatch(toWatch(snapped)), snapped);
});

test("watchProblem: a good course has none", () => {
  assert.equal(watchProblem(C), null);
});

test("watchProblem: fewer than 2 points", () => {
  assert.equal(watchProblem([]), "Add at least 2 points.");
  assert.equal(watchProblem([C[0]]), "Add at least 2 points.");
});

test("watchProblem: all points within 1 m, which the watch rejects", () => {
  const p = C[0];
  assert.match(watchProblem([p, { lat: p.lat + 0.000005, lon: p.lon }]), /too close together/);
});

test("watchProblem: over the setting limit", () => {
  const long = Array.from({ length: 900 }, (_, i) => ({ lat: 21.3 + (i % 2) * 0.0005, lon: -157.9 + i * 0.0003 }));
  assert.match(watchProblem(long), /^Too long for the watch setting \(17,999 of 16,000 characters\)/);
});

// ---------------------------------------------------------------- malformed and odd GPX

const two = `<rtept lat="21.3" lon="-157.8"/><rtept lat="21.4" lon="-157.8"/>`;
const twoPts = pts([[21.3, -157.8], [21.4, -157.8]]);

test("gpx: an empty lat or lon is not read as 0", () => {
  assert.deepEqual(parseGpx(`<rtept lat="" lon="5"/><rtept lat="3" lon=" "/>${two}`).points, twoPts);
});

test("gpx: lat inside another attribute's name is not the lat attribute", () => {
  assert.deepEqual(parseGpx(`<rtept data-lat="9" xlat="8" lat="21.3" lon="-157.8"/>`).points, pts([[21.3, -157.8]]));
});

test("gpx: a '>' inside another attribute does not end the tag early", () => {
  assert.deepEqual(parseGpx(`<rtept name="a>b" lat="21.3" lon="-157.8"/>`).points, pts([[21.3, -157.8]]));
});

test("gpx: unquoted values and spaces around '=' are read", () => {
  assert.deepEqual(parseGpx(`<rtept lat=21.3 lon = -157.8/><rtept\r\n\tlat = "21.4"\r\n\tlon='-157.8'>`).points, twoPts);
});

test("gpx: hex, exponents and words are not numbers", () => {
  assert.deepEqual(parseGpx(`<rtept lat="0x10" lon="5"/><rtept lat="1e1" lon="5"/><rtept lat="NaN" lon="5"/><rtept lat="Infinity" lon="5"/>${two}`).points, twoPts);
});

test("gpx: lat without lon, and lat out of range, are skipped", () => {
  assert.deepEqual(parseGpx(`<rtept lat="21.3"/><rtept lon="-157.8"/><rtept lat="91" lon="0"/><rtept lat="1" lon="181"/>${two}`).points, twoPts);
});

test("gpx: a UTF-8 byte order mark and CRLF line ends", () => {
  assert.deepEqual(parseGpx(`﻿<?xml version="1.0"?>\r\n<gpx>\r\n<rte>\r\n${two.replace("/><", "/>\r\n<")}\r\n</rte></gpx>`).points, twoPts);
});

test("gpx: points in comments and CDATA are not read", () => {
  assert.deepEqual(parseGpx(`<!-- <rtept lat="1" lon="1"/> -->${two}<![CDATA[<rtept lat="2" lon="2"/>]]>`).points, twoPts);
});

test("gpx: namespace-prefixed elements are read", () => {
  assert.deepEqual(parseGpx(`<g:gpx><g:rte><g:rtept lat="21.3" lon="-157.8"/><g:rtept lat="21.4" lon="-157.8"/></g:rte></g:gpx>`).points, twoPts);
});

test("gpx: a tag whose name only starts with a point tag is not a point", () => {
  assert.deepEqual(parseGpx(`<wptx lat="1" lon="1"/><trkptExtension lat="2" lon="2"/>${two}`).points, twoPts);
});

test("gpx: a file cut off inside a tag keeps the points before it", () => {
  assert.deepEqual(parseGpx(`${two}<rtept lat="21.5" lo`).points, twoPts);
});

test("gpx: bytes read the same as text", () => {
  assert.deepEqual(parseGpx(new TextEncoder().encode(gpxWithWptAndRtept)), parseGpx(gpxWithWptAndRtept));
});

// ---------------------------------------------------------------- import

const utf16 = (s, le) => {
  const b = new Uint8Array(2 + s.length * 2);
  b[0] = le ? 0xff : 0xfe; b[1] = le ? 0xfe : 0xff;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    b[2 + 2 * i + (le ? 0 : 1)] = c & 0xff;
    b[2 + 2 * i + (le ? 1 : 0)] = c >> 8;
  }
  return b;
};

test("import: a UTF-16 file is read", () => {
  assert.deepEqual(importGpx(utf16(two, true)).points, twoPts);
  assert.deepEqual(importGpx(utf16(two, false)).points, twoPts);
});

test("import: route points all count", () => {
  const r = importGpx(new TextEncoder().encode(gpxWithWptAndRtept));
  assert.deepEqual(r.points, pts([[21.3, -157.3], [21.4, -157.4], [21.5, -157.5]]));
  assert.equal(r.isTrack, false);
  assert.equal(r.thinned, false);
});

test("import: a recorded track is reduced to its corners", () => {
  const xml = `<gpx><trk><trkseg>${denseL(1000).map((p) => `<trkpt lat="${p.lat}" lon="${p.lon}"><ele>1</ele></trkpt>`).join("\n")}</trkseg></trk></gpx>`;
  const r = importGpx(new TextEncoder().encode(xml));
  assert.equal(r.isTrack, true);
  assert.equal(r.found, 2000);
  assert.deepEqual(r.points, reduceImport(parseGpx(xml).points));
  assert.equal(r.points.length, 3);
});

test("import: more route points than the watch can take are cut to the watch's waypoints", () => {
  const many = Array.from({ length: 5000 }, (_, i) => [21.3 + (i % 2) * 0.0005, -157.9 + i * 0.0003]);
  const r = importGpx(new TextEncoder().encode(many.map(([a, b]) => `<rtept lat="${a}" lon="${b}"/>`).join("")));
  assert.equal(r.found, 5000);
  assert.equal(r.thinned, true);
  assert.ok(r.points.length <= MAX_IMPORT, `${r.points.length} points`);
  assert.deepEqual(r.points[0], pts([many[0]])[0]);
  assert.deepEqual(r.points[r.points.length - 1], pts([many[4999]])[0]);
});

test("import: a 300,000-point recorded track is quick and comes out small", () => {
  const parts = [];
  for (let i = 0; i < 300000; i++) {
    const lat = 21.3 + Math.sin(i / 500) * 0.05;
    parts.push(`<trkpt lat="${lat.toFixed(7)}" lon="${(-157.8 + i * 0.00002).toFixed(7)}"><ele>1.2</ele><time>2026-01-01T00:00:00Z</time></trkpt>\n`);
  }
  const bytes = new TextEncoder().encode(`<gpx><trk><trkseg>${parts.join("")}</trkseg></trk></gpx>`);
  const t = performance.now();
  const r = importGpx(bytes);
  const ms = performance.now() - t;
  assert.equal(r.found, 300000);
  assert.ok(r.points.length >= 2 && r.points.length <= MAX_IMPORT);
  assert.ok(ms < 3000, `took ${Math.round(ms)} ms`);
});

test("import: a zigzag track of 100,000 corners does not hang", () => {
  const parts = [];
  for (let i = 0; i < 100000; i++) parts.push(`<trkpt lat="${21.3 + (i % 2) * 0.001}" lon="${-157.8 + i * 0.0001}"/>`);
  const t = performance.now();
  const r = importGpx(new TextEncoder().encode(parts.join("")));
  assert.ok(performance.now() - t < 5000, `took ${Math.round(performance.now() - t)} ms`);
  assert.ok(r.points.length <= MAX_IMPORT);
  assert.equal(r.thinned, true);
});

test("import: nothing usable gives no points", () => {
  assert.deepEqual(importGpx(new TextEncoder().encode("not a gpx file")).points, []);
  assert.deepEqual(importGpx(new Uint8Array(0)).points, []);
});

test("reduceImport: a last point within 1 m of the previous kept one is not added twice", () => {
  const a = { lat: 21.3, lon: -157.8 };
  const b = { lat: 21.4, lon: -157.8 };
  const r = reduceImport([a, b, { lat: 21.4 + 0.000005, lon: -157.8 }]);
  assert.deepEqual(r, [a, b]);
});

// ---------------------------------------------------------------- review

test("review: one pass gives roles, legs, the problem and the text length", () => {
  const r = review(C);
  assert.deepEqual(r.roles, ["start", "waypoint", "waypoint", "finish"]);
  assert.equal(r.legs.length, 3);
  assert.equal(r.problem, null);
  assert.equal(r.chars, toWatch(C).length);
  assert.equal(r.waypoints, 4);
  assert.equal(r.watchThins, false);
});

test("review: over 99 waypoints, the watch thins the course (a note, not a problem)", () => {
  const line = (n) => Array.from({ length: n }, (_, i) => ({ lat: 21.3, lon: -157.8 + i * 30 / 103600 }));
  assert.equal(review(line(98)).watchThins, false);
  const r = review(line(200));
  assert.equal(r.watchThins, true);
  assert.equal(r.problem, null);
  assert.equal(r.unlimited, 200);
  assert.ok(r.waypoints <= 99);
});

test("review: problems match watchProblem", () => {
  for (const p of [[], [C[0]], [C[0], { lat: C[0].lat + 0.000005, lon: C[0].lon }], C]) {
    assert.equal(review(p).problem, watchProblem(p));
  }
});
