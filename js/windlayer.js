// The wind on the page: the Show wind switch, the model, day and hour, the arrows and moving lines on
// the map and the wind on each leg. Nothing is requested until the switch is on, and nothing is saved.

import {
  createWindData, modelById, MODELS, autoModels, hoursOf, windAt, daySummary, localTime, dayName,
  compass, relative, band, nearest, thin, middle, inBox,
} from "./wind.js";
import { createWindFlow, COLOURS } from "./windflow.js";
import { distance } from "./geo.js";

const MOVE_WAIT_MS = 600;    // the map or the course has been still this long before a request
const HOUR_WAIT_MS = 250;    // the hour slider too, when the new hour needs a request
const LEG_NEAR_M = 15000;    // wind from farther away than this is not a leg's wind
const PLACE_MOVED_M = 5000;  // the day list is read again when its place moves this far

const kn = (x) => Math.round(x);
// Some models give a gust below the wind itself: that says nothing, so it is not shown.
const gustOver = (w) => (w.gust !== null && kn(w.gust) > kn(w.speed) ? kn(w.gust) : null);
const two = (n) => String(n).padStart(2, "0");
const clock = (h) => `${two(h.hour)}:${two(h.minute)}`;

const FAILURES = {
  offline: "No connection. The forecast needs the internet.",
  busy: "The forecast service is busy. Try again in a minute.",
  error: "The forecast is not answering.",
};
const CREDIT = '<a href="https://open-meteo.com/" target="_blank" rel="noopener">Weather data by Open-Meteo.com</a>';
const CREDIT_PACIOOS = 'Wind: <a href="https://www.pacioos.hawaii.edu/" target="_blank" rel="noopener">PacIOOS</a>';

// An arrow pointing where the wind goes, with its speed in knots; a dot in a calm. dir and speed
// are numbers.
function arrowHtml(w) {
  const shape = kn(w.speed) === 0 ? '<circle cx="12" cy="12" r="4"/>' : '<path d="M12 1.5 19 11h-4.6v11.5H9.6V11H5z"/>';
  return `<div class="wind-arrow w${band(w.speed)}"><svg viewBox="0 0 24 24" aria-hidden="true" style="transform:rotate(${Math.round(w.dir + 180) % 360}deg)">${shape}</svg><span>${kn(w.speed)}</span></div>`;
}

// The colours a day goes through, from its lowest wind to its highest.
function dayColours({ low, high }) {
  const some = COLOURS.slice(band(low), band(high) + 1);
  return some.length === 1 ? some[0] : `linear-gradient(90deg, ${some.join(", ")})`;
}
const calm = () => !!globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

