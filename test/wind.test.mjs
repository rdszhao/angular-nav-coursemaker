// Wind forecasts (js/wind.js): the arithmetic, the models Auto tries, and the requests.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  fromUV, compass, relative, band, localTime, dayName, hoursOf, windAt, daySummary, autoModels, modelById,
  arrowStep, pxPerDegree, lattice, legSpots, nearest, thin, wrapLon, parsePlace, parseField, parsePacioos,
  placeUrl, fieldUrl, pacioosBoxUrl, createWindData, MAX_ARROWS, MAX_LEG_SPOTS,
} from "../js/wind.js";

const T0 = Date.UTC(2026, 11, 24, 20) / 1000;   // 10:00 on Thu 24 December in Honolulu
const hourly = (n, t0 = T0) => Array.from({ length: n }, (_, i) => t0 + i * 3600);
const series = (n, speed, dir = 60, t0 = T0) => ({ times: hourly(n, t0), speed: Array.from({ length: n }, (_, i) => (typeof speed === "function" ? speed(i) : speed)), dir: Array(n).fill(dir), gust: null });

test("eastward and northward wind become knots and the direction the wind comes from", () => {
  const near = (u, v, dir) => {
    const w = fromUV(u, v);
    assert.ok(Math.abs(w.dir - dir) < 1e-9, `${u},${v} is from ${w.dir}`);
  };
  near(0, -5, 0);      // blowing south: a north wind
  near(-5, 0, 90);     // blowing west: an east wind, the trades
  near(0, 5, 180);
  near(5, 0, 270);
  assert.ok(Math.abs(fromUV(-3, -4).speed - 5 * 1.943844) < 1e-4);
  assert.deepEqual(fromUV(NaN, 1), { speed: null, dir: null });
});

test("compass points, also across north", () => {
  assert.deepEqual([0, 11, 12, 67.5, 348, 349, 360].map(compass), ["N", "N", "NNE", "ENE", "NNW", "N", "N"]);
});

test("the wind on a leg in eight words, also across north", () => {
  const words = [0, 45, 90, 135, 180, 225, 270, 315].map((d) => relative(d, 0));
  assert.deepEqual(words, ["ahead", "ahead right", "right", "behind right", "behind", "behind left", "left", "ahead left"]);
  assert.equal(relative(10, 350), "ahead");
  assert.equal(relative(350, 40), "ahead left");
  assert.equal(relative(60, 240), "behind");
  assert.equal(relative(339, 0), "ahead");
});

test("colour steps follow the rounded number beside the arrow", () => {
  assert.deepEqual([0, 4.4, 4.6, 14.9, 24, 25, 60].map(band), [0, 0, 1, 3, 4, 5, 5]);
});

test("local time is the place's, whatever the phone's", () => {
  assert.deepEqual(localTime(T0, "Pacific/Honolulu"), { day: "2026-12-24", hour: 10, minute: 0 });
  assert.deepEqual(localTime(Date.UTC(2026, 11, 25, 10) / 1000, "Pacific/Honolulu"), { day: "2026-12-25", hour: 0, minute: 0 });
  assert.deepEqual(localTime(T0, "Asia/Kolkata"), { day: "2026-12-25", hour: 1, minute: 30 });
  assert.equal(dayName("2026-12-24"), "Thu 24");
});

test("hours start at the current one and leave out those without a value", () => {
  const s = series(4, (i) => (i === 3 ? null : 10));
  assert.deepEqual(hoursOf(s, "Pacific/Honolulu", T0 + 3600 + 1800).map((h) => h.hour), [11, 12]);
  assert.equal(windAt(s, T0 + 3 * 3600), null);
  assert.equal(windAt(s, T0 + 1), null);
});

test("a day's summary is 06:00 to 18:00, or what is left of the day", () => {
  const s = series(30, (i) => i, 60, T0 - 10 * 3600);   // speed = hour
  const hours = hoursOf(s, "Pacific/Honolulu", T0 - 10 * 3600).filter((h) => h.day === "2026-12-24").map((h) => ({ ...h, series: s }));
  const all = daySummary(hours);
  assert.deepEqual([all.low, all.high], [6, 18]);
  const late = daySummary(hours.filter((h) => h.hour >= 20));
  assert.deepEqual([late.low, late.high], [20, 23]);
  assert.equal(daySummary([]), null);
});

