// Wind forecasts: the models, the requests to Open-Meteo and PacIOOS, and the arithmetic. No page
// code here; js/windlayer.js draws. Speeds are knots, directions are degrees the wind comes FROM.
//
// A series is {times, speed, dir, gust}: hourly arrays, times in unix seconds, null where the model
// has no value (gust is null for models without gusts). A sample is a series at a real grid point:
// {lat, lon, qlat, qlon, ...series}, where qlat and qlon are the position asked for.

export const OPEN_METEO = "https://api.open-meteo.com/v1/forecast";
export const PACIOOS = "https://pae-paha.pacioos.hawaii.edu/erddap/griddap";
export const HAWAII_TZ = "Pacific/Honolulu";

// box is [south, west, north, east]. Open-Meteo says itself where its models have data.
export const MODELS = [
  { id: "wrf_oa", source: "pacioos", name: "PacIOOS O\u2019ahu", km: 1.7, dLat: 0.015, dLon: 0.015, box: [21.06, -158.575, 21.915, -157.45] },
  { id: "wrf_mo", source: "pacioos", name: "PacIOOS Maui to O\u2019ahu", km: 2, dLat: 0.018, dLon: 0.02, box: [20.2, -159.12, 21.892, -155.64] },
  { id: "wrf_hi", source: "pacioos", name: "PacIOOS Hawaii", km: 6, dLat: 0.055, dLon: 0.06, box: [16.755, -164.47, 24.29, -151.75] },
  { id: "gfs_hrrr", source: "open-meteo", name: "HRRR", km: 3, dLon: 0.03 },
  { id: "ncep_rrfs_conus", source: "open-meteo", name: "RRFS", km: 3, dLon: 0.03 },
  { id: "ncep_nbm_conus", source: "open-meteo", name: "NBM", km: 2.5, dLon: 0.025 },
  { id: "best_match", source: "open-meteo", name: "Best local model", km: null, dLon: 0.02 },
  { id: "ecmwf_ifs", source: "open-meteo", name: "ECMWF", km: 9, dLon: 0.08 },
  { id: "gfs_global", source: "open-meteo", name: "GFS", km: 13, dLon: 0.12 },
  { id: "icon_global", source: "open-meteo", name: "ICON", km: 13, dLon: 0.12 },
];
const BY_ID = new Map(MODELS.map((m) => [m.id, m]));
export const modelById = (id) => BY_ID.get(id) || null;

export const MAX_ARROWS = 60;     // positions asked for on one screen
export const MAX_LEG_SPOTS = 40;  // and for the legs: Open-Meteo counts each position as a call
const MAX_BOX_POINTS = 1000;      // grid points in one PacIOOS request
const ARROW_PX = 76;              // arrows are at least about this far apart
const TIMEOUT_MS = 20000;
const PACIOOS_LOOK_MS = 10000;    // Auto does not wait longer than this to learn if PacIOOS answers
const PLACE_MS = 30 * 60 * 1000;  // forecasts are read again after this long
const MPS_TO_KN = 3600 / 1852;
const VARS = ["wind_speed_10m", "wind_direction_10m", "wind_gusts_10m"];

// ---------------------------------------------------------------- arithmetic

const mod = (a, n) => ((a % n) + n) % n;
export const wrapLon = (lon) => (lon >= -180 && lon <= 180 ? lon : mod(lon + 180, 360) - 180);

// Eastward and northward wind in m/s to knots and the direction it comes from.
export function fromUV(u, v) {
  if (!Number.isFinite(u) || !Number.isFinite(v)) return { speed: null, dir: null };
  return { speed: Math.hypot(u, v) * MPS_TO_KN, dir: mod((Math.atan2(-u, -v) * 180) / Math.PI, 360) };
}

const POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const compass = (deg) => POINTS[mod(Math.round(deg / 22.5), 16)];

const SIDES = ["ahead", "ahead right", "right", "behind right", "behind", "behind left", "left", "ahead left"];
// Where the wind comes from for someone going along bearing.
export const relative = (from, bearing) => SIDES[mod(Math.round(mod(from - bearing, 360) / 45), 8)];