// map and L are Leaflet's; el holds the page's elements; points() is the course; mids() the middles
// of its legs; onLegs() redraws the leg table.
export function createWindLayer({ map, L, el, points, mids, onLegs, data = createWindData(), now = () => Date.now(), flow = createWindFlow({ map, L }) }) {
  let on = false;
  let mode = "auto";     // "auto" or a model id
  let day = null;        // the chosen day, "2026-12-24"
  let hour = null;       // the chosen hour at the place, 0 to 23
  let place = null;      // what data.place gave
  let shown = null;      // the model and hour on screen: {model, t, day, view, legs}
  let seq = 0;
  let ctl = null;
  let timer = null;
  let optionsKey = "";

  map.createPane("wind").style.zIndex = 350;   // over the tiles, under the course line
  map.getPane("wind").style.pointerEvents = "none";
  const arrows = L.layerGroup().addTo(map);
  const icons = new Map();
  const iconFor = (w) => {
    const html = arrowHtml(w);
    if (!icons.has(html)) icons.set(html, L.divIcon({ className: "", html, iconSize: [34, 42], iconAnchor: [17, 14] }));
    return icons.get(html);
  };

  // ---------------------------------------------------------------- choosing

  const centre = () => { const c = map.getCenter().wrap(); return { lat: c.lat, lon: c.lng }; };

  // the place the day list is for: the middle of the course, or of the map when there is none
  function placeWanted() {
    const pts = points();
    if (!pts.length) return centre();
    const lats = pts.map((p) => p.lat);
    const lons = pts.map((p) => p.lon);
    return middle({ lat: Math.min(...lats), lon: Math.min(...lons) }, { lat: Math.max(...lats), lon: Math.max(...lons) });
  }

  // the models that may be used now, finest first: one when it was picked by hand
  function candidates() {
    const list = mode === "auto" ? autoModels([...points(), centre()]) : [modelById(mode)];
    return list.map((model) => {
      const series = place.series.get(model.id);
      const until = mode === "auto" && model.autoHours ? now() / 1000 + model.autoHours * 3600 : Infinity;
      return { model, series, hours: series ? hoursOf(series, place.tz, now() / 1000).filter((h) => h.t <= until) : [] };
    }).filter((c) => c.hours.length);
  }

  // Every hour that can be chosen, in order, each with the finest model that has it.
  function choices() {
    const byTime = new Map();
    for (const c of candidates()) for (const h of c.hours) if (!byTime.has(h.t)) byTime.set(h.t, { ...h, ...c, hours: c.hours });
    return [...byTime.values()].sort((a, b) => a.t - b.t);
  }

  // the hour on that day nearest to the chosen one
  function pickHour(list) {
    const same = list.filter((h) => h.day === day);
    return same.reduce((best, h) => (!best || Math.abs(h.hour - hour) < Math.abs(best.hour - hour) ? h : best), null);
  }

  // ---------------------------------------------------------------- controls

  function describe(m) {
    return m.km ? `${m.name}, ${m.km} km` : m.name;
  }

  function showModels(list, pick) {
    const spots = [...points(), centre()];
    const covers = MODELS.filter((m) => (place.series.has(m.id) || place.failed.has(m.id))
      && (!m.box || spots.every((s) => inBox(m.box, s.lat, s.lon))));
    if (mode !== "auto" && !covers.some((m) => m.id === mode)) covers.push(modelById(mode));
    const rows = [["auto", mode === "auto" && pick ? `Auto (${describe(pick.model)})` : "Auto"], ...covers.map((m) => {
      const s = place.series.get(m.id);
      const hs = s ? hoursOf(s, place.tz, now() / 1000) : [];
      const n = hs.length ? Math.max(1, Math.round((hs.at(-1).t - hs[0].t) / 86400)) : 0;
      const reach = n ? `${n} ${n === 1 ? "day" : "days"}` : place.failed.has(m.id) ? "not answering" : "no data here";
      return [m.id, `${describe(m)}, ${reach}`];
    })];
    const key = JSON.stringify(rows);
    if (key !== optionsKey) {
      optionsKey = key;
      el.windModel.replaceChildren(...rows.map(([value, text]) => {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = text;
        return o;
      }));
    }
    el.windModel.value = mode;
  }

  let dayInView = null;
  function showDays(list) {
    const names = [...new Set(list.map((h) => h.day))];
    while (el.windDays.children.length > names.length) el.windDays.lastElementChild.remove();
    names.forEach((name, i) => {
      const sum = daySummary(list.filter((h) => h.day === name));
      let b = el.windDays.children[i];
      if (!b) {
        b = document.createElement("button");
        b.type = "button";
        b.className = "wind-day";
        b.append(...["name", "speed", "from", "bar"].map((c) => Object.assign(document.createElement("span"), { className: `wd-${c}` })));
        b.addEventListener("click", () => {
          day = b.dataset.day;
          refresh();
        });
        el.windDays.appendChild(b);
      }
      b.dataset.day = name;
      b.setAttribute("aria-pressed", name === day ? "true" : "false");
      const range = sum ? (kn(sum.low) === kn(sum.high) ? `${kn(sum.low)}` : `${kn(sum.low)}\u2013${kn(sum.high)}`) : "";
      b.setAttribute("aria-label", sum ? `${dayName(name)}, ${range.replace("\u2013", " to ")} knots from ${compass(sum.dir)}` : dayName(name));
      b.children[3].style.background = sum ? dayColours(sum) : "";
      [dayName(name), range, sum ? compass(sum.dir) : ""].forEach((text, k) => {
        if (b.children[k].textContent !== text) b.children[k].textContent = text;
      });
      // a day chosen near the edge moves to the middle, so the days after it come into reach
      if (name === day && dayInView !== day) {
        dayInView = day;
        const row = el.windDays;
        row.scrollTo?.({ left: b.offsetLeft - (row.clientWidth - b.offsetWidth) / 2, behavior: calm() ? "auto" : "smooth" });
      }
    });
  }

  function showHours(list, pick) {
    const same = list.filter((h) => h.day === day);
    el.windHour.max = String(Math.max(0, same.length - 1));
    el.windHour.value = String(Math.max(0, same.indexOf(pick)));
    el.windHour.disabled = same.length < 2;
    const text = pick ? `${dayName(pick.day)}, ${clock(pick)}` : "";
    el.windTime.textContent = text;
    el.windHour.setAttribute("aria-valuetext", text);
  }

  // A message with one way out of it: {text, action, run}. No text clears it.
  let fix = null;
  function message(text = "", action = "", run = null) {
    if (el.windMsgText.textContent !== text) el.windMsgText.textContent = text;
    el.windMsg.hidden = !text;
    el.windFix.textContent = action;
    el.windFix.hidden = !action;
    fix = run;
  }
  const useAuto = () => {
    mode = "auto";
    refresh();
  };
  const tryAgain = () => {
    place = null;
    refresh();
  };

  function busy(yes) {
    if (yes) {
      el.wind.setAttribute("aria-busy", "true");
      el.windHere.textContent = "Loading wind\u2026";
    } else el.wind.removeAttribute("aria-busy");
  }

  // ---------------------------------------------------------------- drawing

  function clearArrows() {
    if (!shown) return;
    shown = null;
    arrows.clearLayers();
    flow.clear();
    onLegs();
  }

  function draw() {
    arrows.clearLayers();
    flow.show(shown.view.map((s) => ({ lat: s.lat, lon: s.lon, ...windAt(s, shown.t) })).filter((s) => s.speed !== undefined));
    const c = centre();
    for (const s of thin(shown.view, map.getZoom())) {
      const w = windAt(s, shown.t);
      if (!w) continue;
      // on the copy of the world the map shows
      const lon = s.lon + 360 * Math.round((map.getCenter().lng - s.lon) / 360);
      arrows.addLayer(L.marker([s.lat, lon], { icon: iconFor(w), pane: "wind", interactive: false, keyboard: false }));
    }
    const here = nearest(shown.view, c.lat, c.lon);
    const w = here && windAt(here, shown.t);
    el.windHere.textContent = w
      ? `Map middle: ${kn(w.speed)} kn from ${compass(w.dir)}${gustOver(w) === null ? "" : `, gusts ${gustOver(w)}`}`
      : "No wind data in the middle of the map";
    onLegs();
  }

  let pacioosCredit = false;
  function credit(model) {
    const want = on && model?.source === "pacioos";
    if (want === pacioosCredit) return;
    pacioosCredit = want;
    if (want) map.attributionControl?.addAttribution(CREDIT_PACIOOS);
    else map.attributionControl?.removeAttribution(CREDIT_PACIOOS);
  }

  // ---------------------------------------------------------------- one pass over everything

  // Shows the current choices, asking only for what is not here yet. A newer pass cancels it.
  async function refresh() {
    clearTimeout(timer);
    if (!on) return;
    const mine = ++seq;
    ctl?.abort();
    ctl = new AbortController();
    const { signal } = ctl;
    const late = () => mine !== seq;
    // a wait shorter than a frame or so is an answer from memory: no "Loading" flash
    const wait = setTimeout(() => { if (!late()) busy(true); }, 60);
    try {
      const at = placeWanted();
      if (!place || !data.fresh(place) || distance(place.at, at) > PLACE_MOVED_M) {
        const p = await data.place(at, signal);
        if (late()) return;
        place = p;
      }
      for (;;) {
        const list = choices();
        if (hour === null) hour = localTime(now() / 1000, place.tz).hour;
        const dayWanted = day;
        if (day === null || (list.length && day < list[0].day)) day = list[0]?.day ?? null;
        const pick = pickHour(list);
        showModels(list, pick);
        showDays(list);
        showHours(list, pick);
        credit(pick?.model);
        if (!pick) {
          clearArrows();
          el.windHere.textContent = "";
          const name = mode === "auto" ? "" : modelById(mode).name;
          if (list.length) message(`${name || "The forecast"} does not reach ${dayName(dayWanted)}. Choose another day.`, name && "Use Auto", useAuto);
          else if (name && place.failed.has(mode)) message(`${name} is not answering.`, "Try again", tryAgain);
          else if (name) message(`${name} has no forecast here.`, "Use Auto", useAuto);
          else message(FAILURES.error, "Try again", tryAgain);
          return;
        }
        // never leave another hour's or model's arrows under this one's name while it loads
        if (shown && (shown.model !== pick.model || shown.day !== pick.day)) clearArrows();
        else if (shown && shown.t !== pick.t) {
          shown.t = pick.t;
          draw();
        }
        const b = map.getBounds();
        try {
          const field = await data.field({
            model: pick.model, day: pick.day, tz: place.tz, hours: pick.hours.filter((h) => h.day === pick.day),
            bounds: { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() },
            zoom: map.getZoom(), mids: mids(),
          }, signal);
          if (late()) return;
          shown = { model: pick.model, t: pick.t, day: pick.day, ...field };
        } catch (e) {
          if (late()) return;
          if (mode !== "auto" || pick.model.source !== "pacioos") throw e;
          place.failed.add(pick.model.id);     // Auto goes on with the next model
          place.series.delete(pick.model.id);
          continue;
        }
        draw();
        const lost = mode === "auto" && autoModels([...points(), centre()]).find((m) => place.failed.has(m.id));
        const wished = pick.hour !== hour && !(pick.t === list[0].t && hour < pick.hour);
        if (lost) message(`${lost.name} is not answering, so this is ${pick.model.name}.`, "Try again", tryAgain);
        else if (wished) message(`${pick.model.name} has no forecast for ${two(hour)}:00 that day. This is ${clock(pick)}.`);
        else message();
        return;
      }
    } catch (e) {
      if (late() || e?.name === "AbortError") return;
      clearArrows();
      el.windHere.textContent = "";
      message(FAILURES[e?.kind] || FAILURES.error, "Try again", tryAgain);
    } finally {
      clearTimeout(wait);
      if (!late()) busy(false);
    }
  }

  function later(ms) {
    clearTimeout(timer);
    if (on) timer = setTimeout(refresh, ms);
  }

  // ---------------------------------------------------------------- the user

  function set(want) {
    if (want === on) return;
    on = want;
    el.windToggle.setAttribute("aria-checked", on ? "true" : "false");
    el.wind.hidden = !on;
    if (on) {
      map.attributionControl?.addAttribution(CREDIT);
      map.invalidateSize({ pan: false });
      refresh();
      return;
    }
    clearTimeout(timer);
    seq++;
    ctl?.abort();
    busy(false);
    message();
    el.windHere.textContent = "";
    credit(null);
    map.attributionControl?.removeAttribution(CREDIT);
    shown = null;
    arrows.clearLayers();
    flow.clear();
    onLegs();
    map.invalidateSize({ pan: false });
  }

  el.windToggle.addEventListener("click", () => set(!on));
  el.windModel.addEventListener("change", () => {
    mode = el.windModel.value;
    refresh();
  });
  el.windHour.addEventListener("input", () => {
    if (!place) return;
    const same = choices().filter((h) => h.day === day);
    const pick = same[Number(el.windHour.value)];
    if (!pick) return;
    hour = pick.hour;
    el.windTime.textContent = `${dayName(pick.day)}, ${clock(pick)}`;
    el.windHour.setAttribute("aria-valuetext", el.windTime.textContent);
    if (shown && shown.model === pick.model && shown.day === pick.day) refresh();   // from memory
    else {
      // another model or day has to load: wait until the slider rests
      seq++;
      ctl?.abort();
      clearArrows();
      later(HOUR_WAIT_MS);
    }
  });
  el.windFix.addEventListener("click", () => fix?.());
  map.on("moveend", () => later(MOVE_WAIT_MS));

  return {
    get on() { return on; },
    courseChanged: () => later(MOVE_WAIT_MS),
    // The wind on a leg from a to b along bearing, or null while there is none to show.
    legWind(a, b, bearing) {
      if (!on || !shown) return null;
      const m = middle(a, b);
      const s = nearest(shown.legs, m.lat, m.lon);
      // a leg just made has no sample of its own until the next pass
      const w = s && distance(m, { lat: s.qlat, lon: s.qlon }) < LEG_NEAR_M && windAt(s, shown.t);
      return w ? { speed: kn(w.speed), gust: gustOver(w), side: relative(w.dir, bearing) } : null;
    },
  };
}