test("a day's average direction works across north, and each hour uses its own model", () => {
  const a = series(1, 10, 350);
  const b = series(2, 20, 10);
  const sum = daySummary([{ t: T0, hour: 10, series: a }, { t: T0 + 3600, hour: 11, series: b }]);
  assert.deepEqual([sum.low, sum.high], [10, 20]);
  assert.equal(compass(sum.dir), "N");
});

test("Auto: the finest model that holds the course and the middle of the map", () => {
  const ids = (...s) => autoModels(s.map(([lat, lon]) => ({ lat, lon }))).map((m) => m.id);
  assert.deepEqual(ids([21.28, -157.84], [21.27, -157.7]), ["wrf_oa", "wrf_mo", "wrf_hi", "best_match"]);
  assert.deepEqual(ids([21.09, -157.31], [21.28, -157.7]), ["wrf_mo", "wrf_hi", "best_match"], "the Ka'iwi Channel leaves the O'ahu grid");
  assert.deepEqual(ids([21.95, -159.35]), ["wrf_hi", "best_match"], "Kaua'i");
  const usa = ["gfs_hrrr", "ncep_nbm_conus", "ecmwf_ifs", "best_match"];
  assert.deepEqual(ids([33.6, -118.4], [37.82, -122.48], [40.8, -124.3]), usa, "California");
  assert.deepEqual(ids([48.5, -123], [47.6, -122.4]), usa, "Puget Sound");
  assert.deepEqual(ids([25.7, -80.1], [41.4, -71.3]), usa, "Miami and Newport");
  assert.deepEqual(ids([58.3, -134.5]), ["best_match"], "Alaska");
  assert.deepEqual(ids([18.5, -66.1]), ["best_match"], "Puerto Rico");
  assert.deepEqual(ids([50.75, -1.4]), ["best_match"]);
  assert.deepEqual(ids([33.6, -118.4], [31, -135]), ["best_match"], "a course far out to sea");
  assert.deepEqual(ids([21.28, -157.84], [33.6, -118.4]), ["best_match"], "the map is far from the course");
});

test("arrows are never closer than the model's grid, nor crowded on screen", () => {
  const ecmwf = modelById("ecmwf_ifs");
  assert.ok(arrowStep(16, ecmwf).lon >= 0.08 * 0.9 && arrowStep(16, ecmwf).lat >= 0.07 * 0.85);
  for (const lat of [0, 37, 60]) {
    for (const z of [5, 9, 12, 15]) {
      const s = arrowStep(z, modelById("gfs_hrrr"), lat);
      assert.ok(s.lon * pxPerDegree(z) >= 56 && (s.lat * pxPerDegree(z)) / Math.cos((lat * Math.PI) / 180) >= 56);
    }
  }
  assert.deepEqual(arrowStep(12, modelById("ncep_nbm_conus"), 37.8), { lat: 0.02, lon: 0.03 }, "every NBM cell in San Francisco Bay");
});

test("the lattice stays put when the map moves, and stays small", () => {
  const a = lattice({ south: 21.2, north: 21.4, west: -157.9, east: -157.7 }, { lat: 0.04, lon: 0.04 });
  const b = lattice({ south: 21.22, north: 21.42, west: -157.88, east: -157.68 }, { lat: 0.04, lon: 0.04 });
  const keys = new Set(a.map((s) => `${s.lat},${s.lon}`));
  assert.ok(b.filter((s) => keys.has(`${s.lat},${s.lon}`)).length >= 12);
  assert.ok(lattice({ south: -80, north: 80, west: -400, east: 400 }, { lat: 0.02, lon: 0.03 }).length <= MAX_ARROWS);
  assert.equal(lattice({ south: 21.281, north: 21.284, west: -157.8, east: -157.79 }, { lat: 0.08, lon: 0.08 }).length, 1, "zoomed in past the grid: one position");
  assert.ok(lattice({ south: 0, north: 1, west: 179.5, east: 180.5 }, { lat: 0.32, lon: 0.32 }).every((s) => s.lon >= -180 && s.lon <= 180));
  assert.equal(wrapLon(-202.2).toFixed(1), "157.8");
});

test("legs share positions, and a long course asks for a limited number", () => {
  assert.equal(legSpots([{ lat: 21.281, lon: -157.8 }, { lat: 21.282, lon: -157.801 }]).length, 1);
  const many = legSpots(Array.from({ length: 499 }, (_, i) => ({ lat: 21 + i * 0.02, lon: -157 })));
  assert.equal(many.length, MAX_LEG_SPOTS);
  assert.equal(many.at(-1).lat, 30.96);
});