// The colour step of a speed: 0 to 5, for under 5, 10, 15, 20, 25 kn and over.
export const band = (kn) => Math.min(5, Math.floor(Math.max(0, Math.round(kn)) / 5));

export const inBox = (box, lat, lon) => lat >= box[0] && lat <= box[2] && lon >= box[1] && lon <= box[3];

// ---------------------------------------------------------------- local time

const formatters = new Map();
function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    }));
  }
  return formatters.get(tz);
}

// {day: "2026-12-24", hour: 10, minute: 0} at the place, whatever the phone's own time zone is.
export function localTime(t, tz) {
  const p = {};
  for (const { type, value } of formatter(tz).formatToParts(new Date(t * 1000))) p[type] = value;
  return { day: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour), minute: Number(p.minute) };
}

export function dayName(day) {
  const d = new Date(`${day}T12:00:00Z`);
  return `${d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" })} ${d.getUTCDate()}`;
}

// The hours a series covers from the current one on: [{t, day, hour, minute}].
export function hoursOf(series, tz, now) {
  const out = [];
  series.times.forEach((t, i) => {
    if (t > now - 3600 && series.speed[i] !== null && series.dir[i] !== null) out.push({ t, ...localTime(t, tz) });
  });
  return out;
}

// The wind at one hour, or null.
export function windAt(series, t) {
  const i = series.times.indexOf(t);
  if (i < 0 || series.speed[i] === null || series.dir[i] === null) return null;
  return { speed: series.speed[i], dir: series.dir[i], gust: series.gust?.[i] ?? null };
}

// One day in a few numbers: lowest and highest speed and the average direction between 06:00 and
// 18:00, or over the hours that are left when that part of the day is over. Each hour brings the
// series it is shown from, so the summary holds what the hour slider will show.
export function daySummary(hours) {
  const paddling = hours.filter((h) => h.hour >= 6 && h.hour <= 18);
  const winds = (paddling.length ? paddling : hours).map((h) => windAt(h.series, h.t)).filter(Boolean);
  if (!winds.length) return null;
  let x = 0;
  let y = 0;
  for (const w of winds) {
    x += w.speed * Math.sin((w.dir * Math.PI) / 180);
    y += w.speed * Math.cos((w.dir * Math.PI) / 180);
  }
  const speeds = winds.map((w) => w.speed);
  return { low: Math.min(...speeds), high: Math.max(...speeds), dir: mod((Math.atan2(x, y) * 180) / Math.PI, 360) };
}

// ---------------------------------------------------------------- Auto

// The models Auto tries, finest first. spots are the waypoints and the middle of the map: a model
// must contain them all, so the course and the screen always show one model.
export function autoModels(spots) {
  const hawaii = MODELS.filter((m) => m.box && spots.every((s) => inBox(m.box, s.lat, s.lon)));
  return [...hawaii, modelById("best_match")];
}

// ---------------------------------------------------------------- where the arrows go

export const pxPerDegree = (zoom) => (256 * 2 ** zoom) / 360;

// Degrees between arrows: 0.02 doubled until arrows are far enough apart on screen and no closer
// than the model's grid. Fixed steps let a moved map use positions it already has.
export function arrowStep(zoom, model) {
  let step = 0.02;
  while (step * pxPerDegree(zoom) < ARROW_PX || step < model.dLon * 0.9) step *= 2;
  return step;
}

// Positions on a fixed lattice inside bounds {south, west, north, east}, at most MAX_ARROWS.
export function lattice(bounds, step) {
  const south = Math.max(bounds.south, -84);
  const north = Math.min(bounds.north, 84);
  const west = bounds.west;
  const east = Math.min(bounds.east, west + 360);
  for (let s = step; ; s *= 2) {
    const i0 = Math.ceil(south / s - 1e-9);
    const i1 = Math.floor(north / s + 1e-9);
    const j0 = Math.ceil(west / s - 1e-9);
    const j1 = Math.floor(east / s + 1e-9);
    if ((i1 - i0 + 1) * (j1 - j0 + 1) > MAX_ARROWS) continue;
    const out = [];
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) out.push(spot(i * s, j * s));
    // zoomed in between the lattice's lines: ask for the middle, so there is always one answer
    return out.length ? out : [spot((south + north) / 2, (west + east) / 2)];
  }
}

