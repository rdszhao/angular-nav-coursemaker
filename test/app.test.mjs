// The page's wiring (js/app.js), run against a fake DOM and Leaflet (test/support/fake-page.mjs).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { load } from "./support/fake-page.mjs";

const timers = (t) => t.mock.timers.enable({ apis: ["setTimeout"] });
const settle = () => new Promise((r) => setImmediate(r));

// The page opens empty; most tests start from this 4-point course, opened from a GPX file.
const FOUR = [[21.285, -157.84], [21.285, -157.805], [21.24, -157.77], [21.28, -157.73]];
async function loadCourse(opts) {
  const p = await load(opts);
  await p.file("Test course.gpx", p.route(FOUR));
  return p;
}

test("opens with an empty course; the first tap makes waypoint 1", async (t) => {
  timers(t);
  const p = await load();
  assert.equal(p.markers().length, 0);
  assert.equal(p.legs(), 0);
  assert.equal(p.$("empty").hidden, false, "the empty state shows");
  assert.equal(p.$("undo").disabled, true);
  assert.deepEqual(p.log.view.center, [21.27, -157.79], "the map opens on O'ahu");
  p.tap(21.3, -157.8);
  t.mock.timers.tick(300);
  assert.deepEqual(p.markers().map((m) => m.options.title), ["Waypoint 1"]);
  assert.equal(p.$("empty").hidden, true);
  p.tap(21.31, -157.79);
  t.mock.timers.tick(300);
  assert.deepEqual(p.markers().map((m) => m.options.title), ["Waypoint 1", "Waypoint 2"]);
});

test("the empty state invites the first tap", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const empty = html.slice(html.indexOf('id="empty"'), html.indexOf("</div>", html.indexOf('id="empty"') + 600));
  assert.match(empty, /<h2>Tap anywhere on the map to begin a course!<\/h2>/);
  assert.match(empty, /id="import-empty"/, "Open GPX file stays");
  assert.doesNotMatch(html, /example-note|Example course/);
});

test("a tap adds a point after a short wait; a double-tap does not", async (t) => {
  timers(t);
  const p = await load();
  p.tap(21.3, -157.8);
  assert.equal(p.markers().length, 0);
  t.mock.timers.tick(300);
  assert.equal(p.markers().length, 1);
  p.tap(21.31, -157.8);
  p.tap(21.31, -157.8);
  p.dblclick();
  t.mock.timers.tick(300);
  assert.equal(p.markers().length, 1);
});

test("a tap in another copy of the world adds the point at its real longitude", async (t) => {
  timers(t);
  const p = await load();
  p.tap(21.3, -157.8 + 360);
  t.mock.timers.tick(300);
  const m = p.markers().at(-1).getLatLng();
  assert.equal(m.lng, -157.8);
  assert.equal(p.log.mapOptions.worldCopyJump, true);
});

test("editing only adds or moves the markers that changed", async (t) => {
  timers(t);
  const p = await loadCourse();
  const made = p.log.markers.length;
  p.tap(21.3, -157.8);
  t.mock.timers.tick(300);
  assert.equal(p.log.markers.length, made + 1, "one new marker, not a rebuild");
  const first = p.markers()[0];
  const moves = first.moves;
  p.markers()[2].dragTo(21.25, -157.78);
  assert.equal(first.moves, moves, "the start marker did not move");
  assert.equal(p.log.markers.length, made + 1);
  p.$("undo").click();
  p.$("undo").click();
  assert.equal(p.markers().length, 4);
  assert.equal(p.legs(), 3);
});

test("a marker being dragged is not moved back by a tap that lands meanwhile", async (t) => {
  timers(t);
  const p = await loadCourse();
  p.tap(21.3, -157.8);
  const m = p.markers()[1];
  m.fire("dragstart");
  const moves = m.moves;
  t.mock.timers.tick(300);   // the tap adds its point while the drag is under way
  assert.equal(m.moves, moves);
  m.fire("dragend");
});

test("markers are named for screen readers", async (t) => {
  timers(t);
  const p = await loadCourse();
  assert.deepEqual(p.markers().map((m) => m.options.title), ["Waypoint 1", "Waypoint 2", "Waypoint 3", "Waypoint 4"]);
});

