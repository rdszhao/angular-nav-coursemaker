// The wind on the page (js/windlayer.js), run against the fake DOM and stand-in forecasts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { load } from "./support/fake-page.mjs";
import { answerWind } from "./support/fake-wind.mjs";

const FOUR = [[21.285, -157.84], [21.285, -157.805], [21.24, -157.77], [21.28, -157.73]];
const CHANNEL = [[21.09, -157.31], [21.28, -157.7]];
const LA = [[33.6, -118.4], [33.65, -118.35]];

const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const text = (p, id) => p.$(id).textContent;

async function open(points = FOUR, opts = {}) {
  const state = { down: false, pacioosDown: false, ...opts };
  const p = await load({ fetch: async (url) => {
    if (state.down) throw new TypeError("no connection");
    if (state.hold) await state.hold;
    const a = answerWind(url, state);
    return { ok: a.status === 200, status: a.status, json: async () => JSON.parse(a.body), text: async () => a.body };
  } });
  p.state = state;
  if (points.length) {
    p.log.map.at = points[0];
    await p.file("c.gpx", p.route(points));
  }
  return p;
}
async function turnOn(p) {
  await p.$("wind-toggle").click();
  await settle();
}
const models = (p) => p.$("wind-model").children.map((o) => o.textContent);
const days = (p) => p.$("wind-days").children;
const wind = (p, k = 0) => p.$("legs").children[k].children[3];
async function pick(p, id) {
  p.$("wind-model").value = id;
  await p.$("wind-model").dispatch("change");
  await settle();
}

test("no forecast is asked for until Show wind is on, nor after it is off", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await open();
  p.log.map.lookAt(21.3, -157.7);
  p.tap(21.29, -157.72);
  t.mock.timers.tick(5000);
  await settle();
  assert.deepEqual(p.log.fetches, []);
  assert.equal(p.$("wind-head").hidden, true);
  assert.equal(wind(p).hidden, true);

  await turnOn(p);
  assert.ok(p.log.fetches.length > 0);
  assert.equal(p.$("wind-toggle").getAttribute("aria-checked"), "true");
  assert.equal(p.$("wind").hidden, false);
  assert.ok(p.arrows().length > 0);

  const n = p.log.fetches.length;
  await turnOn(p);   // off again
  assert.equal(p.$("wind-toggle").getAttribute("aria-checked"), "false");
  assert.equal(p.$("wind").hidden, true);
  assert.equal(p.arrows().length, 0);
  assert.equal(wind(p).hidden, true);
  assert.equal(p.log.credits.size, 0);
  p.log.map.lookAt(21.5, -157.9);
  p.tap(21.29, -157.72);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(p.log.fetches.length, n);
});

test("turning it off while it loads leaves nothing behind", async () => {
  let go;
  const p = await open(FOUR, { hold: new Promise((r) => { go = r; }) });
  await turnOn(p);
  await p.$("wind-toggle").click();
  go();
  await settle();
  assert.equal(p.arrows().length, 0);
  assert.equal(p.log.credits.size, 0);
  assert.equal(p.$("wind-msg").hidden, true);
});

test("a course at O'ahu: the finest model, named, with the wind on each leg", async () => {
  const p = await open();
  await turnOn(p);
  assert.equal(models(p)[0], "Auto (PacIOOS O\u2019ahu, 1.7 km)");
  assert.ok(!models(p).some((m) => /HRRR|RRFS|NBM/.test(m)), "models without data here are not offered");
  assert.equal(wind(p).children[0].textContent, "10 kn");
  assert.equal(wind(p).children[1].textContent, "from ahead left", "leg 1 goes east, the wind is from 60 degrees");
  assert.equal(p.$("wind-head").hidden, false);
  assert.match(text(p, "wind-here"), /^Map middle: 10 kn from ENE$/);
  assert.match(p.arrows()[0].options.icon.html, /rotate\(240deg\).*<span>10<\/span>/, "arrows point where the wind goes");
  assert.equal(p.arrows()[0].options.interactive, false);
  assert.equal(p.log.credits.size, 2, "both sources are credited");
});

