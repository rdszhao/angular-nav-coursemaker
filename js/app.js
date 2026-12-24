// Wires the waypoint rules and formats to the map. Nothing is saved: a course lasts only while
// the page is open, or travels in a share link's hash.

import { toWatch, importGpx, review, snap } from "./format.js";
import { MAX_POINTS } from "./geo.js";
import { insertOnLine, reversed } from "./edit.js";
import { courseToHash, courseFromHash, courseFromText } from "./share.js";
import { formatDistance, toUnit, unitLabel, DEFAULT_UNIT } from "./units.js";
import { createSearch } from "./search.js";
import { createWindLayer } from "./windlayer.js";
import { middle } from "./wind.js";

// GPX files over this size are refused: reading them could make a phone close the page.
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const TAP_DELAY_MS = 280;          // a tap waits this long, so a double-tap can zoom instead
const LOCATE_GIVE_UP_MS = 30000;   // an unanswered location request (an ignored permission prompt)
const TOAST_MS = 3200;
const TOAST_LONG_MS = 6500;
const RESET_ARMED_MS = 4000;      // how long Reset waits for its second tap

const $ = (id) => document.getElementById(id);
const el = {
  legs: $("legs"), copy: $("copy"), status: $("status"), toast: $("toast"),
  undo: $("undo"), here: $("here"), reverse: $("reverse"), share: $("share"),
  reset: $("reset"), resetLabel: $("reset-label"), resetLive: $("reset-live"),
  manualWrap: $("manual-wrap"), manual: $("manual"), manualLabel: $("manual-label"),
  smallNote: $("small-note"), importNote: $("import-note"), importNoteText: $("import-note-text"),
  empty: $("empty"), readout: $("readout"), legTable: $("leg-table"), lineHint: $("line-hint"),
  totalValue: $("total-value"), totalUnit: $("total-unit"), legCount: $("leg-count"),
  dialog: $("courses"), file: $("file"),
  scroll: $("scroll"), panel: $("panel"), fold: $("fold"), foldLabel: $("fold-label"), foldSummary: $("fold-summary"),
  pasteText: $("paste-text"), pasteMsg: $("paste-msg"),
  search: $("search"), searchForm: $("search-form"), searchPop: $("search-pop"), searchResults: $("search-results"),
  wind: $("wind"), windToggle: $("wind-toggle"), windModel: $("wind-model"), windHere: $("wind-here"), windDays: $("wind-days"),
  windHour: $("wind-hour"), windTime: $("wind-time"), windMsg: $("wind-msg"), windMsgText: $("wind-msg-text"), windFix: $("wind-fix"),
  windHead: $("wind-head"),
  searchMsg: $("search-msg"), searchLive: $("search-live"), searchClear: $("search-clear"), locate: $("locate"),
};

function say(msg, tone = "") {
  el.status.textContent = msg;
  el.status.className = tone;
}

// A short message that goes away by itself. Warnings about the course stay in the status line.
let toastTimer = null;
function toast(msg, tone = "good", ms = tone === "bad" ? TOAST_LONG_MS : TOAST_MS) {
  clearTimeout(toastTimer);
  const box = document.createElement("div");
  box.className = `toast ${tone}`;
  box.textContent = msg;
  el.toast.replaceChildren(box);
  toastTimer = setTimeout(() => el.toast.replaceChildren(), ms);
}

// Leaflet comes from a CDN. Without it (offline) there is no map to work on.
if (!globalThis.L) {
  say("The map could not load. Check your connection, then reload the page.", "bad");
  el.copy.disabled = true;
  throw new Error("Leaflet did not load");
}

const reducedMotion = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// Points are never changed in place: an edit makes a new list, so undo can keep the old lists
// themselves rather than copies.
// The page opens on an empty course: the first tap on the map makes waypoint 1.
let course = null;   // {points}
let undoStack = [];
let unit = DEFAULT_UNIT;

const point = (lat, lon) => snap({ lat, lon });

// ---------------------------------------------------------------- map

// worldCopyJump keeps the view on the world copy where longitudes are -180..180, so a tapped
// point (wrapped into that range for the watch) appears where it was tapped.
const map = L.map("map", { zoomControl: false, worldCopyJump: true }).setView([21.27, -157.79], 12);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(map);
L.tileLayer("https://tiles.openseamap.org/seamark/{z}/{x}/{y}.png", {
  maxZoom: 18,
  attribution: 'Marks &copy; <a href="https://www.openseamap.org">OpenSeaMap</a>',
}).addTo(map);