test("every waypoint is numbered 1 to N in the same look; a skipped point is a grey dot with no number", async (t) => {
  timers(t);
  const p = await load();
  // the second point is 5 m from the first, so the watch skips it
  await p.file("near.gpx", p.route([[21.285, -157.84], [21.285, -157.83995], [21.285, -157.805], [21.24, -157.77]]));
  const ms = p.markers();
  assert.deepEqual(ms.map((m) => m.options.title), ["Waypoint 1", "Skipped point", "Waypoint 2", "Waypoint 3"]);
  assert.deepEqual(ms.map((m) => m.options.icon.html), [
    '<div class="mk wp">1</div>', '<div class="mk dropped"></div>', '<div class="mk wp">2</div>', '<div class="mk wp">3</div>',
  ]);
  assert.deepEqual(p.$("legs").children.map((tr) => tr.children[0].textContent), ["1 → 2", "2 → 3"]);
});

test("undo after the first tap goes back to the empty course", async (t) => {
  timers(t);
  const p = await load();
  p.tap(21.3, -157.8);
  t.mock.timers.tick(300);
  assert.equal(p.markers().length, 1);
  p.$("undo").click();
  assert.equal(p.markers().length, 0);
  assert.equal(p.$("empty").hidden, false);
  assert.equal(p.$("undo").disabled, true);
});

test("a tap waiting to be added is dropped when the course is reset", async (t) => {
  timers(t);
  const p = await load();
  p.tap(21.3, -157.8);
  await p.$("reset").click();               // an empty course resets with one tap
  t.mock.timers.tick(300);
  assert.equal(p.markers().length, 0);
});

test("Reset on an empty course takes one tap", async (t) => {
  timers(t);
  const p = await load();
  await p.$("reset").click();
  assert.equal(p.markers().length, 0);
  assert.equal(p.toast(), "Course reset");
  await p.$("reset").click();
  assert.equal(p.$("reset").className.includes("armed"), false, "an empty course is not armed");
  assert.equal(p.toast(), "Course reset");
});

test("Reset on an edited course needs a second tap, then empties it and keeps the map view", async (t) => {
  timers(t);
  const p = await loadCourse();
  t.mock.timers.tick(4000);                 // the "Opened" toast goes
  p.tap(21.3, -157.8);
  t.mock.timers.tick(300);
  const view = p.log.view;
  const fitted = p.log.fitted;
  await p.$("reset").click();
  assert.equal(p.$("reset-label").textContent, "Tap again to reset");
  assert.ok(p.$("reset").classList.contains("armed"), "styled as a warning");
  assert.match(p.$("reset-live").textContent, /again/, "announced to screen readers");
  assert.equal(p.markers().length, 5, "the first tap clears nothing");
  assert.equal(p.toast(), "");
  await p.$("reset").click();
  assert.equal(p.markers().length, 0, "the second tap clears the course");
  assert.equal(p.$("empty").hidden, false);
  assert.equal(p.toast(), "Course reset");
  assert.equal(p.$("reset-label").textContent, "Reset");
  assert.equal(p.$("reset").classList.contains("armed"), false);
  assert.equal(p.$("courses").open, false, "no dialog opened");
  assert.equal(p.log.view, view, "the map did not move");
  assert.equal(p.log.fitted, fitted);
  assert.equal(p.$("undo").disabled, true);
});

test("an armed Reset disarms after 4 s, and an old timer does not cut a new arming short", async (t) => {
  timers(t);
  const p = await loadCourse();
  p.tap(21.3, -157.8);
  t.mock.timers.tick(300);
  await p.$("reset").click();               // armed; its 4 s timer starts
  t.mock.timers.tick(4100);
  assert.equal(p.$("reset-label").textContent, "Reset");
  assert.equal(p.$("reset").classList.contains("armed"), false);
  await p.$("reset").click();               // armed again
  assert.equal(p.markers().length, 5);
  t.mock.timers.tick(1000);
  await p.$("units").click();               // any other action disarms
  assert.equal(p.$("reset-label").textContent, "Reset");
  t.mock.timers.tick(1000);
  await p.$("reset").click();               // armed again at 2 s
  t.mock.timers.tick(2500);                 // the first timer would have fired at 4 s
  assert.equal(p.$("reset-label").textContent, "Tap again to reset");
  await p.$("reset").click();
  assert.equal(p.markers().length, 0);
});