test("a course that leaves the O'ahu grid uses the next model", async () => {
  const p = await open(CHANNEL);
  await turnOn(p);
  assert.equal(models(p)[0], "Auto (PacIOOS Maui to O\u2019ahu, 2 km)");
  assert.equal(wind(p).children[0].textContent, "12 kn");
});

test("every day shows its wind; a later day is past the finest model, so Auto moves on", async () => {
  const p = await open();
  await turnOn(p);
  assert.ok(days(p).length >= 15);
  assert.match(days(p)[4].getAttribute("aria-label"), /^\w+ \d+, 12 knots from ENE$/);
  assert.equal(days(p)[4].children[3].style.background, "#d6a400");   // the arrows' colour for 12 kn
  assert.match(days(p)[4].textContent, /12ENE$/);
  assert.match(days(p)[12].textContent, /20ENE$/);
  await days(p)[4].click();
  await settle();
  assert.equal(days(p)[4].getAttribute("aria-pressed"), "true");
  assert.equal(days(p)[0].getAttribute("aria-pressed"), "false");
  assert.equal(models(p)[0], "Auto (PacIOOS Maui to O\u2019ahu, 2 km)");
  await days(p)[12].click();
  await settle();
  assert.equal(models(p)[0], "Auto (Best local model)");
  assert.equal(wind(p).children[0].textContent, "20 kn, gusts 25");
});

test("California: HRRR for 18 hours, NBM to 48, then ECMWF, then the best local model", async () => {
  const p = await open(LA);
  await turnOn(p);
  assert.equal(models(p)[0], "Auto (HRRR, 3 km)");
  for (const [k, name] of [[3, "ECMWF, 9 km"], [8, "ECMWF, 9 km"], [15, "Best local model"]]) {
    await days(p)[k].click();
    await settle();
    assert.equal(models(p)[0], `Auto (${name})`, `day ${k}`);
    assert.ok(p.arrows().length > 0);
  }
  // the change from model to model, hour by hour: 18 and 48 hours from now
  const seen = [];
  for (const d of [0, 1, 2, 3]) {
    await days(p)[d].click();
    await settle();
    for (let i = 0; i <= Number(p.$("wind-hour").max); i++) {
      p.$("wind-hour").value = String(i);
      await p.$("wind-hour").dispatch("input");
      await days(p)[d].click();   // loads at once, without the slider's wait
      await settle();
      seen.push(models(p)[0].slice(6, 10));
    }
  }
  const runs = seen.filter((m, i) => m !== seen[i - 1]);
  assert.deepEqual(runs, ["HRRR", "NBM,", "ECMW"], "in this order, with no way back");
  // the current hour and 18 more, then to 48 hours from now
  assert.equal(seen.lastIndexOf("HRRR"), 18);
  assert.equal(seen.lastIndexOf("NBM,"), 48);
  // picked by hand, HRRR goes as far as it has data
  await pick(p, "gfs_hrrr");
  await days(p)[1].click();
  await settle();
  assert.equal(p.$("wind-msg").hidden, true);
  assert.ok(p.arrows().length > 0);
});

test("another hour of a loaded day asks for nothing", async () => {
  const p = await open();
  await turnOn(p);
  await days(p)[4].click();
  await settle();
  const n = p.log.fetches.length;
  assert.equal(p.$("wind-hour").max, "23");
  p.$("wind-hour").value = "7";
  await p.$("wind-hour").dispatch("input");
  await settle();
  assert.match(text(p, "wind-time"), /, 07:00$/);
  assert.equal(p.log.fetches.length, n);
  assert.ok(p.arrows().length > 0);
});