// Zoom and locate sit at the bottom right, in reach of a thumb.
L.control.zoom({ position: "bottomright" }).addTo(map);
const locateControl = L.control({ position: "bottomright" });
locateControl.onAdd = () => {
  const box = L.DomUtil.create("div", "leaflet-bar leaflet-control leaflet-control-locate");
  box.appendChild(el.locate);
  L.DomEvent.disableClickPropagation(box);
  return box;
};
locateControl.addTo(map);
// The wind switch has the lower left corner: on a small map the right side has no room left.
const windControl = L.control({ position: "bottomleft" });
windControl.onAdd = () => {
  const box = L.DomUtil.create("div", "leaflet-bar leaflet-control leaflet-control-wind");
  box.appendChild(el.windToggle);
  L.DomEvent.disableClickPropagation(box);
  return box;
};
windControl.addTo(map);

const legLine = L.polyline([], { color: "#0f2a3d", weight: 4, opacity: 0.9, interactive: false }).addTo(map);
let lineIdx = [];    // which points the leg line runs through (skipped points are left out)
let dragFrame = 0;
// A wide invisible line over the legs takes taps that add a point on the line.
const legHit = L.polyline([], { weight: 26, opacity: 0, interactive: true, className: "leg-hit" }).addTo(map);
const markerLayer = L.layerGroup().addTo(map);
let meMarker = null;

// One icon per look, made once. Every waypoint the watch keeps has the same numbered look; a
// point it skips (label "") is a grey dot.
const icons = new Map();
function icon(label) {
  if (!icons.has(label)) {
    icons.set(label, label === ""
      ? L.divIcon({ className: "", html: '<div class="mk dropped"></div>', iconSize: [14, 14] })
      : L.divIcon({ className: "", html: `<div class="mk wp">${label}</div>`, iconSize: [30, 30] }));
  }
  return icons.get(label);
}

// A tap adds a point after a short wait, so a double-tap can zoom instead. A tap on the course
// line puts the point into that leg; anywhere else it goes on the end. Longitudes are wrapped
// into -180..180, because the watch drops points outside that range.
let tapTimer = null;
let lineTapped = false;
legHit.on("click", () => {
  lineTapped = true;   // the map's click follows straight after
});
map.on("click", (e) => {
  const onLine = lineTapped;
  lineTapped = false;
  const ll = e.latlng.wrap();
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    const p = point(ll.lat, ll.lng);
    change((pts) => (onLine ? insertOnLine(pts, p) : [...pts, p]));
  }, TAP_DELAY_MS);
});
map.on("dblclick", () => {
  clearTimeout(tapTimer);
  lineTapped = false;
});

// markers[i] always shows course.points[i]. render() moves and restyles them, and only adds or
// removes markers when the number of points changes.
const markers = [];

function deleteButton(i) {
  const del = document.createElement("button");
  del.className = "popbtn";
  del.type = "button";
  del.textContent = "Delete point";
  del.addEventListener("click", () => {
    map.closePopup();
    change((list) => list.filter((_, k) => k !== i));
  });
  return del;
}

// How a point looks: its icon, its name for screen readers, and whether it sits above the others.
// label is the waypoint's number, or "" for a point the watch skips.
function look(label) {
  const title = label === "" ? "Skipped point" : `Waypoint ${label}`;
  return { key: label, icon: icon(label), title, zIndexOffset: label === "" ? 0 : 500 };
}

function addMarker(i, p, lk) {
  const m = L.marker([p.lat, p.lon], { icon: lk.icon, title: lk.title, zIndexOffset: lk.zIndexOffset, draggable: true, autoPan: true, keyboard: true });
  m.key = lk.key;
  m.on("dragstart", () => {
    m.held = course;
    m.closePopup();
  });
  // the leg line follows the point while it is dragged (at most once per frame)
  m.on("drag", () => {
    if (dragFrame || course !== m.held || !lineIdx.includes(i)) return;
    dragFrame = requestAnimationFrame(() => {
      dragFrame = 0;
      const ll = m.getLatLng();
      legLine.setLatLngs(lineIdx.map((k) => (k === i ? [ll.lat, ll.lng] : [course.points[k].lat, course.points[k].lon])));
    });
  });
  m.on("dragend", () => {
    const forCourse = m.held;
    m.held = null;
    if (course !== forCourse) {
      // the course was replaced while this point was being dragged
      render();
      return;
    }
    const ll = m.getLatLng().wrap();
    change((list) => list.map((q, k) => (k === i ? point(ll.lat, ll.lng) : q)));
  });
  m.bindPopup(() => deleteButton(i), { closeButton: false });
  markerLayer.addLayer(m);
  return m;
}