test("an armed Reset disarms on any other action", async (t) => {
  timers(t);
  const p = await loadCourse();
  p.tap(21.3, -157.8);
  t.mock.timers.tick(300);
  await p.$("reset").click();
  await p.$("open-courses").click();
  assert.equal(p.$("reset-label").textContent, "Reset");
  await p.$("close").click();
  await p.$("reset").click();
  p.tap(21.31, -157.8);                     // a map tap: the edit disarms it
  t.mock.timers.tick(300);
  assert.equal(p.$("reset-label").textContent, "Reset");
  await p.$("reset").click();
  await p.$("undo").click();
  assert.equal(p.$("reset-label").textContent, "Reset");
  assert.equal(p.markers().length, 5, "nothing was reset");
});

test("copy puts the watch text on the clipboard", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("copy").click();
  assert.equal(p.log.clipboard, "21.28500,-157.84000;21.28500,-157.80500;21.24000,-157.77000;21.28000,-157.73000");
  assert.match(p.toast(), /^Copied/);
});

test("copy without the clipboard API falls back to the copy command", async (t) => {
  timers(t);
  const p = await loadCourse({ clipboard: "none", execCommand: true });
  await p.$("copy").click();
  assert.equal(p.log.execCommand, "copy");
  assert.match(p.toast(), /^Copied/);
  assert.equal(p.$("manual-wrap").hidden, true);
});

test("copy refused everywhere shows the text to copy by hand", async (t) => {
  timers(t);
  const p = await loadCourse({ clipboard: "deny", execCommand: false });
  await p.$("copy").click();
  assert.equal(p.$("manual-wrap").hidden, false);
  assert.match(p.$("manual").value, /^21\.28500,-157\.84000;/);
  assert.match(p.toast(), /did not allow copying/);
  assert.match(p.$("manual-label").textContent, /paste it in the Connect IQ app/);
});

test("'Copied.' does not carry over to a course opened afterwards", async (t) => {
  timers(t);
  const p = await load();
  await p.$("copy").click();
  await p.file("route.gpx", p.route([[21.3, -157.8], [21.4, -157.8]]));
  assert.match(p.status(), /fits the watch setting/);
});

test("adding my position to an empty course confirms it and keeps the warning", async (t) => {
  timers(t);
  const p = await load();
  await p.$("reset").click();
  await p.$("here").click();
  p.log.geo[0].ok({ coords: { latitude: 21.3, longitude: -157.8, accuracy: 7.4 } });
  assert.match(p.toast(), /Added a point at your position \(within 7 m\)/);
  assert.match(p.status(), /Add at least 2 points/);
  assert.equal(p.markers().length, 1);
});

test("a position that arrives after the course changed is not added", async (t) => {
  timers(t);
  const p = await load();
  await p.$("here").click();
  await p.$("reset").click();
  p.log.geo[0].ok({ coords: { latitude: 21.3, longitude: -157.8, accuracy: 5 } });
  assert.equal(p.markers().length, 0);
  assert.equal(p.$("here").disabled, false);
});

test("a location request that never answers gives the button back", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("here").click();
  assert.equal(p.$("here").disabled, true);
  t.mock.timers.tick(31000);
  assert.equal(p.$("here").disabled, false);
  // a late answer is then ignored
  p.log.geo[0].ok({ coords: { latitude: 21.3, longitude: -157.8, accuracy: 5 } });
  assert.equal(p.markers().length, 4);
});

test("a GPX route opens with all its points", async (t) => {
  timers(t);
  const p = await load();
  await p.file("Molokai.gpx", p.route([[21.285, -157.84], [21.2851, -157.8225], [21.285, -157.805]]));
  assert.equal(p.legs(), 2);
  assert.equal(p.$("courses").open, false);
});

test("a file that cannot be read says so", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.file("x.gpx", "", { fail: true });
  assert.match(p.toast(), /Could not read that file/);
  assert.equal(p.markers().length, 4);
});

