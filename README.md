# Angular Nav Coursemaker

A phone web page for making courses for the [Angular Nav](https://github.com/rdszhao/angular-nav)
data field for Garmin watches. The field's code, and a guide to reading its screen, are in that
repository.

Open it at https://rdszhao.github.io/angular-nav-coursemaker/ and add it to your home screen.

**Tap anywhere on the map to begin a course!** The page opens with an empty course; your first tap
is waypoint 1.

- Tap the map to add waypoints, numbered 1, 2, 3 and on in the order the watch steers them. Drag a
  point to move it, tap it to delete it.
- Tap the course line to add a point on that leg. Undo takes back any edit.
- "Reverse" turns the course around: the last waypoint becomes waypoint 1.
- "Reset" clears the course to an empty one and leaves the map where it is. Nothing is saved, so on
  a course you have edited it asks for a second tap ("Tap again to reset"); it stops waiting after
  4 seconds or when you do anything else.
- "Search for a place" moves the map to a beach, bay or town (search by OpenStreetMap's Nominatim).
  The locate button on the map shows where you are without adding a point; "Add my position" adds
  a point where you stand.
- The leg table and total show kilometres, nautical miles or miles, the same choices as the
  watch's Units setting.
- Every point is a waypoint, so you can set your own ideal line. The watch steers from each
  waypoint to the next. A grey dot is under 10 m from the point before it, and the watch skips it,
  so it takes no number. The leg table lists legs by waypoint number ("1 → 2").
- "Open GPX file" (in the Course menu) imports a route, waypoints or a recorded track. A recorded
  track is reduced to its corners. A file of more than 1,000 points (more than the setting can
  hold) is cut to the waypoints the watch would keep. Files up to 100 MB are read.
- Over 64 waypoints, the page notes that the watch will skip some of them.
- "Show wind" (on the map) shows the wind forecast, to help you place waypoints. Choose the model, the
  day and the hour. Arrows point where the wind goes, with the speed in knots, and each leg shows
  its wind and the side it comes from. See "Wind forecast" below.
- "Copy for watch" copies the course as `lat,lon;lat,lon;...`. Paste it into the field's Course
  setting in the Connect IQ app.
- "Share link" sends a link that opens the same course, for the rest of the group. The course
  travels in the link itself (`#p=<points>`), so nothing is stored anywhere.
- "Paste coordinates" (in the Course menu, and on the empty course) opens a course a friend sent
  you: the text from "Copy for watch", a share link, or GPX text. Points may also go one a line,
  with a comma or a space between latitude and longitude. A line that is not one point is skipped,
  and the page says how many it skipped.
- "Hide panel" folds the panel under the map down to one bar (the course length and legs), so the
  map gets the screen while you place waypoints. "Show panel" brings it back. On a wide screen the
  folded bar floats over the map's lower left corner.

Nothing is saved: a course lasts only while the page is open, so copy it for the watch or share its
link before you leave. Nothing is sent to a server except place searches (to Nominatim), map
tiles and, while "Show wind" is on, forecast requests: positions on the map and the middles of the legs,
rounded to about 1 km (to Open-Meteo, and in Hawaii also to PacIOOS). The unit choice also lasts only while the page is open.

## Share links

`p` is the polyline algorithm used by Google's encoded polylines (5 decimals, the watch's
precision; deltas; zigzag; 5-bit chunks), with each 6-bit chunk written in the URL-safe base64
alphabet (`A-Z a-z 0-9 - _`) instead of as `chr(63 + chunk)`, so links need no escaping in chat
apps. Courses have no names. Older links also carry `n=<name>`, which is ignored. A link of more than 20,000 characters or 1,000 points,
or one that does not decode, says why and opens an empty course (or keeps the one already open). Editing a course opened from a
link removes the link from the address bar, so a reload never brings back an older version.

## Place search

Searches run when you press Enter or the keyboard's search key (Nominatim's usage policy does not
allow searching as you type). They need 3 characters, send at most one request a second and
cancel a request whose answer is no longer wanted.

## Wind forecast

No forecast is requested until "Show wind" is on. It is a forecast, not a measurement: check the
conditions before you paddle.

"Auto" uses the finest model that holds the whole course and the middle of the map, for the chosen hour:

- In Hawaii: the PacIOOS WRF models (O'ahu 1.7 km, about 2 days; Maui to O'ahu 2 km and all the main islands 6 km,
  about 6 days), then Open-Meteo's best local model.
- In the mainland USA: HRRR (3 km) for the next 18 hours, NBM (2.5 km) to 48 hours, then ECMWF (9 km) to about 14
  days, then Open-Meteo's best local model.
- Elsewhere: Open-Meteo's best local model. It depends on the country, and is about 9 km where there is none.

Finer is not always closer. Against 8 buoys and stations in California over 30 days (to 24 December 2026), HRRR was the
closest in its newest forecasts, and the coarser ECMWF (9 km) from 1 to 5 days ahead. For local detail more than 48
hours ahead (bays, headlands), pick NBM.

You can also pick a model: HRRR, RRFS and NBM (mainland USA), ECMWF, GFS and ICON (worldwide). The list
shows only models with data at the place. Each day shows, in knots and in the colours of the arrows, its lowest and highest wind from 06:00 to 18:00 at the
middle of the course (or of the map). Times are local to the place. PacIOOS has no gusts.

The moving lines show the flow between the arrows: they go where the wind goes, faster in more wind. Lines and
arrows are dark green under 5 kn, then green, gold (from 10), orange (15), red (20) and dark red (25 and over). The lines
are drawn from the same forecast points and add no detail, so trust the arrows' numbers. Where there is no forecast
point near, there are no lines. A phone set to reduce motion shows only the arrows.

Weather data by [Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0) and
[PacIOOS](https://www.pacioos.hawaii.edu/). Open-Meteo's free service is for non-commercial use and counts each
position as a call (600 a minute, 10,000 a day), so the page asks for at most 120 at a time, waits until the map
rests, and keeps the answers while it is open.

## Code and tests

- `js/geo.js` - the waypoint rules, a port of `source/Course.mc` in the data field. Change both
  together.
- `js/format.js` - the watch text, GPX import and the checks that stop a course going to the watch.
- `js/share.js` - share links and pasted courses; `js/units.js` - distance units; `js/edit.js` - insert on a leg and
  reverse; `js/search.js` - place search requests.
- `js/wind.js` - forecast models, requests and arithmetic; `js/windlayer.js` - the wind controls, arrows and leg wind;
  `js/windflow.js` - the moving lines.
- `js/app.js` - the page.

Run the tests with `npm test` (Node 20 or later). `test/app.test.mjs` runs `js/app.js` against a
small fake of the page and Leaflet (`test/support/fake-page.mjs`); the other files test the modules.
`test/ui.playwright.js` is for a real browser: serve this folder with `python3 -m http.server 8765`
and run it with the Playwright MCP `browser_run_code_unsafe` tool at 390x844 and at 1280x800. It
answers place searches and forecasts with stubs (`test/support/fake-wind.mjs`), so it sends nothing to those
services.

## License

MIT. See [LICENSE](LICENSE).
