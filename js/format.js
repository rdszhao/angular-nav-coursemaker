// Reading and writing courses: the watch's point-list text and GPX files.

import { simplify, spaced, roles, legs, watchReader } from "./geo.js";

// The data field's Course setting holds at most this many characters.
export const SETTING_LIMIT = 16000;

// Each point takes at least 16 characters ("0.00000,0.00000;"), so a course of more points than
// this can never fit the setting. An import with more is cut to the waypoints the watch would use.
export const MAX_IMPORT = 1000;

// Douglas-Peucker is slow on some shapes (a long zigzag), so a recorded track is first thinned to
// at most this many points by widening the spacing, as the watch does.
const SIMPLIFY_MAX = 20000;
const SPACING_M = 10;

// Round a point to the 5 decimals (about 1 m) the watch text carries, so the page checks turns on
// exactly the numbers the watch will read.
export function snap(p) {
  return { lat: Number(p.lat.toFixed(5)), lon: Number(p.lon.toFixed(5)) };
}

// Everything the page shows about a course, from one reading of it: each point's role, the legs,
// the length of the watch text, the problem that stops it going to the watch (or null), the number
// of waypoints, and whether the watch's limit of 99 waypoints makes it skip some (a note, not a problem).
export function review(points) {
  const kept = spaced(points);
  const ls = legs(points, kept);
  const chars = toWatch(points).length;
  let problem = null;
  if (points.length < 2) problem = "Add at least 2 points.";
  else if (ls.length === 0) {
    problem = "The points are too close together for the watch. Move the last point away from the first.";
  } else if (chars > SETTING_LIMIT) {
    problem = `Too long for the watch setting (${chars.toLocaleString("en-US")} of 16,000 characters). Delete some points.`;
  }
  // what the watch would keep with no limit, to tell whether the limit made it skip any
  const unlimited = spaced(points, Infinity).length;
  return { roles: roles(points, kept), legs: ls, chars, problem, waypoints: kept.length, unlimited, watchThins: unlimited > kept.length };
}

// Why this course cannot go to the watch, or null when it can.
export function watchProblem(points) {
  return review(points).problem;
}

// "lat,lon;lat,lon;..." with 5 decimals (about 1 m), as the data field reads it.
export function toWatch(points) {
  return points.map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join(";");
}

function valid(lat, lon) {
  return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
}

// Read pasted coordinates: points split by ';' or new lines, each a latitude and a longitude
// split by a comma or a space ("21.39751,-157.72658", "21.39751, -157.72658"). An entry that is
// not exactly two numbers, or not on the globe, is skipped and counted. Points are rounded to the
// 5 decimals the watch reads. Reading stops after MAX_IMPORT + 1 points.
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)/g;
export function readCoordinates(text) {
  const points = [];
  let skipped = 0;
  for (const entry of String(text).split(/[;\r\n]+/)) {
    if (!entry.trim()) continue;
    const nums = entry.match(NUMBER) || [];
    const lat = Number(nums[0]);
    const lon = Number(nums[1]);
    if (nums.length !== 2 || !valid(lat, lon)) {
      skipped++;
      continue;
    }
    points.push(snap({ lat, lon }));
    if (points.length > MAX_IMPORT) break;
  }
  return { points, skipped };
}

// Read a point list back. Pairs that are not two numbers are skipped.
export function fromWatch(text) {
  return readCoordinates(text).points;
}

// ---------------------------------------------------------------- GPX

const encoder = new TextEncoder();

// The file as UTF-8 (or any ASCII-compatible) bytes. Text is encoded; a UTF-16 file (with its
// byte order mark) is decoded first. Point tags and numbers are plain ASCII, so the bytes are read
// directly and a big file never becomes one big string.
function asBytes(input) {
  if (typeof input === "string") return encoder.encode(input);
  const b = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (b.length >= 2 && ((b[0] === 0xff && b[1] === 0xfe) || (b[0] === 0xfe && b[1] === 0xff))) {
    return encoder.encode(new TextDecoder(b[0] === 0xff ? "utf-16le" : "utf-16be").decode(b));
  }
  return b;
}

const RTEPT = 0;
const TRKPT = 1;
const WPT = 2;
const isSpace = (c) => c === 32 || c === 9 || c === 10 || c === 13;

// Whether the bytes of str are in b at position at.
function at(b, str, pos) {
  for (let k = 0; k < str.length; k++) if (b[pos + k] !== str.charCodeAt(k)) return false;
  return true;
}