test("a file too big to read on a phone is refused before reading", async (t) => {
  timers(t);
  const p = await load();
  await p.file("huge.gpx", p.route([[21.3, -157.8], [21.4, -157.8]]), { size: 500 * 1024 * 1024, fail: true });
  assert.match(p.toast(), /too big/);
});

test("a route of more points than the watch can take is cut to the watch's waypoints, and says so", async (t) => {
  timers(t);
  const p = await load();
  const many = Array.from({ length: 5000 }, (_, i) => [21.3 + (i % 2) * 0.0005, -157.9 + i * 0.0003]);
  await p.file("big.gpx", p.route(many));
  assert.ok(p.markers().length <= 501, `${p.markers().length} markers`);
  assert.equal(p.$("import-note").hidden, false);
  assert.match(p.$("import-note-text").textContent, /more points than the watch can take/);
  p.tap(21.35, -157.8);
  t.mock.timers.tick(300);
  assert.equal(p.$("import-note").hidden, true, "the note goes once the course is edited");
});

test("a course of over 64 waypoints notes that the watch thins it", async (t) => {
  timers(t);
  const p = await load();
  assert.equal(p.$("small-note").hidden, true);
  const line = Array.from({ length: 200 }, (_, i) => [21.3, -157.8 + i * 30 / 103600]);
  await p.file("long.gpx", p.route(line));
  assert.equal(p.$("small-note").hidden, false);
  assert.match(p.$("small-note").textContent, /at most 64/);
  assert.equal(p.$("copy").disabled, false);
});

test("without Leaflet (offline) the page says the map could not load", async (t) => {
  timers(t);
  const p = await load({ leaflet: false });
  assert.match(p.status(), /map could not load/i);
});

test("a drag that ends after the course was replaced does not edit the new course", async (t) => {
  timers(t);
  const p = await loadCourse();
  const m = p.markers()[1];
  m.fire("dragstart");
  await p.file("route.gpx", p.route([[21.3, -157.8], [21.4, -157.8]]));
  m.fire("dragend");
  assert.equal(p.$("undo").disabled, true, "nothing was edited");
  assert.equal(p.markers()[1].getLatLng().lat, 21.4);
});

test("new markers are made with their final look (no default icon first)", async (t) => {
  timers(t);
  const p = await load();
  for (const m of p.log.markers) assert.ok(m.options.icon && m.options.title, "made with an icon and a title");
});

// ---------------------------------------------------------------- new features

test("a course with no points shows the empty state, not the leg table", async (t) => {
  timers(t);
  const p = await loadCourse();
  assert.equal(p.$("empty").hidden, true);
  await p.$("reset").click();
  await p.$("reset").click();
  assert.equal(p.$("empty").hidden, false);
  assert.equal(p.$("leg-table").hidden, true);
  assert.equal(p.$("share").disabled, true);
  assert.equal(p.$("reverse").disabled, true);
});

test("a tap on the course line inserts a point into that leg, and undo takes it out", async (t) => {
  timers(t);
  const p = await loadCourse();
  p.hitLine().fire("click");
  p.tap(21.262, -157.787);   // on the second leg
  t.mock.timers.tick(300);
  assert.equal(p.markers().length, 5);
  assert.equal(p.markers()[2].getLatLng().lat, 21.262);
  assert.deepEqual(p.markers().map((m) => m.options.title), ["Waypoint 1", "Waypoint 2", "Waypoint 3", "Waypoint 4", "Waypoint 5"]);
  // the next tap off the line goes on the end again
  p.tap(21.3, -157.7);
  t.mock.timers.tick(300);
  assert.equal(p.markers()[5].getLatLng().lat, 21.3);
  p.$("undo").click();
  p.$("undo").click();
  assert.equal(p.markers().length, 4);
  assert.equal(p.markers()[2].getLatLng().lat, 21.24);
});

test("a double-tap on the course line zooms and adds nothing", async (t) => {
  timers(t);
  const p = await loadCourse();
  p.hitLine().fire("click");
  p.tap(21.262, -157.787);
  p.hitLine().fire("click");
  p.tap(21.262, -157.787);
  p.dblclick();
  t.mock.timers.tick(300);
  assert.equal(p.markers().length, 4);
});