// ---------------------------------------------------------------- the link in the address bar

// A course opened from a link keeps the link only until it is edited or replaced, so a reload
// never brings back an older version.
function clearHash() {
  if (globalThis.location?.hash) history.replaceState(null, "", location.pathname + location.search);
}

// ---------------------------------------------------------------- editing

// What undo restores.
function snapshot() {
  return { points: course.points };
}

function change(fn) {
  disarmReset();
  undoStack.push(snapshot());
  if (undoStack.length > 50) undoStack.shift();
  course.points = fn(course.points);
  el.importNote.hidden = true;
  clearHash();
  render();
}

el.undo.addEventListener("click", () => {
  disarmReset();
  if (!undoStack.length) return;
  Object.assign(course, undoStack.pop());
  render();
});

el.reverse.addEventListener("click", () => {
  if (course.points.length < 2) return;
  change(reversed);
  toast("Reversed. The last waypoint is now waypoint 1.");
});

// Each request has a number; an answer to an older one, or one that came too late, is ignored.
function positionAsker(button) {
  let request = 0;
  return (onFix) => {
    if (!navigator.geolocation) {
      toast("Location is not available in this browser.", "bad");
      return;
    }
    const mine = ++request;
    const current = () => mine === request;
    let giveUp = null;
    const finish = () => {
      clearTimeout(giveUp);
      request++;
      button.disabled = false;
      button.removeAttribute("aria-busy");
    };
    giveUp = setTimeout(() => {
      if (!current()) return;
      finish();
      toast("No position yet. Check that location is allowed for this page, then try again.", "bad");
    }, LOCATE_GIVE_UP_MS);
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        if (!current()) return;
        finish();
        onFix(pos);
      },
      () => {
        if (!current()) return;
        finish();
        toast("Location not available. Check that location is allowed for this page.", "bad");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 5000 },
    );
  };
}

const askForHere = positionAsker(el.here);
el.here.addEventListener("click", () => {
  const forCourse = course;
  toast("Finding your position…", "info", LOCATE_GIVE_UP_MS);
  askForHere((pos) => {
    if (course !== forCourse) {
      toast("Position found, but you changed course, so it was not added.", "info");
      return;
    }
    const p = point(pos.coords.latitude, pos.coords.longitude);
    change((pts) => [...pts, p]);
    map.panTo([p.lat, p.lon]);
    toast(`Added a point at your position (within ${Math.round(pos.coords.accuracy)} m).`);
  });
});

// Locate me: moves the map to where you are, without adding a point.
const askForMap = positionAsker(el.locate);
el.locate.addEventListener("click", () => {
  askForMap((pos) => {
    const ll = [pos.coords.latitude, pos.coords.longitude];
    const zoom = Math.max(map.getZoom(), 15);
    if (reducedMotion()) map.setView(ll, zoom, { animate: false });
    else map.flyTo(ll, zoom, { duration: 0.8 });
    if (!meMarker) {
      meMarker = L.marker(ll, {
        icon: L.divIcon({ className: "", html: '<div class="me"></div>', iconSize: [18, 18] }),
        interactive: false, keyboard: false, title: "Your position", zIndexOffset: -100,
      }).addTo(map);
    } else meMarker.setLatLng(ll);
    el.locate.classList.add("found");
  });
});

// ---------------------------------------------------------------- folding the panel