// Positions leave the page rounded to 2 decimals (about 1 km).
const spot = (lat, lon) => ({ lat: Number(lat.toFixed(2)), lon: Number(wrapLon(lon).toFixed(2)) });
const keyOf = (s) => `${s.lat.toFixed(2)},${s.lon.toFixed(2)}`;

export const middle = (a, b) => ({ lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 });

// The positions to ask for so that every leg has one near its middle.
export function legSpots(mids) {
  const seen = new Map(mids.map((m) => { const s = spot(m.lat, m.lon); return [keyOf(s), s]; }));
  const all = [...seen.values()];
  if (all.length <= MAX_LEG_SPOTS) return all;
  return Array.from({ length: MAX_LEG_SPOTS }, (_, i) => all[Math.round((i * (all.length - 1)) / (MAX_LEG_SPOTS - 1))]);
}

const flat2 = (aLat, aLon, bLat, bLon) => {
  const x = (wrapLon(aLon - bLon)) * Math.cos((aLat * Math.PI) / 180);
  return (aLat - bLat) ** 2 + x * x;
};

// The sample asked for nearest to a position.
export function nearest(samples, lat, lon) {
  let best = null;
  let bestD = Infinity;
  for (const s of samples) {
    const d = flat2(lat, lon, s.qlat, s.qlon);
    if (d < bestD) {
      bestD = d;
      best = s;
    }
  }
  return best;
}

// Real grid points, each once, dropping any too close on screen to one already taken.
export function thin(samples, zoom, minPx = 46) {
  const px = pxPerDegree(zoom);
  const kept = [];
  for (const s of samples) {
    const y = px * ((180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (s.lat * Math.PI) / 360)));
    if (kept.every((k) => Math.hypot(wrapLon(k.s.lon - s.lon) * px, k.y - y) >= minPx)) kept.push({ s, y });
  }
  return kept.map((k) => k.s);
}

// ---------------------------------------------------------------- Open-Meteo

const OM_FIXED = `hourly=${VARS.join(",")}&wind_speed_unit=kn&cell_selection=sea&timeformat=unixtime`;
const OM_MODELS = MODELS.filter((m) => m.source === "open-meteo").map((m) => m.id);

// Every model at one place for all its days: what the day list and the model list are made from.
export function placeUrl(at) {
  return `${OPEN_METEO}?latitude=${at.lat.toFixed(2)}&longitude=${at.lon.toFixed(2)}&${OM_FIXED}&timezone=auto&forecast_days=16&models=${OM_MODELS.join(",")}`;
}

// One day at many places. One place outside a model's area would fail the whole request, unless a
// second model covers it: ECMWF comes along, and places without the wanted model are dropped.
export function fieldUrl(model, day, tz, spots) {
  const ids = model.id === "best_match" || model.id === "ecmwf_ifs" ? "best_match,ecmwf_ifs" : `${model.id},ecmwf_ifs`;
  return `${OPEN_METEO}?latitude=${spots.map((s) => s.lat.toFixed(2)).join(",")}&longitude=${spots.map((s) => s.lon.toFixed(2)).join(",")}`
    + `&${OM_FIXED}&timezone=${encodeURIComponent(tz)}&start_date=${day}&end_date=${day}&models=${ids}`;
}

// One model's series in an answer that holds several, or null where it has no data.
function omSeries(hourly, id) {
  const [speed, dir, gust] = VARS.map((v) => hourly?.[`${v}_${id}`]);
  if (!Array.isArray(hourly?.time) || !Array.isArray(speed) || !Array.isArray(dir) || !speed.some((x) => x !== null)) return null;
  return { times: hourly.time, speed, dir, gust: Array.isArray(gust) ? gust : null };
}

export function parsePlace(json) {
  if (!json?.timezone || !Array.isArray(json.hourly?.time)) throw new Error("unexpected answer");
  const series = new Map();
  for (const id of OM_MODELS) {
    const s = omSeries(json.hourly, id);
    if (s) series.set(id, s);
  }
  if (!series.size) throw new Error("no wind in the answer");
  return { tz: json.timezone, series };
}