test("reverse turns the course around, and undo puts it back", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("reverse").click();
  assert.equal(p.markers()[0].getLatLng().lng, -157.73);
  assert.equal(p.markers()[3].getLatLng().lng, -157.84);
  assert.match(p.toast(), /Reversed/);
  await p.$("undo").click();
  assert.equal(p.markers()[0].getLatLng().lng, -157.84);
  assert.equal(p.$("undo").disabled, true);
});

test("units change the leg table and total, not the course", async (t) => {
  timers(t);
  const p = await loadCourse();
  const firstLeg = () => p.$("legs").children[0].children[1].textContent;
  assert.match(firstLeg(), /^3\.63 km$/);
  const km = Number(p.$("total-value").textContent);
  p.$("unit-nm").checked = true;
  await p.$("unit-nm").dispatch("change");
  assert.match(firstLeg(), / NM$/);
  assert.equal(p.$("total-unit").textContent, "NM");
  assert.ok(Math.abs(Number(p.$("total-value").textContent) - km / 1.852) < 0.01);
  p.$("unit-nm").checked = false;
  p.$("unit-mi").checked = true;
  await p.$("unit-mi").dispatch("change");
  assert.match(firstLeg(), / mi$/);
  assert.equal(p.$("undo").disabled, true, "not an edit");
});

test("share link copies a link that opens the same course", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("share").click();
  assert.match(p.log.clipboard, /^https:\/\/example\.test\/angular-nav-coursemaker\/#p=[A-Za-z0-9_-]+$/);
  assert.match(p.toast(), /Link copied/);
  const link = p.log.clipboard;
  const q = await load({ hash: link.slice(link.indexOf("#")) });
  assert.deepEqual(q.markers().map((m) => [m.getLatLng().lat, m.getLatLng().lng]), [[21.285, -157.84], [21.285, -157.805], [21.24, -157.77], [21.28, -157.73]]);
  assert.equal(q.$("undo").disabled, true);
  assert.match(q.toast(), /from a link/);
});

test("share link uses the share sheet when there is one; closing it does nothing", async (t) => {
  timers(t);
  const p = await loadCourse({ share: "ok" });
  await p.$("share").click();
  assert.equal(p.log.shared.title, "Angular Nav course");
  assert.match(p.log.shared.url, /#p=[A-Za-z0-9_-]+$/);
  assert.equal(p.log.clipboard, null);
  const q = await loadCourse({ share: "cancel" });
  await q.$("share").click();
  assert.equal(q.log.clipboard, null);
});

test("editing a course from a link drops the link from the address bar", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("share").click();
  const link = p.log.clipboard;
  const q = await load({ hash: link.slice(link.indexOf("#")) });
  assert.equal(q.log.replaced.length, 0);
  q.tap(21.3, -157.7);
  t.mock.timers.tick(300);
  assert.equal(q.log.replaced.at(-1), "/angular-nav-coursemaker/");
});

test("a broken link opens an empty course and says why", async (t) => {
  timers(t);
  const p = await load({ hash: "#n=x&p=!!!" });
  assert.equal(p.markers().length, 0);
  assert.match(p.toast(), /broken/);
  assert.equal(p.log.replaced.at(-1), "/angular-nav-coursemaker/");
});

test("a link opened while the page is open replaces the course", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("share").click();
  const link = p.log.clipboard;
  p.tap(21.3, -157.7);
  t.mock.timers.tick(300);
  p.goTo(link.slice(link.indexOf("#")));
  assert.equal(p.markers().length, 4);
});

test("locate me moves the map and adds no point", async (t) => {
  timers(t);
  const p = await load();
  assert.ok(p.log.controls.some((c) => c.container && c.container.children.includes(p.$("locate"))), "the button is in a map control");
  await p.$("locate").click();
  assert.equal(p.$("locate").disabled, true);
  p.log.geo[0].ok({ coords: { latitude: 21.4, longitude: -157.7, accuracy: 9 } });
  assert.deepEqual(p.log.view.center, [21.4, -157.7]);
  assert.equal(p.markers().length, 0);
  assert.equal(p.$("undo").disabled, true);
  assert.equal(p.$("locate").disabled, false);
  assert.equal(p.log.extraMarkers.length, 1, "a dot shows where you are");
});