// The panel folds down to its top bar, so the map gets the screen while waypoints go in. It
// stays folded through edits and is not remembered after the page closes.
el.fold.addEventListener("click", () => {
  const fold = !el.panel.classList.contains("folded");
  if (fold) el.panel.classList.add("folded");
  else el.panel.classList.remove("folded");
  el.fold.setAttribute("aria-expanded", fold ? "false" : "true");
  el.foldLabel.textContent = fold ? "Show panel" : "Hide panel";
  // the map's box changed size; keep what is on screen where it is
  map.invalidateSize({ pan: false });
});
// Leaflet sees only the window change size; the wind controls also grow and shrink beside the map.
if (globalThis.ResizeObserver) new ResizeObserver(() => map.invalidateSize({ pan: false })).observe($("map"));

// ---------------------------------------------------------------- units

for (const u of ["km", "nm", "mi"]) {
  const input = $(`unit-${u}`);
  input.addEventListener("change", () => {
    if (!input.checked) return;
    unit = u;
    render();
  });
}

// ---------------------------------------------------------------- wind

// Off until the user turns it on; it asks for no forecast before that.
let legsNow = [];    // the legs on screen, from the last render
const legEnds = (l) => [course.points[l.from], course.points[l.to]];
const wind = createWindLayer({
  map, L, el,
  points: () => course.points,
  mids: () => legsNow.map((l) => middle(...legEnds(l))),
  onLegs: () => renderWind(),
});

// The wind column of the leg table.
function renderWind() {
  el.windHead.hidden = !wind.on;
  legsNow.forEach((l, k) => {
    const cell = el.legs.children[k].children[3];
    cell.hidden = !wind.on;
    const w = wind.legWind(...legEnds(l), l.bearing);
    setText(cell.children[0], w ? `${w.speed} kn${w.gust === null ? "" : `, gusts ${w.gust}`}` : wind.on ? "\u2013" : "");
    setText(cell.children[1], w ? `from ${w.side}` : "");
  });
}

// ---------------------------------------------------------------- drawing

function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

function legRow() {
  const tr = document.createElement("tr");
  const leg = document.createElement("td");
  leg.className = "leg";
  const dist = document.createElement("td");
  dist.className = "num dist";
  const brg = document.createElement("td");
  brg.className = "num brg";
  const dial = document.createElement("span");
  dial.className = "dial";
  dial.setAttribute("aria-hidden", "true");
  const deg = document.createElement("span");
  brg.append(dial, deg);
  const wnd = document.createElement("td");
  wnd.className = "num wnd";
  wnd.hidden = true;
  const side = document.createElement("span");
  side.className = "side";
  wnd.append(document.createElement("span"), side);
  tr.append(leg, dist, brg, wnd);
  return tr;
}

function render() {
  const pts = course.points;
  const rv = review(pts);
  const ls = rv.legs;

  el.undo.disabled = undoStack.length === 0;
  el.reverse.disabled = pts.length < 2;
  el.share.disabled = pts.length === 0;
  el.empty.hidden = pts.length > 0;
  el.readout.hidden = pts.length === 0;
  el.legTable.hidden = ls.length === 0;
  el.lineHint.hidden = ls.length === 0;

  lineIdx = ls.length ? [ls[0].from, ...ls.map((l) => l.to)] : [];
  const line = lineIdx.map((k) => [pts[k].lat, pts[k].lon]);
  legLine.setLatLngs(line);
  legHit.setLatLngs(line);

  // waypoints are numbered 1 to N in order; a point the watch skips takes no number
  let wpNo = 0;
  pts.forEach((p, i) => {
    const lk = look(rv.roles[i] === "dropped" ? "" : String(++wpNo));
    const m = markers[i];
    if (!m) {
      markers[i] = addMarker(i, p, lk);
      return;
    }
    if (m.held) return;   // being dragged: dragend renders again
    const ll = m.getLatLng();
    if (ll.lat !== p.lat || ll.lng !== p.lon) m.setLatLng([p.lat, p.lon]);
    if (m.key !== lk.key) {
      m.key = lk.key;
      m.options.title = lk.title;
      m.setIcon(lk.icon);
      // Leaflet reuses a div icon's element and only names new ones, so rename it here
      const elm = m.getElement();
      if (elm) elm.title = lk.title;
      m.setZIndexOffset(lk.zIndexOffset);
    }
  });
  while (markers.length > pts.length) markerLayer.removeLayer(markers.pop());

  ls.forEach((l, k) => {
    const tr = el.legs.children[k] || el.legs.appendChild(legRow());
    const [leg, dist, brg] = tr.children;
    const [dial, deg] = brg.children;
    const b = Math.round(l.bearing) % 360;
    setText(leg, l.label);
    setText(dist, formatDistance(l.metres, unit));
    setText(deg, `${String(b).padStart(3, "0")}°`);
    dial.style.setProperty("--b", `${b}deg`);
  });
  while (el.legs.children.length > ls.length) el.legs.lastElementChild.remove();
  legsNow = ls;
  renderWind();
  wind.courseChanged();
  const metres = ls.reduce((s, l) => s + l.metres, 0);
  setText(el.totalValue, toUnit(metres, unit).toFixed(2));
  setText(el.totalUnit, unitLabel(unit));
  const legWord = `${ls.length} ${ls.length === 1 ? "leg" : "legs"}`;
  setText(el.legCount, legWord);
  setText(el.foldSummary, ls.length ? `${toUnit(metres, unit).toFixed(2)} ${unitLabel(unit)} · ${legWord}`
    : pts.length ? `${pts.length} ${pts.length === 1 ? "point" : "points"}` : "No course yet");

  el.smallNote.hidden = !rv.watchThins;
  if (rv.watchThins) {
    setText(el.smallNote, `This course has ${rv.unlimited} waypoints. The watch holds at most ${MAX_POINTS}, so it will skip some of them.`);
  }

  const problem = rv.problem;
  el.copy.disabled = !!problem;
  el.manualWrap.hidden = true;
  // A warning stays in the status line until it is fixed.
  if (pts.length === 0) say("Add at least 2 points.");
  else if (pts.length === 1) say(problem);
  else if (problem) say(problem, "bad");
  else say(`${rv.chars.toLocaleString("en-US")} characters, fits the watch setting.`);
}