// Position of the bytes of str in b at or after from, or -1.
function find(b, str, from) {
  const c0 = str.charCodeAt(0);
  for (let i = b.indexOf(c0, from); i >= 0; i = b.indexOf(c0, i + 1)) {
    if (at(b, str, i)) return i;
  }
  return -1;
}

// RTEPT, TRKPT or WPT for an element named by bytes s..e (with or without a namespace prefix),
// otherwise -1.
function pointKind(b, s, e) {
  for (let k = s; k < e; k++) if (b[k] === 58) s = k + 1;   // ':'
  const len = e - s;
  if (len === 3) return b[s] === 119 && b[s + 1] === 112 && b[s + 2] === 116 ? WPT : -1;
  if (len !== 5 || b[s + 3] !== 112 || b[s + 4] !== 116) return -1;   // "..pt"
  if (b[s] === 114 && b[s + 1] === 116 && b[s + 2] === 101) return RTEPT;
  if (b[s] === 116 && b[s + 1] === 114 && b[s + 2] === 107) return TRKPT;
  return -1;
}

// A plain decimal number in bytes s..e ("-157.8", " +21.3 "), otherwise NaN. No hex, exponents,
// words or empty values.
const DECIMAL = /^\s*[+-]?(\d+\.?\d*|\.\d+)\s*$/;
function decimal(b, s, e) {
  if (e - s > 40) return NaN;
  let str = "";
  for (let k = s; k < e; k++) str += String.fromCharCode(b[k]);
  return DECIMAL.test(str) ? Number(str) : NaN;
}

// Calls point(kind, lat, lon) for each route point, track point and waypoint, in file order.
// lat or lon is NaN when missing or not a number. Comments and CDATA are skipped; a '>' inside a
// quoted attribute does not end the tag; values may be unquoted. Stops at a tag cut off by the
// end of the file.
function scanGpx(b, point) {
  const n = b.length;
  let i = b.indexOf(60);   // '<'
  while (i >= 0) {
    let j = i + 1;
    if (b[j] === 33) {   // '!': a comment, CDATA or a declaration
      let end = -1;
      if (at(b, "--", j + 1)) end = find(b, "-->", j + 3);
      else if (at(b, "[CDATA[", j + 1)) end = find(b, "]]>", j + 8);
      else end = j;
      if (end < 0) return;
      i = b.indexOf(60, end + 1);
      continue;
    }
    while (j < n && !isSpace(b[j]) && b[j] !== 47 && b[j] !== 62) j++;   // name ends at space, '/' or '>'
    const kind = pointKind(b, i + 1, j);
    if (kind < 0) {
      i = b.indexOf(60, j);
      continue;
    }
    let lat = NaN;
    let lon = NaN;
    let closed = false;
    while (j < n) {
      const c = b[j];
      if (c === 62) {
        closed = true;
        break;
      }
      if (isSpace(c) || c === 47) {
        j++;
        continue;
      }
      const ns = j;
      while (j < n && !isSpace(b[j]) && b[j] !== 61 && b[j] !== 62 && b[j] !== 47) j++;
      const ne = j;
      while (j < n && isSpace(b[j])) j++;
      if (b[j] !== 61) continue;   // an attribute with no value
      j++;
      while (j < n && isSpace(b[j])) j++;
      let vs = j;
      let ve;
      if (b[j] === 34 || b[j] === 39) {   // quoted
        const q = b[j];
        vs = j + 1;
        ve = b.indexOf(q, vs);
        if (ve < 0) return;
        j = ve + 1;
      } else {
        while (j < n && !isSpace(b[j]) && b[j] !== 62 && b[j] !== 47) j++;
        ve = j;
      }
      if (ne - ns === 3 && b[ns] === 108) {   // "l.."
        if (b[ns + 1] === 97 && b[ns + 2] === 116) {
          if (Number.isNaN(lat)) lat = decimal(b, vs, ve);
        } else if (b[ns + 1] === 111 && b[ns + 2] === 110) {
          if (Number.isNaN(lon)) lon = decimal(b, vs, ve);
        }
      }
    }
    if (!closed) return;
    point(kind, lat, lon);
    i = b.indexOf(60, j + 1);
  }
}

// a point at exactly 0,0 is what a GPS device writes before it has a fix
const usable = (lat, lon) => valid(lat, lon) && !(lat === 0 && lon === 0);