test("locate me without permission says so", async (t) => {
  timers(t);
  const p = await load();
  await p.$("locate").click();
  p.log.geo[0].err({ code: 1 });
  assert.match(p.toast(), /Location not available/);
});

test("place search shows results and choosing one flies the map there", async (t) => {
  timers(t);
  const answer = [{ name: "Kailua Beach Park", display_name: "Kailua Beach Park, Kailua, Hawaii", lat: "21.397", lon: "-157.727", boundingbox: ["21.39", "21.40", "-157.73", "-157.72"] }];
  const p = await load({ fetch: async () => ({ ok: true, json: async () => answer }) });
  p.$("search").value = "Kailua beach";
  await p.$("search").dispatch("input");
  await p.$("search").dispatch("keydown", { key: "Enter", preventDefault() {} });
  t.mock.timers.tick(1000);
  await new Promise((r) => setImmediate(r));
  assert.equal(p.log.fetches.length, 1);
  assert.match(p.log.fetches[0], /nominatim\.openstreetmap\.org\/search\?format=jsonv2&q=Kailua%20beach&limit=6/);
  assert.equal(p.$("search-results").children.length, 1);
  assert.equal(p.$("search-pop").hidden, false);
  assert.equal(p.$("search").getAttribute("aria-expanded"), "true");
  await p.$("search").dispatch("keydown", { key: "ArrowDown", preventDefault() {} });
  assert.equal(p.$("search").getAttribute("aria-activedescendant"), "place-0");
  await p.$("search").dispatch("keydown", { key: "Enter", preventDefault() {} });
  assert.deepEqual(p.log.fitted, [[21.39, -157.73], [21.4, -157.72]]);
  assert.equal(p.$("search-pop").hidden, true);
  assert.equal(p.markers().length, 0, "searching adds no point");
});

test("place search offline says it needs a connection", async (t) => {
  timers(t);
  const p = await load();   // fetch throws
  navigator.onLine = false;
  p.$("search").value = "Kailua";
  await p.$("search").dispatch("input");
  await p.$("search").dispatch("keydown", { key: "Enter", preventDefault() {} });
  t.mock.timers.tick(1000);
  await new Promise((r) => setImmediate(r));
  assert.match(p.$("search-msg").textContent, /No connection/);
  assert.match(p.$("search-live").textContent, /No connection/);
});

test("toasts go away by themselves; warnings stay", async (t) => {
  timers(t);
  const p = await load();
  await p.file("route.gpx", p.route([[21.285, -157.84], [21.285, -157.84]]));
  assert.match(p.status(), /too close together/);
  assert.notEqual(p.toast(), "");
  t.mock.timers.tick(10000);
  assert.equal(p.toast(), "");
  assert.match(p.status(), /too close together/);
});

// ---------------------------------------------------------------- no course names

test("courses have no name: the header has a title, not a name field", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /id="name"/);
  assert.match(html, /<h1 class="title">Angular Nav Coursemaker<\/h1>/);
});

test("an older link with a name still opens its course", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("share").click();
  const hash = p.log.clipboard.slice(p.log.clipboard.indexOf("#")).replace("#p=", "#n=Old%20name&p=");
  const q = await load({ hash });
  assert.equal(q.markers().length, 4);
  assert.match(q.toast(), /4 points from a link/);
});

// ---------------------------------------------------------------- folding the panel