const emptyCourse = () => ({ points: [] });

function open(c) {
  disarmReset();
  clearTimeout(tapTimer);
  lineTapped = false;
  course = { points: c.points.map(snap) };
  undoStack = [];
  el.importNote.hidden = true;
  render();
  el.scroll.scrollTop = 0;   // a new course starts with its length in view
  fit();
}

function fit() {
  if (course.points.length >= 2) map.fitBounds(L.latLngBounds(course.points.map((p) => [p.lat, p.lon])), { padding: [40, 40] });
  else if (course.points.length === 1) map.setView([course.points[0].lat, course.points[0].lon], 14);
}

// ---------------------------------------------------------------- copy and share

// Puts text on the clipboard. Without the clipboard API (an http page, an old browser) or when it
// is not allowed, selects the text on screen and tries the older copy command, and leaves it
// there to copy by hand if that fails too. Resolves true when the text was copied.
async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    el.manualWrap.hidden = true;
    return true;
  } catch {
    el.manualLabel.textContent = label;
    el.manual.value = text;
    el.manualWrap.hidden = false;
    el.manual.focus();
    el.manual.select();
    el.manual.setSelectionRange(0, text.length);   // iOS ignores select() on read-only fields
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    if (ok) el.manualWrap.hidden = true;
    return ok;
  }
}

el.copy.addEventListener("click", async () => {
  if (review(course.points).problem) return;
  if (await copyText(toWatch(course.points), "Copy this text, then paste it in the Connect IQ app:")) {
    toast("Copied. Now paste it in the Connect IQ app.");
  } else {
    toast("Your browser did not allow copying. Copy the text below.", "bad");
  }
});

// A link that opens this course: the points travel in the hash, so nothing is stored.
el.share.addEventListener("click", async () => {
  if (!course.points.length) return;
  const url = `${location.href.split("#")[0]}#${courseToHash(course)}`;
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: "Angular Nav course", text: "A course for Angular Nav", url });
      return;
    } catch (e) {
      if (e?.name === "AbortError") return;   // closed the share sheet
    }
  }
  if (await copyText(url, "Copy this link to share the course:")) {
    toast("Link copied. Anyone who opens it gets this course.");
  } else {
    toast("Your browser did not allow copying. Copy the link below.", "bad");
  }
});

// ---------------------------------------------------------------- place search

let places = [];
let placesFor = "";   // the query the shown places answer
let active = -1;

function showPop(show) {
  el.searchPop.hidden = !show;
  el.search.setAttribute("aria-expanded", show && places.length ? "true" : "false");
}