test("two positions with the same grid point draw one arrow", () => {
  const p = (lat, lon) => ({ lat, lon, qlat: lat, qlon: lon });
  assert.equal(thin([p(21.3, -157.6), p(21.3, -157.6), p(21.4, -157.6)], 12).length, 2);
  assert.equal(nearest([p(21.3, -157.6), p(21.4, -157.6)], 21.39, -157.6).lat, 21.4);
  assert.equal(nearest([p(0, 179.9), p(0, 170)], 0, -179.9).lon, 179.9, "across the date line");
  assert.equal(nearest([], 0, 0), null);
});

// ---------------------------------------------------------------- answers

const om = (ids, n = 3, extra = {}) => ({
  latitude: 21.3, longitude: -157.6, timezone: "Pacific/Honolulu",
  hourly: { time: hourly(n), ...Object.fromEntries(ids.flatMap((id) => [[`wind_speed_10m_${id}`, Array(n).fill(12)], [`wind_direction_10m_${id}`, Array(n).fill(60)], [`wind_gusts_10m_${id}`, Array(n).fill(18)]])) }, ...extra,
});

test("the place's answer: models without data there are left out", () => {
  const j = om(["best_match", "ecmwf_ifs"]);
  j.hourly.wind_speed_10m_gfs_hrrr = [null, null, null];
  j.hourly.wind_direction_10m_gfs_hrrr = [null, null, null];
  const p = parsePlace(j);
  assert.equal(p.tz, "Pacific/Honolulu");
  assert.deepEqual([...p.series.keys()], ["best_match", "ecmwf_ifs"]);
  assert.throws(() => parsePlace({ error: true, reason: "x" }));
});

test("a day at many places: a place outside the model gets nothing, not another model's wind", () => {
  // Open-Meteo drops the model names from the keys when only one model is left
  const outside = om([]);
  Object.assign(outside.hourly, { wind_speed_10m: [30, 30, 30], wind_direction_10m: [1, 1, 1], wind_gusts_10m: [40, 40, 40] });
  const spots = [{ lat: 33.6, lon: -118.4 }, { lat: 21.3, lon: -157.6 }];
  const got = parseField([om(["gfs_hrrr", "ecmwf_ifs"]), outside], modelById("gfs_hrrr"), spots);
  assert.equal(got[0].speed[0], 12);
  assert.equal(got[0].qlat, 33.6);
  assert.equal(got[1], null);
  assert.throws(() => parseField([om(["gfs_hrrr"])], modelById("gfs_hrrr"), spots));
});

test("PacIOOS rows become samples; a missing value is null; an error page is refused", () => {
  const s = parsePacioos("2026-12-24T20:00:00Z,21.3,-157.6,-5.0,0.0\n2026-12-24T20:00:00Z,21.315,-157.6,NaN,NaN\n2026-12-24T21:00:00Z,21.3,-157.6,0.0,-5.0\n");
  assert.equal(s.length, 2);
  assert.deepEqual(s[0].times, [T0, T0 + 3600]);
  assert.deepEqual(s[0].dir, [90, 0]);
  assert.equal(s[1].speed[0], null);
  assert.throws(() => parsePacioos("Error {\n    code=404;\n}"));
  assert.throws(() => parsePacioos(""));
});

test("requests hold rounded positions, the model, the day, and nothing else about the user", () => {
  const spots = [{ lat: 33.6, lon: -118.4 }];
  assert.match(placeUrl({ lat: 21.27654, lon: -157.77123 }), /latitude=21\.28&longitude=-157\.77&.*timezone=auto.*models=gfs_hrrr,/);
  assert.match(fieldUrl(modelById("gfs_hrrr"), "2026-12-25", "America/Los_Angeles", spots), /timezone=America%2FLos_Angeles&start_date=2026-12-25&end_date=2026-12-25&models=gfs_hrrr,ecmwf_ifs$/);
  assert.match(pacioosBoxUrl(modelById("wrf_oa"), [21.1, -157.9, 21.4, -157.6], { lat: 2, lon: 3 }, T0, T0 + 3600),
    /wrf_oa\.csv0\?Uwind%5B\(2026-12-24T20:00:00Z\):\(2026-12-24T21:00:00Z\)%5D%5B\(21\.100\):2:\(21\.400\)%5D%5B\(-157\.900\):3:\(-157\.600\)%5D,Vwind/);
});