test("the panel folds to one bar and opens again; the map is told its size changed", async (t) => {
  timers(t);
  const p = await loadCourse();
  const fold = p.$("fold");
  await fold.click();
  assert.equal(p.$("panel").classList.contains("folded"), true);
  assert.equal(fold.getAttribute("aria-expanded"), "false");
  assert.equal(p.$("fold-label").textContent, "Show panel");
  assert.equal(p.log.resized, 1);
  assert.deepEqual(p.log.resizeOptions, { pan: false });
  assert.match(p.$("fold-summary").textContent, /^\d+\.\d\d km · 3 legs$/);
  // edits go on while folded, and the bar keeps count
  p.tap(21.3, -157.7);
  t.mock.timers.tick(300);
  assert.equal(p.$("panel").classList.contains("folded"), true);
  assert.match(p.$("fold-summary").textContent, /· 4 legs$/);
  await fold.click();
  assert.equal(p.$("panel").classList.contains("folded"), false);
  assert.equal(fold.getAttribute("aria-expanded"), "true");
  assert.equal(p.$("fold-label").textContent, "Hide panel");
  assert.equal(p.log.resized, 2);
});

test("the folded bar says when there is no course yet", async (t) => {
  timers(t);
  const p = await load();
  assert.equal(p.$("fold-summary").textContent, "No course yet");
  p.tap(21.3, -157.8);
  t.mock.timers.tick(300);
  assert.equal(p.$("fold-summary").textContent, "1 point");
});

// ---------------------------------------------------------------- paste coordinates

async function paste(p, text) {
  p.$("paste-text").value = text;
  await p.$("paste-open").click();
}

test("pasted coordinates open as the course", async (t) => {
  timers(t);
  const p = await loadCourse();
  p.$("scroll").scrollTop = 400;
  await p.$("open-courses").click();
  await paste(p, "21.39751,-157.72658;21.41020,-157.70841;21.42000,-157.70000");
  assert.equal(p.$("courses").open, false);
  assert.deepEqual(p.markers().map((m) => [m.getLatLng().lat, m.getLatLng().lng]), [[21.39751, -157.72658], [21.4102, -157.70841], [21.42, -157.7]]);
  assert.equal(p.legs(), 2);
  assert.equal(p.$("undo").disabled, true);
  assert.equal(p.$("paste-text").value, "", "the box is emptied");
  assert.equal(p.toast(), "Opened 3 points.");
  assert.equal(p.$("scroll").scrollTop, 0, "the panel shows the new course from the top");
});

test("what Copy for watch gives opens the same course when pasted", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("copy").click();
  const q = await load();
  await paste(q, p.log.clipboard);
  assert.deepEqual(q.markers().map((m) => [m.getLatLng().lat, m.getLatLng().lng]), FOUR);
});

test("pasted coordinates may be one a line; lines that are not a point are skipped and counted", async (t) => {
  timers(t);
  const p = await load();
  await paste(p, "Kailua loop\n21.39751, -157.72658\n21.41020 -157.70841\n\n");
  assert.equal(p.markers().length, 2);
  assert.equal(p.toast(), "Opened 2 points. Skipped 1 line that was not a point.");
});

test("a pasted share link opens its course", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("share").click();
  const q = await load();
  await paste(q, `Try this one: ${p.log.clipboard}`);
  assert.equal(q.markers().length, 4);
});

test("pasted text with no course says why, in the menu, and keeps the course", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("open-courses").click();
  await paste(p, "hello there");
  assert.equal(p.$("courses").open, true);
  assert.match(p.$("paste-msg").textContent, /No coordinates found/);
  assert.equal(p.markers().length, 4);
  await paste(p, "21.3,-157.8");
  assert.match(p.$("paste-msg").textContent, /at least 2/);
  await paste(p, "");
  assert.match(p.$("paste-msg").textContent, /Paste the coordinates first/);
  p.$("paste-text").value = "2";
  await p.$("paste-text").dispatch("input");
  assert.equal(p.$("paste-msg").textContent, "", "typing clears the message");
});

test("the empty state offers Paste coordinates, which opens the menu at the box", async (t) => {
  timers(t);
  const p = await load();
  await p.$("paste-empty").click();
  assert.equal(p.$("courses").open, true);
  assert.equal(globalThis.document.activeElement, p.$("paste-text"));
});

test("pasting a course drops an older link from the address bar", async (t) => {
  timers(t);
  const p = await loadCourse();
  await p.$("share").click();
  const link = p.log.clipboard;
  const q = await load({ hash: link.slice(link.indexOf("#")) });
  await paste(q, "21.3,-157.8;21.4,-157.8");
  assert.equal(q.log.replaced.at(-1), "/angular-nav-coursemaker/");
});