function setActive(i) {
  const items = el.searchResults.children;
  if (active >= 0 && items[active]) items[active].setAttribute("aria-selected", "false");
  active = i;
  if (i >= 0 && items[i]) {
    items[i].setAttribute("aria-selected", "true");
    el.search.setAttribute("aria-activedescendant", items[i].id);
    items[i].scrollIntoView?.({ block: "nearest" });
  } else {
    el.search.removeAttribute("aria-activedescendant");
  }
}

const SEARCH_MESSAGES = {
  searching: "Searching…",
  empty: "No places found. Try another name.",
  offline: "No connection. Search needs the internet.",
  error: "Search is not answering. Try again in a minute.",
};

function showPlaces({ status, query, results }) {
  places = status === "results" ? results : [];
  placesFor = status === "results" ? query : "";
  setActive(-1);
  el.searchResults.replaceChildren(...places.map((p, i) => {
    const li = document.createElement("li");
    li.id = `place-${i}`;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", "false");
    const name = document.createElement("span");
    name.className = "place-name";
    name.textContent = p.name;
    const detail = document.createElement("span");
    detail.className = "place-detail";
    detail.textContent = p.detail;
    li.append(name, detail);
    // pointerdown keeps the focus in the box until the choice is made
    li.addEventListener("pointerdown", (e) => e.preventDefault?.());
    li.addEventListener("click", () => choosePlace(i, true));
    return li;
  }));
  const msg = status === "results" ? "" : SEARCH_MESSAGES[status] || "";
  el.searchMsg.textContent = msg;
  el.searchMsg.className = `search-msg ${status === "offline" || status === "error" ? "bad" : ""}`;
  el.searchLive.textContent = status === "results" ? `${places.length} ${places.length === 1 ? "place" : "places"} found.` : msg;
  showPop(status !== "idle");
}

const search = createSearch({ onState: showPlaces });

function choosePlace(i, byPointer) {
  const p = places[i];
  if (!p) return;
  const animate = !reducedMotion();
  if (p.bounds) {
    const b = L.latLngBounds(p.bounds);
    if (animate) map.flyToBounds(b, { maxZoom: 15, padding: [24, 24], duration: 1 });
    else map.fitBounds(b, { maxZoom: 15, padding: [24, 24], animate: false });
  } else if (animate) map.flyTo([p.lat, p.lon], 14, { duration: 1 });
  else map.setView([p.lat, p.lon], 14, { animate: false });
  el.search.value = p.name;
  search.cancel();
  showPop(false);
  el.searchLive.textContent = `Map moved to ${p.name}.`;
  if (byPointer) el.search.blur?.();   // drop the phone keyboard so the map shows
}

// Searches run on Enter or the keyboard's search key only: Nominatim's usage policy does not allow
// searching as you type.
el.search.addEventListener("input", () => {
  el.searchClear.hidden = !el.search.value;
});
el.search.addEventListener("focus", () => {
  if (places.length) showPop(true);
});
el.search.addEventListener("keydown", (e) => {
  const open = !el.searchPop.hidden && places.length > 0;
  if (e.key === "ArrowDown" && places.length) {
    e.preventDefault();
    showPop(true);
    setActive(open ? (active + 1) % places.length : 0);
  } else if (e.key === "ArrowUp" && open) {
    e.preventDefault();
    setActive(active <= 0 ? places.length - 1 : active - 1);
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (open && active >= 0) choosePlace(active, false);
    else if (open && places.length && el.search.value.trim() === placesFor) choosePlace(0, false);
    else search.submit(el.search.value);
  } else if (e.key === "Escape") {
    if (!el.searchPop.hidden) {
      e.preventDefault();
      showPop(false);
    } else if (el.search.value) {
      e.preventDefault();
      clearSearch();
    }
  }
});
el.searchForm.addEventListener("submit", (e) => {
  e.preventDefault();
  search.submit(el.search.value);
});
el.searchForm.addEventListener("focusout", (e) => {
  if (!el.searchForm.contains?.(e.relatedTarget)) showPop(false);
});

function clearSearch() {
  el.search.value = "";
  el.searchClear.hidden = true;
  search.cancel();
  showPlaces({ status: "idle", results: [] });
}
el.searchClear.addEventListener("click", () => {
  clearSearch();
  el.search.focus();
});

// ---------------------------------------------------------------- reset

