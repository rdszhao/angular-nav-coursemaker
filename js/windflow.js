// The moving lines of the wind: a canvas under the arrows, drawn from the forecast samples already on
// the page. The lines show the flow between the samples; they add no detail of their own.

import { band, wrapLon } from "./wind.js";

// The colours of .w0 to .w5 in index.html; a test keeps them the same.
export const COLOURS = ["#9d8fc9", "#8468b8", "#7a3fae", "#8a1c98", "#a3006e", "#5c0030"];

const CELL = 24;             // the blended wind is worked out this many pixels apart
const PX_PER_KN = 3.2;       // pixels a second for each knot, at any zoom
const AREA_PER_LINE = 1100;  // square pixels of map for each line
const MAX_LINES = 700;
const TAIL_S = 1;            // a line is the way the last second went
const LIFE_S = [2.5, 6];
const FRAME_MS = 30;         // about 30 frames a second is smooth, and spares the battery
const FADES = [0.25, 0.55, 0.9];   // from the tail to the head

// ---------------------------------------------------------------- the wind between the samples

// spots are {x, y, speed, dir}, in pixels, knots and the degrees the wind comes from. Gives at(x, y):
// {u, v} in knots to the right and down the screen, or null where no sample is near.
export function blend(spots, width, height) {
  const known = [...new Map(spots.map((s) => [`${s.x.toFixed(1)},${s.y.toFixed(1)}`, s])).values()].map((s) => {
    const a = (s.dir * Math.PI) / 180;
    return { x: s.x, y: s.y, u: -s.speed * Math.sin(a), v: s.speed * Math.cos(a) };
  });
  const reach = 2 * spacing(known);
  const near = known.filter((s) => s.x > -reach && s.y > -reach && s.x < width + reach && s.y < height + reach);
  const cols = Math.ceil(width / CELL) + 1;
  const rows = Math.ceil(height / CELL) + 1;
  const us = new Float32Array(cols * rows).fill(NaN);
  const vs = new Float32Array(cols * rows).fill(NaN);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      let sum = 0;
      let u = 0;
      let v = 0;
      for (const s of near) {
        const d = Math.max(1, Math.hypot(s.x - c * CELL, s.y - r * CELL));
        if (d >= reach) continue;
        // falls to nothing at the reach, so a sample never comes in with a jump
        const w = (reach === Infinity ? 1 / d : (reach - d) / (reach * d)) ** 2;
        sum += w;
        u += w * s.u;
        v += w * s.v;
      }
      if (sum > 0) {
        us[r * cols + c] = u / sum;
        vs[r * cols + c] = v / sum;
      }
    }
  }
  return (x, y) => {
    if (!(x >= 0 && y >= 0 && x <= width && y <= height)) return null;
    const c = Math.min(cols - 2, Math.floor(x / CELL));
    const r = Math.min(rows - 2, Math.floor(y / CELL));
    const fx = x / CELL - c;
    const fy = y / CELL - r;
    const i = r * cols + c;
    const mix = (a) => (a[i] * (1 - fx) + a[i + 1] * fx) * (1 - fy) + (a[i + cols] * (1 - fx) + a[i + cols + 1] * fx) * fy;
    const u = mix(us);
    return Number.isNaN(u) ? null : { u, v: mix(vs) };
  };
}

// The usual distance from a sample to the one nearest to it; Infinity for a sample alone.
function spacing(spots) {
  const d = spots.map((a) => {
    let best = Infinity;
    for (const b of spots) if (a !== b) best = Math.min(best, (a.x - b.x) ** 2 + (a.y - b.y) ** 2);
    return best;
  }).sort((a, b) => a - b);
  return d.length ? Math.sqrt(d[Math.floor(d.length / 2)]) : 0;
}

// ---------------------------------------------------------------- the lines

// Lines that move with the wind at(x, y) on a width by height map. Each is {way: [x, y, ...], times, band,
// end}: where it has been in the last second, when, and when it stops. Its tail then runs in, and
// another line starts somewhere else.
export function createLines(random = Math.random) {
  let lines = [];
  let clock = 0;
  const born = (width, height, first) => {
    const life = LIFE_S[0] + random() * (LIFE_S[1] - LIFE_S[0]);
    return { way: [random() * width, random() * height], times: [clock], band: 0, end: clock + (first ? random() : 1) * life };
  };
  return {
    get all() { return lines; },
    clear() { lines = []; },
    shift(dx, dy) {
      for (const { way } of lines) for (let i = 0; i < way.length; i += 2) { way[i] += dx; way[i + 1] += dy; }
    },
    step(at, width, height, seconds) {
      clock += seconds;
      const want = Math.min(MAX_LINES, Math.round((width * height) / AREA_PER_LINE));
      if (lines.length > want) lines.length = want;
      while (lines.length < want) lines.push(born(width, height, true));
      lines.forEach((l, k) => {
        const [x, y] = l.way.slice(-2);
        const w = clock < l.end ? at(x, y) : null;
        if (w) {
          l.way.push(x + w.u * PX_PER_KN * seconds, y + w.v * PX_PER_KN * seconds);
          l.times.push(clock);
          l.band = band(Math.hypot(w.u, w.v));
        } else l.end = clock;   // stopped, or off the map or the forecast
        while (l.times.length && clock - l.times[0] > TAIL_S) {
          l.times.shift();
          l.way.splice(0, 2);
        }
        if (!w && l.times.length < 2) lines[k] = born(width, height, false);
      });
    },
  };
}