// The answer for spots, in order: samples, with null where the model has no data.
export function parseField(json, model, spots) {
  const list = Array.isArray(json) ? json : [json];
  if (list.length !== spots.length) throw new Error("unexpected answer");
  return list.map((r, i) => {
    const s = omSeries(r?.hourly, model.id);
    return s && Number.isFinite(r.latitude) && Number.isFinite(r.longitude)
      ? { lat: r.latitude, lon: r.longitude, qlat: spots[i].lat, qlon: spots[i].lon, ...s } : null;
  });
}

// ---------------------------------------------------------------- PacIOOS

const iso = (t) => new Date(t * 1000).toISOString().replace(".000Z", "Z");

function pacioosUrl(model, time, lat, lon) {
  const axes = [time, lat, lon].map((a) => `%5B${a}%5D`).join("");
  return `${PACIOOS}/${model.id}.csv0?Uwind${axes},Vwind${axes}`;
}
export const pacioosPointUrl = (model, at, t0) => pacioosUrl(model, `(${iso(t0)}):(last)`, `(${at.lat.toFixed(2)})`, `(${at.lon.toFixed(2)})`);
export function pacioosBoxUrl(model, box, stride, t0, t1) {
  const [s, w, n, e] = box.map((v) => v.toFixed(3));
  return pacioosUrl(model, `(${iso(t0)}):(${iso(t1)})`, `(${s}):${stride}:(${n})`, `(${w}):${stride}:(${e})`);
}

// Rows of time, latitude, longitude, eastward, northward (m/s) as samples.
export function parsePacioos(text) {
  const byPoint = new Map();
  for (const row of String(text).split("\n")) {
    if (!row) continue;
    const c = row.split(",");
    const t = Date.parse(c[0]) / 1000;
    const lat = Number(c[1]);
    const lon = Number(c[2]);
    if (c.length !== 5 || !Number.isFinite(t) || !Number.isFinite(lat) || !Number.isFinite(lon)) throw new Error("unexpected answer");
    const key = `${c[1]},${c[2]}`;
    let s = byPoint.get(key);
    if (!s) byPoint.set(key, s = { lat, lon, qlat: lat, qlon: lon, times: [], speed: [], dir: [], gust: null });
    const w = fromUV(c[3].trim() === "" ? NaN : Number(c[3]), c[4].trim() === "" ? NaN : Number(c[4]));
    s.times.push(t);
    s.speed.push(w.speed);
    s.dir.push(w.dir);
  }
  if (!byPoint.size) throw new Error("no wind in the answer");
  return [...byPoint.values()];
}

// The part of the model's grid inside bounds, a little wider so edges are covered, and out to the next
// 2 decimals, like every position that leaves the page; null if none.
const down = (x) => Math.floor(x * 100 + 1e-6) / 100;
const up = (x) => Math.ceil(x * 100 - 1e-6) / 100;
function clip(model, { south, west, north, east }) {
  const [s, w, n, e] = model.box;
  const box = [Math.max(s, down(south - model.dLat)), Math.max(w, down(west - model.dLon)), Math.min(n, up(north + model.dLat)), Math.min(e, up(east + model.dLon))];
  return box[0] <= box[2] && box[1] <= box[3] ? box : null;
}
const boxPoints = (model, b, stride) => (Math.floor((b[2] - b[0]) / model.dLat / stride) + 1) * (Math.floor((b[3] - b[1]) / model.dLon / stride) + 1);
const holds = (outer, b) => outer[0] <= b[0] + 1e-9 && outer[1] <= b[1] + 1e-9 && outer[2] >= b[2] - 1e-9 && outer[3] >= b[3] - 1e-9;

// ---------------------------------------------------------------- requests

export class WindError extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;   // "offline", "busy" or "error"
  }
}