// Nothing is saved, so Reset on a course with points in it takes a second tap. The first tap arms
// it; it disarms after 4 s or on any other action.
let resetArmed = false;
let resetTimer = null;
function disarmReset() {
  clearTimeout(resetTimer);
  if (!resetArmed) return;
  resetArmed = false;
  el.resetLabel.textContent = "Reset";
  el.reset.classList.remove("armed");
  el.resetLive.textContent = "";
}

el.reset.addEventListener("click", () => {
  if (course.points.length && !resetArmed) {
    resetArmed = true;
    el.resetLabel.textContent = "Tap again to reset";
    el.reset.classList.add("armed");
    el.resetLive.textContent = "Course not saved. Activate Reset again to clear it.";
    resetTimer = setTimeout(disarmReset, RESET_ARMED_MS);
    return;
  }
  // an empty course, keeping the map where it is
  clearHash();
  open(emptyCourse());
  toast("Course reset");
});

// Any other tap, click or typing disarms Reset (edits and new courses disarm it too).
for (const type of ["click", "input"]) {
  document.addEventListener?.(type, (e) => {
    if (resetArmed && !el.reset.contains(e.target)) disarmReset();
  }, true);
}

// ---------------------------------------------------------------- course menu

function showCourseMenu() {
  disarmReset();
  el.pasteMsg.textContent = "";
  el.dialog.showModal();
}
$("open-courses").addEventListener("click", showCourseMenu);
$("close").addEventListener("click", () => el.dialog.close());

// Paste coordinates: a friend's course, sent as the text from Copy for watch (or a share link).
$("paste-empty").addEventListener("click", () => {
  showCourseMenu();
  el.pasteText.focus();
});
el.pasteText.addEventListener("input", () => {
  el.pasteMsg.textContent = "";
});
$("paste-open").addEventListener("click", () => {
  const found = courseFromText(el.pasteText.value);
  if (found.error) {
    el.pasteMsg.textContent = found.error;
    return;
  }
  el.dialog.close();
  el.pasteText.value = "";
  clearHash();
  open({ points: found.points });
  const skipped = found.skipped ? ` Skipped ${found.skipped} ${found.skipped === 1 ? "line" : "lines"} that ${found.skipped === 1 ? "was" : "were"} not a point.` : "";
  toast(`Opened ${found.points.length} points.${skipped}`, found.skipped ? "info" : "good", found.skipped ? TOAST_LONG_MS : TOAST_MS);
});

$("import").addEventListener("click", () => el.file.click());
$("import-empty").addEventListener("click", () => el.file.click());
el.file.addEventListener("change", async () => {
  const f = el.file.files[0];
  el.file.value = "";
  if (!f) return;
  el.dialog.close();
  if (f.size > MAX_FILE_BYTES) {
    toast(`That file is too big (${Math.round(f.size / 1048576)} MB). The page reads GPX files up to ${MAX_FILE_BYTES / 1048576} MB.`, "bad");
    return;
  }
  toast("Reading the file…", "info", TOAST_LONG_MS);
  // a recorded track is cut down to its corners; route points and waypoints all count
  let gpx;
  try {
    gpx = importGpx(new Uint8Array(await f.arrayBuffer()));
  } catch {
    toast("Could not read that file. Choose a GPX file.", "bad");
    return;
  }
  if (gpx.points.length < 2) {
    toast("No course points found in that file.", "bad");
    return;
  }
  clearHash();
  open({ points: gpx.points });
  toast(`Opened ${gpx.points.length} points from the file.`);
  if (gpx.thinned) {
    el.importNoteText.textContent = `That file has more points than the watch can take, so the course keeps the ${gpx.points.length} the watch would use.`;
    el.importNote.hidden = false;
  }
});

// ---------------------------------------------------------------- start

// A share link opens its course; a broken one says so and opens an empty course.
function openFromLink() {
  const found = courseFromHash(globalThis.location?.hash);
  if (!found) return false;
  if (found.error) {
    clearHash();
    if (!course) open(emptyCourse());
    toast(found.error, "bad");
    return true;
  }
  open(found.course);
  toast(`Opened a course of ${found.course.points.length} points from a link.`);
  return true;
}

globalThis.addEventListener?.("hashchange", openFromLink);
if (!openFromLink()) open(emptyCourse());