function paint(ctx, lines, width, height) {
  ctx.clearRect(0, 0, width, height);
  ctx.lineWidth = 1.8;
  ctx.lineJoin = "round";
  for (let b = 0; b < COLOURS.length; b++) {
    const some = lines.filter((l) => l.band === b && l.way.length >= 4);
    if (!some.length) continue;
    ctx.strokeStyle = COLOURS[b];
    FADES.forEach((alpha, f) => {
      ctx.globalAlpha = alpha;
      ctx.beginPath();
      for (const { way } of some) {
        const n = way.length / 2 - 1;   // pieces
        const from = Math.floor((n * f) / FADES.length);
        const to = Math.floor((n * (f + 1)) / FADES.length);
        if (to === from) continue;
        ctx.moveTo(way[from * 2], way[from * 2 + 1]);
        for (let i = from + 1; i <= to; i++) ctx.lineTo(way[i * 2], way[i * 2 + 1]);
      }
      ctx.stroke();
    });
  }
}

// ---------------------------------------------------------------- on the map

// show(samples) starts the lines, with samples of {lat, lon, speed, dir}; clear() stops them. Without a
// canvas, or when the user wants less motion, both do nothing.
export function createWindFlow({
  map, L,
  frame = (fn) => globalThis.requestAnimationFrame(fn),
  cancel = (id) => globalThis.cancelAnimationFrame(id),
  still = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)"),
  random = Math.random,
}) {
  const canvas = L.DomUtil.create("canvas", "wind-lines");
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return { show() {}, clear() {} };
  const pane = map.createPane("windlines");
  pane.style.zIndex = 340;   // over the tiles, under the arrows
  pane.style.pointerEvents = "none";
  canvas.setAttribute("aria-hidden", "true");
  pane.appendChild(canvas);

  const lines = createLines(random);
  let samples = null;
  let at = null;
  let size = { x: 0, y: 0 };
  let origin = null;      // where the canvas is, in the map's own pixels
  let zoom = null;
  let running = 0;
  let last = 0;
  let zooming = false;

  // Puts the canvas over what the map shows now, and works the wind out again.
  function place() {
    size = map.getSize();
    const ratio = Math.min(2, globalThis.devicePixelRatio || 1);
    const [w, h] = [Math.round(size.x * ratio), Math.round(size.y * ratio)];
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      canvas.style.width = `${size.x}px`;
      canvas.style.height = `${size.y}px`;
    }
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const corner = map.containerPointToLayerPoint([0, 0]);
    L.DomUtil.setPosition(canvas, corner);
    const here = map.project(map.containerPointToLatLng([0, 0]));
    if (zoom !== map.getZoom()) lines.clear();
    else if (origin) lines.shift(origin.x - here.x, origin.y - here.y);
    zoom = map.getZoom();
    origin = here;
    const mid = map.getCenter().lng;
    at = blend(samples.map((s) => {
      const p = map.latLngToContainerPoint([s.lat, mid + wrapLon(s.lon - mid)]);   // on the copy of the world shown
      return { x: p.x, y: p.y, speed: s.speed, dir: s.dir };
    }), size.x, size.y);
  }

  function tick(t) {
    running = frame(tick);
    if (zooming || (last && t - last < FRAME_MS - 5)) return;
    const seconds = last ? Math.min(0.06, (t - last) / 1000) : 0.03;   // no jump after a pause
    last = t;
    lines.step(at, size.x, size.y, seconds);
    paint(ctx, lines.all, size.x, size.y);
  }

  function halt() {
    if (running) cancel(running);
    running = 0;
    last = 0;
    lines.clear();
    ctx.clearRect(0, 0, size.x, size.y);
  }

  function go() {
    if (!samples || still?.matches) return halt();
    place();
    if (!running) running = frame(tick);
  }

  map.on("zoomstart", () => {
    zooming = true;
    lines.clear();
    ctx.clearRect(0, 0, size.x, size.y);
  });
  map.on("moveend", () => {
    zooming = false;
    if (samples) go();
  });
  map.on("resize", () => { if (samples) go(); });
  still?.addEventListener?.("change", go);

  return {
    show(list) {
      samples = list.length ? list : null;
      go();
    },
    clear() {
      samples = null;
      halt();
    },
  };
}