// ---------------------------------------------------------------- createWindData

const answer = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => body });
const many = (url) => {
  const n = new URL(url).searchParams.get("latitude").split(",");
  const lon = new URL(url).searchParams.get("longitude").split(",");
  return n.map((lat, i) => om(["gfs_hrrr", "ecmwf_ifs"], 24, { latitude: Number(lat), longitude: Number(lon[i]) }));
};
const LA = { model: modelById("gfs_hrrr"), day: "2026-12-24", tz: "America/Los_Angeles", hours: [], zoom: 11, mids: [] };

test("a moved map asks only for the new positions; the same view asks for nothing", async () => {
  const urls = [];
  const d = createWindData({ fetch: async (u) => { urls.push(u); return answer(many(u)); } });
  const bounds = { south: 33.5, north: 33.8, west: -118.6, east: -118.3 };
  const a = await d.field({ ...LA, bounds });
  assert.ok(a.view.length > 4);
  await d.field({ ...LA, bounds });
  assert.equal(urls.length, 1);
  await d.field({ ...LA, bounds: { ...bounds, north: 33.9 } });
  assert.equal(urls.length, 2);
  const asked = (u) => new URL(u).searchParams.get("latitude").split(",").length;
  assert.ok(asked(urls[1]) < asked(urls[0]));
});

test("PacIOOS not answering leaves the other models", async () => {
  const d = createWindData({ fetch: async (u) => (u.includes("pacioos") ? answer("no", 500) : answer(om(["best_match", "ecmwf_ifs"]))) });
  const p = await d.place({ lat: 21.27, lon: -157.8 });
  assert.deepEqual([...p.failed], ["wrf_oa", "wrf_mo", "wrf_hi"]);
  assert.ok(p.series.has("best_match"));
});

test("failures say what went wrong, and a cancelled request is an AbortError", async () => {
  const at = { lat: 33.6, lon: -118.4 };
  const kind = (o) => createWindData(o).place(at).then(() => "ok", (e) => e.kind);
  assert.equal(await kind({ fetch: async () => answer({}, 429) }), "busy");
  assert.equal(await kind({ fetch: async () => answer({}, 500) }), "error");
  assert.equal(await kind({ fetch: async () => { throw new TypeError("x"); }, online: () => false }), "offline");
  const hang = (u, { signal }) => new Promise((_, no) => signal.addEventListener("abort", () => no(new Error("stopped"))));
  assert.equal(await kind({ fetch: hang, setTimeout: (f) => setImmediate(f), clearTimeout: clearImmediate }), "error", "no answer in time");
  const ctl = new AbortController();
  const p = createWindData({ fetch: hang }).place(at, ctl.signal);
  ctl.abort();
  await assert.rejects(p, { name: "AbortError" });
});

test("a PacIOOS area is rounded to 2 decimals too", async () => {
  const urls = [];
  const d = createWindData({ fetch: async (u) => { urls.push(u); return answer("2026-12-24T20:00:00Z,21.3,-157.6,-5.0,0.0\n"); } });
  await d.field({ model: modelById("wrf_oa"), day: "2026-12-24", tz: "Pacific/Honolulu", hours: [{ t: T0 }], zoom: 12,
    bounds: { south: 21.23456, north: 21.34567, west: -157.87654, east: -157.76543 }, mids: [{ lat: 21.27654, lon: -157.81234 }] });
  assert.equal(urls.length, 2);
  for (const u of urls) for (const [x] of decodeURIComponent(u).matchAll(/-?\d+\.\d{3}(?=\))/g)) assert.match(x, /0$/, u);
});

test("a PacIOOS request for a whole channel is thinned, never the whole grid", async () => {
  const urls = [];
  const d = createWindData({ fetch: async (u) => { urls.push(u); return answer("2026-12-24T20:00:00Z,21.3,-157.6,-5.0,0.0\n"); } });
  await d.field({ model: modelById("wrf_mo"), day: "2026-12-24", tz: "Pacific/Honolulu", hours: [{ t: T0 }, { t: T0 + 3600 }], zoom: 9,
    bounds: { south: 20, north: 22, west: -160, east: -155 }, mids: [{ lat: 20.5, lon: -156 }, { lat: 21.8, lon: -159 }] });
  assert.equal(urls.length, 2);
  for (const u of urls) assert.ok(Number(/\):(\d+):\(/.exec(decodeURIComponent(u).split("][")[1])[1]) >= 4, u);
});