// The requests and what they brought back, kept while the page is open. onRequest(n) reports how
// many are under way. An aborted signal rejects with an AbortError.
export function createWindData({
  fetch = (...a) => globalThis.fetch(...a),
  setTimeout: later = (...a) => globalThis.setTimeout(...a),
  clearTimeout: cancelLater = (...a) => globalThis.clearTimeout(...a),
  now = () => Date.now(),
  online = () => globalThis.navigator?.onLine !== false,
} = {}) {
  const fields = new Map();   // "model|day" -> Open-Meteo: Map(position -> sample or null); PacIOOS: [{box, stride, samples}]
  let since = 0;

  async function get(url, signal, how, ms = TIMEOUT_MS) {
    const ctl = new AbortController();
    const stop = () => ctl.abort();
    if (signal?.aborted) stop();
    signal?.addEventListener("abort", stop);
    const timer = later(stop, ms);
    try {
      const res = await fetch(url, { signal: ctl.signal });
      if (!res.ok) throw new WindError(res.status === 429 ? "busy" : "error");
      return await (how === "json" ? res.json() : res.text());
    } catch (e) {
      if (signal?.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
      if (e instanceof WindError) throw e;
      throw new WindError(online() ? "error" : "offline");
    } finally {
      cancelLater(timer);
      signal?.removeEventListener("abort", stop);
    }
  }

  const store = (model, day, make) => {
    const key = `${model.id}|${day}`;
    if (!fields.has(key)) fields.set(key, make());
    return fields.get(key);
  };

  return {
    fresh: (place) => now() - place.read < PLACE_MS,

    // Every model at one place: {at, tz, series: Map(id -> series), failed: Set(id), read}.
    // PacIOOS not answering does not stop the rest.
    async place(at, signal) {
      const read = now();
      if (read - since >= PLACE_MS) {
        fields.clear();
        since = read;
      }
      const start = Math.floor(read / 1000 / 3600) * 3600 - 3600;
      const local = MODELS.filter((m) => m.box && inBox(m.box, at.lat, at.lon));
      const failed = new Set();
      const [om, ...pac] = await Promise.all([
        get(placeUrl(at), signal, "json").then(parsePlace),
        ...local.map((m) => get(pacioosPointUrl(m, at, start), signal, "text", PACIOOS_LOOK_MS).then((x) => parsePacioos(x)[0]).catch(() => null)),
      ]);
      local.forEach((m, i) => { if (pac[i]) om.series.set(m.id, pac[i]); else failed.add(m.id); });
      return { at, ...om, failed, read };
    },

    // One model over one day: {view, legs}, both lists of samples. bounds is the map's; mids are the
    // middles of the legs; hours are the day's hours in the model. Asks only for what is missing.
    async field({ model, day, tz, hours, bounds, zoom, mids }, signal) {
      if (model.source === "open-meteo") {
        const have = store(model, day, () => new Map());
        const view = lattice(bounds, arrowStep(zoom, model));
        const legs = legSpots(mids);
        const missing = [...new Map([...view, ...legs].map((s) => [keyOf(s), s])).values()].filter((s) => !have.has(keyOf(s)));
        if (missing.length) {
          const got = parseField(await get(fieldUrl(model, day, tz, missing), signal, "json"), model, missing);
          missing.forEach((s, i) => have.set(keyOf(s), got[i]));
        }
        const pick = (spots) => spots.map((s) => have.get(keyOf(s))).filter(Boolean);
        return { view: pick(view), legs: pick(legs) };
      }
      const have = store(model, day, () => []);
      const load = async (box, stride) => {
        const found = have.find((h) => h.stride === stride && holds(h.box, box));
        if (found) return found.samples;
        const samples = parsePacioos(await get(pacioosBoxUrl(model, box, stride, hours[0].t, hours.at(-1).t), signal, "text"));
        have.push({ box, stride, samples });
        return samples;
      };
      const fit = (box, stride) => {
        while (boxPoints(model, box, stride) > MAX_BOX_POINTS) stride *= 2;
        return stride;
      };
      const viewBox = clip(model, bounds);
      const lats = mids.map((m) => m.lat);
      const lons = mids.map((m) => m.lon);
      const legBox = mids.length ? clip(model, { south: Math.min(...lats), north: Math.max(...lats), west: Math.min(...lons), east: Math.max(...lons) }) : null;
      const [view, legs] = await Promise.all([
        viewBox ? load(viewBox, fit(viewBox, Math.max(1, Math.round(arrowStep(zoom, model) / model.dLon)))) : [],
        legBox ? load(legBox, fit(legBox, 1)) : [],
      ]);
      return { view, legs };
    },
  };
}
