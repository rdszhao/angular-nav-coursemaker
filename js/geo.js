// How the Angular Nav data field reads a course, ported from source/Course.mc so the page shows
// exactly the waypoints the watch will use. Every point is a waypoint, except one under 10 m from
// the previous one. simplify() reduces recorded GPX tracks to their corners. Points are
// {lat, lon} in degrees; bearings are degrees clockwise from north.

const EARTH_R = 6371000;
const SIMPLIFY_TOL_M = 25;
const SPACING_M = 10;
export const MAX_POINTS = 64;         // the most waypoints the watch keeps; it thins a longer course
const RAD = Math.PI / 180;

function flat(a, b) {
  const dLat = (b.lat - a.lat) * RAD;
  const dLon = (b.lon - a.lon) * RAD * Math.cos(((a.lat + b.lat) / 2) * RAD);
  return [dLat, dLon];
}

export function distance(a, b) {
  const [dLat, dLon] = flat(a, b);
  return EARTH_R * Math.sqrt(dLat * dLat + dLon * dLon);
}

export function bearing(a, b) {
  const [dLat, dLon] = flat(a, b);
  const deg = Math.atan2(dLon, dLat) / RAD;
  return (deg + 360) % 360;
}

// Indices of the corners of the line: wiggles under tolM are dropped. Always keeps first and last.
// Iterative Douglas-Peucker over typed arrays, so 100,000 points need no recursion and little
// memory. Each segment is measured on a flat plane around its first point.
export function simplify(points, tolM = SIMPLIFY_TOL_M) {
  const n = points.length;
  if (n <= 2) return points.map((_, i) => i);
  const lat = new Float64Array(n);
  const lon = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    lat[i] = points[i].lat * RAD;
    lon[i] = points[i].lon * RAD;
  }
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  // every pushed range is split at a point not yet kept, so the stack never holds more than n pairs
  const stack = new Int32Array(2 * n);
  let top = 0;
  stack[top++] = 0;
  stack[top++] = n - 1;
  while (top > 0) {
    const b = stack[--top];
    const a = stack[--top];
    const c = Math.cos(lat[a]) * EARTH_R;
    const bx = (lon[b] - lon[a]) * c;
    const by = (lat[b] - lat[a]) * EARTH_R;
    const len2 = bx * bx + by * by;
    let worst = 0;
    let at = -1;
    for (let k = a + 1; k < b; k++) {
      const qx = (lon[k] - lon[a]) * c;
      const qy = (lat[k] - lat[a]) * EARTH_R;
      let t = len2 > 0 ? (qx * bx + qy * by) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const dx = qx - t * bx;
      const dy = qy - t * by;
      const d2 = dx * dx + dy * dy;
      if (d2 > worst) {
        worst = d2;
        at = k;
      }
    }
    if (at >= 0 && worst > tolM * tolM) {
      keep[at] = 1;
      stack[top++] = a;
      stack[top++] = at;
      stack[top++] = at;
      stack[top++] = b;
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

// The watch's reading of a course, one point at a time: a point under the spacing (10 m) from the
// previous kept one is skipped; over maxPoints kept points (64) every other one
// is dropped and the spacing doubles; the last point is always added back if it is over 1 m away (in
// the place of the last kept one when there are maxPoints already). Distances are measured as Course.mc does: metres east and north of the
// first point, east scaled by the cosine of the first point's latitude, stored as 32-bit floats.
// add(lat, lon, item) feeds a point; done() gives the items of the kept points, in order. Only
// the kept points are held, so a reader of any length needs at most maxPoints of memory.
export function watchReader(maxPoints = MAX_POINTS) {
  let lat0 = 0;
  let lon0 = 0;
  let cos0 = 1;
  let started = false;
  let spacing = SPACING_M;
  let xs = [];
  let ys = [];
  let items = [];
  let lastX = 0;
  let lastY = 0;
  let lastItem;
  let fed = 0;
  return {
    add(lat, lon, item) {
      const la = lat * RAD;
      const lo = lon * RAD;
      if (!started) {
        lat0 = la;
        lon0 = lo;
        cos0 = Math.cos(la);
        started = true;
      }
      const x = Math.fround((lo - lon0) * cos0 * EARTH_R);
      const y = Math.fround((la - lat0) * EARTH_R);
      lastX = x;
      lastY = y;
      lastItem = item;
      fed++;
      const n = xs.length;
      if (n > 0 && Math.hypot(x - xs[n - 1], y - ys[n - 1]) < spacing) return;
      xs.push(x);
      ys.push(y);
      items.push(item);
      if (xs.length > maxPoints) {
        const even = (_, k) => k % 2 === 0;
        xs = xs.filter(even);
        ys = ys.filter(even);
        items = items.filter(even);
        spacing *= 2;
      }
    },
    done() {
      const n = xs.length;
      const out = items.slice();
      if (fed > 1 && n > 0 && Math.hypot(lastX - xs[n - 1], lastY - ys[n - 1]) > 1) {
        if (n === maxPoints) out.pop();
        out.push(lastItem);
      }
      return out;
    },
  };
}

// Indices of the points the watch keeps (see watchReader).
export function spaced(points, maxPoints = MAX_POINTS) {
  const r = watchReader(maxPoints);
  points.forEach((p, i) => r.add(p.lat, p.lon, i));
  return r.done();
}

// "start", "waypoint", "dropped" or "finish" for each point. A dropped point is one the watch
// skips because it is under 10 m from the previous waypoint. kept is spaced(points), when the
// caller already has it. The page numbers every point that is not dropped 1 to N; start and
// finish are only the first and last of them.
export function roles(points, kept = spaced(points)) {
  if (points.length === 0) return [];
  if (points.length === 1) return ["start"];
  const out = points.map(() => "dropped");
  kept.forEach((i, k) => {
    out[i] = k === 0 ? "start" : k === kept.length - 1 ? "finish" : "waypoint";
  });
  return out;
}

// The legs the watch steers: straight from each waypoint to the next. The rhumb line on the
// watch is the leg from the previous waypoint to the next one. Legs are labelled by waypoint
// number ("1 → 2"), counting only the waypoints the watch keeps.
export function legs(points, kept = spaced(points)) {
  if (points.length < 2) return [];
  const out = [];
  for (let k = 0; k < kept.length - 1; k++) {
    const a = points[kept[k]];
    const b = points[kept[k + 1]];
    out.push({
      from: kept[k],
      to: kept[k + 1],
      label: `${k + 1} → ${k + 2}`,
      metres: distance(a, b),
      bearing: bearing(a, b),
    });
  }
  return out;
}