// Route points if the file has any, otherwise track points, otherwise waypoints, the same order
// the data field uses. isTrack is true for track points: a recorded track, which reduceImport
// should cut down to its corners. Route points and waypoints are chosen points and all count.
// xml is text or the file's bytes.
export function parseGpx(xml) {
  const found = [[], [], []];
  scanGpx(asBytes(xml), (kind, lat, lon) => {
    if (usable(lat, lon)) found[kind].push({ lat, lon });
  });
  for (const kind of [RTEPT, TRKPT, WPT]) {
    if (found[kind].length) return { points: found[kind], isTrack: kind === TRKPT };
  }
  return { points: [], isTrack: false };
}

// Metres between two points, as distance() in geo.js, without making objects.
const RAD = Math.PI / 180;
function metres(lat1, lon1, lat2, lon2) {
  const dLat = (lat2 - lat1) * RAD;
  const dLon = (lon2 - lon1) * RAD * Math.cos(((lat1 + lat2) / 2) * RAD);
  return 6371000 * Math.sqrt(dLat * dLat + dLon * dLon);
}

// Reads a recorded track one point at a time, keeping only points at least 10 m apart (in typed
// arrays), then done() reduces them to the corners.
function trackReader() {
  let lat = new Float64Array(1024);
  let lon = new Float64Array(1024);
  let n = 0;
  let lastLat = NaN;
  let lastLon = NaN;
  const push = (la, lo) => {
    if (n === lat.length) {
      const grow = (a) => {
        const g = new Float64Array(a.length * 2);
        g.set(a);
        return g;
      };
      lat = grow(lat);
      lon = grow(lon);
    }
    lat[n] = la;
    lon[n] = lo;
    n++;
  };
  return {
    add(la, lo) {
      lastLat = la;
      lastLon = lo;
      if (n && metres(lat[n - 1], lon[n - 1], la, lo) < SPACING_M) return;
      push(la, lo);
    },
    done() {
      if (n && metres(lat[n - 1], lon[n - 1], lastLat, lastLon) > 1) push(lastLat, lastLon);
      let pts = [];
      for (let i = 0; i < n; i++) pts.push({ lat: lat[i], lon: lon[i] });
      lat = lon = null;
      for (let spacing = SPACING_M * 2; pts.length > SIMPLIFY_MAX; spacing *= 2) {
        const wider = [pts[0]];
        for (const p of pts) {
          const q = wider[wider.length - 1];
          if (metres(q.lat, q.lon, p.lat, p.lon) >= spacing) wider.push(p);
        }
        const end = pts[pts.length - 1];
        if (wider[wider.length - 1] !== end) wider.push(end);
        pts = wider;
      }
      return simplify(pts).map((i) => pts[i]);
    },
  };
}

// Reduce a recorded track to its corners so it fits the setting and is easy to edit.
export function reduceImport(points) {
  const r = trackReader();
  for (const p of points) r.add(p.lat, p.lon);
  return r.done();
}

// A GPX file (bytes or text) as course points, in one pass over the file: route points if it has
// any, otherwise a recorded track reduced to its corners, otherwise waypoints. found is how many
// usable points of that kind the file has. A course of more than MAX_IMPORT points can never go to
// the watch, so it is cut to the waypoints the watch would keep (thinned is then true).
export function importGpx(input) {
  const b = asBytes(input);
  const chosen = [[], null, []];      // route points and waypoints, up to MAX_IMPORT + 1 each
  const watch = [watchReader(), null, watchReader()];
  const track = trackReader();
  const found = [0, 0, 0];
  scanGpx(b, (kind, lat, lon) => {
    if (!usable(lat, lon)) return;
    found[kind]++;
    if (kind === TRKPT) {
      // a track is only read if the file has no route points
      if (!found[RTEPT]) track.add(lat, lon);
      return;
    }
    const p = { lat, lon };
    if (chosen[kind].length <= MAX_IMPORT) chosen[kind].push(p);
    watch[kind].add(lat, lon, p);
  });
  const kind = found[RTEPT] ? RTEPT : found[TRKPT] ? TRKPT : found[WPT] ? WPT : -1;
  if (kind < 0) return { points: [], isTrack: false, found: 0, thinned: false };
  let points = kind === TRKPT ? track.done() : chosen[kind];
  let thinned = false;
  if (kind === TRKPT ? points.length > MAX_IMPORT : found[kind] > MAX_IMPORT) {
    points = kind === TRKPT ? spaced(points).map((i) => points[i]) : watch[kind].done();
    thinned = true;
  }
  return { points, isTrack: kind === TRKPT, found: found[kind], thinned };
}