test("a model picked by hand stays, and says when it does not reach the day or the place", async () => {
  const p = await open(LA);
  await turnOn(p);
  assert.equal(models(p)[0], "Auto (HRRR, 3 km)");
  await pick(p, "gfs_hrrr");
  assert.equal(p.$("wind-model").value, "gfs_hrrr");
  assert.ok(days(p).length <= 3);
  assert.ok(p.arrows().length > 0);

  await pick(p, "auto");
  await days(p)[8].click();
  await settle();
  await pick(p, "gfs_hrrr");
  assert.match(text(p, "wind-msg-text"), /^HRRR does not reach /);
  assert.equal(p.arrows().length, 0);

  // a course in Hawaii: HRRR has nothing there, and Auto is one tap away
  await p.file("h.gpx", p.route(FOUR));
  p.log.map.at = FOUR[0];
  await pick(p, "gfs_hrrr");
  assert.equal(text(p, "wind-msg-text"), "HRRR has no forecast here.");
  assert.equal(text(p, "wind-fix"), "Use Auto");
  await p.$("wind-fix").click();
  await settle();
  assert.equal(p.$("wind-model").value, "auto");
  assert.equal(p.$("wind-msg").hidden, true);
  assert.ok(p.arrows().length > 0);
});

test("PacIOOS down: Auto goes on with the next model and says so; Try again finds it back", async () => {
  const p = await open(FOUR, { pacioosDown: true });
  await turnOn(p);
  assert.equal(models(p)[0], "Auto (Best local model)");
  assert.match(text(p, "wind-msg-text"), /^PacIOOS O\u2019ahu is not answering, so this is Best local model\.$/);
  assert.equal(wind(p).children[0].textContent, "20 kn, gusts 25");
  p.state.pacioosDown = false;
  await p.$("wind-fix").click();
  await settle();
  assert.equal(p.$("wind-msg").hidden, true);
  assert.equal(wind(p).children[0].textContent, "10 kn");
});

test("no connection: a message and Try again; the course still works", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await open(FOUR, { down: true });
  await turnOn(p);
  assert.equal(text(p, "wind-msg-text"), "The forecast is not answering.");
  assert.equal(p.arrows().length, 0);
  p.tap(21.29, -157.72);
  t.mock.timers.tick(300);
  assert.equal(p.legs(), 4);
  p.state.down = false;
  await p.$("wind-fix").click();
  await settle();
  assert.ok(p.arrows().length > 0);
  assert.equal(p.$("wind-msg").hidden, true);
});

test("a new leg gets its wind once the course rests; panning waits too", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await open();
  await turnOn(p);
  const n = p.log.fetches.length;
  p.tap(21.31, -157.70);
  t.mock.timers.tick(300);
  assert.equal(p.legs(), 4);
  assert.equal(p.log.fetches.length, n, "nothing at once");
  t.mock.timers.tick(600);
  await settle();
  assert.equal(wind(p, 3).children[0].textContent, "10 kn");
  const m = p.log.fetches.length;
  for (let i = 1; i <= 5; i++) p.log.map.lookAt(21.27 + i * 0.03, -157.75);
  assert.equal(p.log.fetches.length, m);
  t.mock.timers.tick(600);
  await settle();
  assert.equal(p.log.fetches.length, m + 1, "one request for five moves");
});

test("with no course the map decides; panning to Maui changes the model", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const p = await open([]);
  await turnOn(p);
  assert.equal(models(p)[0], "Auto (PacIOOS O\u2019ahu, 1.7 km)");
  p.log.map.lookAt(20.8, -156.5);
  t.mock.timers.tick(600);
  await settle();
  assert.equal(models(p)[0], "Auto (PacIOOS Maui to O\u2019ahu, 2 km)");
});

test("a gust that is not above the wind is not shown", async () => {
  const p = await open(LA, { gust: 19 });
  await turnOn(p);
  assert.equal(wind(p).children[0].textContent, "20 kn");
  assert.equal(text(p, "wind-here"), "Map middle: 20 kn from ENE");
});

test("the wind stays out of the watch text and the share link", async () => {
  const p = await open();
  await turnOn(p);
  await p.$("copy").click();
  assert.equal(p.log.clipboard, "21.28500,-157.84000;21.28500,-157.80500;21.24000,-157.77000;21.28000,-157.73000");
  await p.$("share").click();
  await settle();
  assert.match(p.log.clipboard, /#p=[A-Za-z0-9_-]+$/);
});
