// Browser checks for the coursemaker. Run with the Playwright MCP browser_run_code_unsafe tool
// against 'python3 -m http.server 8765' in this folder, at a 390x844 viewport and again at 1280x800.
// Place search is answered by a stub (page.route), so no request reaches Nominatim.
async (page) => {
  const R = {};
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  const URL = 'http://localhost:8765/';
  const vw = page.viewportSize().width;
  const vh = page.viewportSize().height;
  const gpx = (pts) => ({ name: 'test.gpx', mimeType: 'application/gpx+xml',
    buffer: Buffer.from('<gpx><rte>' + pts.map(([a, b]) => `<rtept lat="${a}" lon="${b}"/>`).join('') + '</rte></gpx>') });
  const load = async (pts) => {
    await page.click('#open-courses');
    await page.setInputFiles('#file', gpx(pts));
    await page.waitForTimeout(500);
  };
  const tap = async (fx, fy) => { const b = await page.locator('#map').boundingBox(); await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy); };
  const legs = () => page.$$eval('#legs tr', r => r.length);
  const marks = () => page.$$eval('.mk', m => m.length);
  const centre = async (sel) => { const b = await page.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  const noSideScroll = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth && document.body.scrollWidth <= window.innerWidth);

  // a stub for Nominatim: "kailua" finds one place, "zzzz" nothing, "fail" errors
  let searches = 0;
  await page.route('https://nominatim.openstreetmap.org/**', async (route) => {
    searches++;
    const q = new globalThis.URL(route.request().url()).searchParams.get('q') || '';
    if (q.includes('fail')) return route.fulfill({ status: 503, body: 'busy' });
    const body = q.toLowerCase().includes('kailua')
      ? [{ name: 'Kailua Beach Park', display_name: 'Kailua Beach Park, Kailua, Honolulu County, Hawaii, United States', lat: '21.397', lon: '-157.727', boundingbox: ['21.393', '21.401', '-157.731', '-157.723'] }]
      : [];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  // stand-ins for the forecasts (test/support/fake-wind.mjs); a second page runs that module,
  // because this tool cannot import files
  let forecasts = 0;
  const helper = await page.context().newPage();
  await helper.goto(URL + 'manifest.webmanifest');
  const answerWind = (url) => helper.evaluate(async (u) => (await import('/test/support/fake-wind.mjs')).answerWind(u), url);
  for (const host of ['https://api.open-meteo.com/**', 'https://pae-paha.pacioos.hawaii.edu/**']) {
    await page.route(host, async (route) => {
      forecasts++;
      const a = await answerWind(route.request().url());
      return route.fulfill({ status: a.status, contentType: a.type, headers: { 'Access-Control-Allow-Origin': '*' }, body: a.body });
    });
  }

  await page.goto(URL);
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });
  await page.reload();
  await page.waitForTimeout(1000);

  // opens empty, inviting the first tap; the first tap is waypoint 1; nothing in browser storage
  const isEmptyStart = async () => (await marks()) === 0
    && (await page.isVisible('#empty')) && (await page.textContent('#empty h2')).trim() === 'Tap anywhere on the map to begin a course!'
    && (await page.isVisible('#import-empty')) && (await page.isVisible('#paste-empty'));
  R.emptyStart = await isEmptyStart();
  R.noSideScroll = await noSideScroll();
  await tap(0.3, 0.75); await page.waitForTimeout(450);
  R.firstTapIsWaypoint1 = (await page.$$eval('.leaflet-marker-icon:has(.mk)', m => m.map(x => x.title).join())) === 'Waypoint 1'
    && (await page.isHidden('#empty'));
  await page.click('#undo'); await page.waitForTimeout(200);
  R.undoToEmpty = (await marks()) === 0 && (await page.isVisible('#empty')) && (await page.isDisabled('#undo'));
  await tap(0.3, 0.75); await page.waitForTimeout(450);
  await tap(0.6, 0.6); await page.waitForTimeout(450);
  R.tapAdds = (await legs()) === 1 && (await page.$$eval('.mk.wp', m => m.map(x => x.textContent).join())) === '1,2';
  R.nothingStored = await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === '');
  await page.reload(); await page.waitForTimeout(1000);
  R.reloadForgets = await isEmptyStart();

  // the rest works on a 4-point course opened from a GPX file
  await load([[21.285, -157.84], [21.285, -157.805], [21.24, -157.77], [21.28, -157.73]]);

  // copy gives the watch text, confirmed by a toast that goes away
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write', 'geolocation'], { origin: URL.slice(0, -1) });
  await page.click('#copy');
  R.copy = (await page.evaluate(() => navigator.clipboard.readText())) === '21.28500,-157.84000;21.28500,-157.80500;21.24000,-157.77000;21.28000,-157.73000';
  R.copyToast = (await page.textContent('#toast')).startsWith('Copied');
  await page.waitForTimeout(3600);
  R.toastGoes = (await page.textContent('#toast')) === '';

  // units: the table and total change, the course does not
  const firstLeg = () => page.textContent('#legs tr:first-child td.dist');
  const km = await firstLeg();
  await page.click('label:has(#unit-nm)');
  R.unitsNM = (await firstLeg()).endsWith(' NM') && (await page.textContent('#total-unit')) === 'NM' && (await page.isDisabled('#undo'));
  await page.click('label:has(#unit-mi)');
  R.unitsMi = (await firstLeg()).endsWith(' mi');
  await page.click('label:has(#unit-km)');
  R.unitsBack = (await firstLeg()) === km;

  // insert on a leg: tap the line between waypoint 1 and waypoint 2
  const [x1, y1] = await centre('.leaflet-marker-icon[title="Waypoint 1"]');
  const [x2, y2] = await centre('.leaflet-marker-icon[title="Waypoint 2"]');
  await page.mouse.click((x1 + x2) / 2, (y1 + y2) / 2); await page.waitForTimeout(450);
  R.insertOnLeg = (await legs()) === 4 && (await page.$$eval('.leaflet-marker-icon', m => m.map(x => x.title).join())) === 'Waypoint 1,Waypoint 2,Waypoint 3,Waypoint 4,Waypoint 5';
  await page.click('#undo'); await page.waitForTimeout(200);
  R.insertUndo = (await legs()) === 3;

  // reverse: the last waypoint becomes waypoint 1; undo puts it back
  const finishAt = await centre('.leaflet-marker-icon[title="Waypoint 4"]');
  await page.click('#reverse'); await page.waitForTimeout(200);
  const startAt = await centre('.leaflet-marker-icon[title="Waypoint 1"]');
  R.reverse = Math.abs(finishAt[0] - startAt[0]) < 2 && Math.abs(finishAt[1] - startAt[1]) < 2 && (await page.textContent('#toast')).includes('Reversed');
  await page.click('#undo'); await page.waitForTimeout(200);
  const backAt = await centre('.leaflet-marker-icon[title="Waypoint 1"]');
  R.reverseUndo = Math.abs(backAt[0] - x1) < 2 && Math.abs(backAt[1] - y1) < 2;

  // share link: copied (no share sheet here), and opening it brings back the same course
  await page.evaluate(() => Object.defineProperty(navigator, 'share', { value: undefined, configurable: true }));
  await tap(0.3, 0.75); await page.waitForTimeout(450);
  await page.click('#share');
  const link = await page.evaluate(() => navigator.clipboard.readText());
  R.shareCopied = /#p=[A-Za-z0-9_-]+$/.test(link) && (await page.textContent('#toast')).includes('Link copied');
  await page.click('#copy');
  const before = await page.evaluate(() => navigator.clipboard.readText());
  await page.goto('about:blank');
  await page.goto(link); await page.waitForTimeout(1000);
  await page.click('#copy');
  const after = await page.evaluate(() => navigator.clipboard.readText());
  R.shareRoundTrip = before === after && (await legs()) === 4;
  await tap(0.6, 0.8); await page.waitForTimeout(450);
  R.editDropsHash = (await page.evaluate(() => location.hash)) === '';
  await page.goto('about:blank');
  await page.goto(URL + '#n=x&p=***'); await page.waitForTimeout(1000);
  R.badLink = (await marks()) === 0 && (await page.textContent('#toast')).includes('broken');
  await load([[21.285, -157.84], [21.285, -157.805]]);

  // locate me: the map moves to the position and no point is added
  await page.context().setGeolocation({ latitude: 21.275, longitude: -157.825, accuracy: 12 });
  const n0 = await marks();
  await page.click('#locate'); await page.waitForTimeout(1500);
  R.locate = (await marks()) === n0 && (await page.$$eval('.me', m => m.length)) === 1 && (await page.isDisabled('#undo'));

  // place search: results with a credit, keyboard choice moves the map, errors say so
  await page.fill('#search', 'Kailua beach'); await page.press('#search', 'Enter');
  await page.waitForSelector('#search-results li', { timeout: 3000 });
  R.searchResults = (await page.$$eval('#search-results li', l => l.length)) === 1
    && (await page.isVisible('#search-credit')) && (await page.getAttribute('#search', 'aria-expanded')) === 'true';
  const startPos = () => page.$eval('.leaflet-marker-icon[title="Waypoint 1"]', (m) => m.getBoundingClientRect().x + ',' + m.getBoundingClientRect().y);
  const viewBefore = await startPos();
  await page.press('#search', 'ArrowDown');
  R.searchKeyboard = (await page.getAttribute('#search', 'aria-activedescendant')) === 'place-0'
    && (await page.getAttribute('#place-0', 'aria-selected')) === 'true';
  await page.press('#search', 'Enter'); await page.waitForTimeout(1500);
  R.searchChoose = (await page.isHidden('#search-pop')) && (await marks()) === n0
    && (await startPos()) !== viewBefore && (await page.textContent('#search-live')).includes('Map moved to Kailua Beach Park');
  await page.fill('#search', 'zzzz'); await page.press('#search', 'Enter'); await page.waitForTimeout(1800);
  R.searchEmpty = (await page.textContent('#search-msg')).includes('No places found');
  await page.fill('#search', 'fail please'); await page.press('#search', 'Enter'); await page.waitForTimeout(1800);
  R.searchError = (await page.textContent('#search-msg')).includes('not answering');
  // typing alone never searches (Nominatim's policy); Enter sends one request
  const s0 = searches;
  await page.fill('#search', 'kailua bay'); await page.waitForTimeout(1500);
  const typedOnly = searches - s0;
  await page.press('#search', 'Enter'); await page.waitForTimeout(1500);
  R.searchOnEnterOnly = typedOnly === 0 && searches - s0 === 1;
  await page.press('#search', 'Escape'); await page.press('#search', 'Escape');
  R.searchEscape = (await page.inputValue('#search')) === '';

  // GPX import: every waypoint numbered 1 to N in the same look; a point under 10 m from the one
  // before is a grey dot with no number; no S, F, Start or Finish anywhere
  await load([[21.285, -157.84], [21.285, -157.83995], [21.2851, -157.8225], [21.285, -157.805]]);
  R.importAllWaypoints = (await page.$$eval('.mk.wp', m => m.map(x => x.textContent).join())) === '1,2,3'
    && (await page.$$eval('.mk.dropped', m => m.length)) === 1 && (await legs()) === 2;
  R.markerNames = (await page.$$eval('.leaflet-marker-icon:has(.mk)', m => m.map(x => x.title).join())) === 'Waypoint 1,Skipped point,Waypoint 2,Waypoint 3';
  R.legLabels = (await page.$$eval('#legs td.leg', t => t.map(x => x.textContent).join('|'))) === '1 → 2|2 → 3';
  R.noStartFinish = await page.evaluate(() => !/\b(Start|Finish)\b/.test(document.body.innerText)
    && ![...document.querySelectorAll('[title]')].some(e => /Start|Finish/.test(e.title)) && !document.querySelector('.mk.end'));
  R.noNewCourse = (await page.$$('#new')).length === 0 && !(await page.textContent('#courses')).includes('New course');

  // Reset: in the tool row; on an edited course it needs a second tap, shown as a warning
  const rb = await page.locator('#reset').boundingBox();
  const ub = await page.locator('#undo').boundingBox();
  R.resetInToolRow = (await page.isVisible('#reset')) && Math.abs(rb.y - ub.y) < 2 && rb.x + rb.width <= vw;
  await page.click('#reset');
  const armedColour = await page.$eval('#reset', b => getComputedStyle(b).color);
  const warnColour = await page.evaluate(() => { const s = document.createElement('span'); s.style.color = 'var(--warn)'; document.body.append(s); const c = getComputedStyle(s).color; s.remove(); return c; });
  R.resetNeedsSecondTap = (await page.textContent('#reset')).includes('Tap again to reset') && armedColour === warnColour
    && (await page.textContent('#reset-live')).length > 0 && (await legs()) === 2;
  await page.waitForTimeout(4300);
  R.resetDisarmsAfter4s = (await page.textContent('#reset')).trim() === 'Reset' && (await legs()) === 2;
  await page.click('#reset');
  await page.click('label:has(#unit-nm)'); await page.click('label:has(#unit-km)');
  R.resetDisarmsOnOtherAction = (await page.textContent('#reset')).trim() === 'Reset';
  // by keyboard: focus Reset and press Enter twice
  await page.focus('#reset'); await page.keyboard.press('Enter');
  R.resetKeyboardArms = (await page.textContent('#reset')).includes('Tap again');
  const viewBeforeReset = await page.evaluate(() => document.querySelector('.leaflet-map-pane').style.transform);
  await page.keyboard.press('Enter'); await page.waitForTimeout(200);
  R.resetClears = (await marks()) === 0 && (await page.isVisible('#empty')) && (await page.isDisabled('#copy'))
    && (await page.textContent('#toast')).includes('Course reset') && !(await page.evaluate(() => document.getElementById('courses').open))
    && (await page.evaluate(() => document.querySelector('.leaflet-map-pane').style.transform)) === viewBeforeReset;

  // warnings: too close together, and too long for the setting; they stay in the status line
  await load([[21.285, -157.84], [21.285, -157.84]]);
  R.tooClose = (await page.isDisabled('#copy')) && (await page.textContent('#status')).includes('too close together');
  await load(Array.from({ length: 900 }, (_, i) => [21.3 + (i % 2) * 0.0005, -157.9 + i * 0.0003]));
  R.tooLong = (await page.isDisabled('#copy')) && (await page.textContent('#status')).includes('Too long');
  await page.waitForTimeout(7000);
  R.warningStays = (await page.textContent('#status')).includes('Too long');

  // over 64 waypoints: a note that the watch skips some; over 1,000 points: cut to the watch's waypoints
  await load(Array.from({ length: 200 }, (_, i) => [21.3, -157.8 + i * 0.0003]));
  R.smallNote = (await page.isVisible('#small-note')) && !(await page.isDisabled('#copy'));
  await load(Array.from({ length: 5000 }, (_, i) => [21.3 + (i % 2) * 0.0005, -157.9 + i * 0.0003]));
  R.thinned = (await page.textContent('#import-note')).includes('more points than the watch') && (await marks()) <= 65;

  // paste coordinates: a friend's watch text opens as the course; text with none says so in the menu
  await page.click('#open-courses');
  await page.fill('#paste-text', 'hello');
  await page.click('#paste-open');
  R.pasteBad = (await page.evaluate(() => document.getElementById('courses').open)) && (await page.textContent('#paste-msg')).includes('No coordinates found');
  await page.fill('#paste-text', '21.39751,-157.72658;21.41020,-157.70841;21.42000,-157.70000');
  R.pasteTyping = (await page.textContent('#paste-msg')) === '';
  await page.click('#paste-open'); await page.waitForTimeout(300);
  R.paste = !(await page.evaluate(() => document.getElementById('courses').open)) && (await marks()) === 3 && (await legs()) === 2
    && (await page.textContent('#toast')).includes('Opened 3 points');
  await page.click('#copy');
  R.pasteRoundTrip = (await page.evaluate(() => navigator.clipboard.readText())) === '21.39751,-157.72658;21.41020,-157.70841;21.42000,-157.70000';

  // fold: the panel folds to one bar, the map takes the room, taps still add points, toasts still show
  const mapBefore = await page.locator('#map').boundingBox();
  await page.click('#fold'); await page.waitForTimeout(300);
  const mapFolded = await page.locator('#map').boundingBox();
  const fb = await page.locator('#fold').boundingBox();
  R.foldHides = (await page.isHidden('#copy')) && (await page.isHidden('#scroll')) && (await page.getAttribute('#fold', 'aria-expanded')) === 'false'
    && (await page.textContent('#fold-summary')).includes('2 legs') && (await page.isVisible('#fold-summary'));
  R.foldMapGrows = mapFolded.width * mapFolded.height > mapBefore.width * mapBefore.height * 1.2;
  R.foldBarOnScreen = fb.y >= 0 && fb.y + fb.height <= vh && fb.x >= 0 && fb.x + fb.width <= vw && fb.height >= 40;
  await tap(0.5, 0.3); await page.waitForTimeout(450);
  R.foldTapAdds = (await marks()) === 4 && (await page.textContent('#fold-summary')).includes('3 legs');
  // a course pasted while folded: the panel stays folded and its toast shows above the bar
  await page.click('#open-courses');
  await page.fill('#paste-text', '21.39751,-157.72658;21.41020,-157.70841;21.42000,-157.70000');
  await page.click('#paste-open'); await page.waitForTimeout(300);
  const tb = await page.locator('#toast .toast').boundingBox();
  const fb2 = await page.locator('#fold').boundingBox();
  R.foldToastShows = !!tb && tb.y >= 0 && tb.y + tb.height <= fb2.y + 1 && (await page.getAttribute('#fold', 'aria-expanded')) === 'false';
  await page.click('#fold'); await page.waitForTimeout(300);
  const mapAfter = await page.locator('#map').boundingBox();
  R.unfold = (await page.isVisible('#copy')) && (await page.getAttribute('#fold', 'aria-expanded')) === 'true'
    && Math.abs(mapAfter.height - mapBefore.height) < 2 && Math.abs(mapAfter.width - mapBefore.width) < 2;

  // double-tap zooms without adding points; copy button stays on screen; no sideways scroll
  await load([[21.285, -157.84], [21.285, -157.805]]);
  const n1 = await marks();
  const b = await page.locator('#map').boundingBox();
  await page.mouse.dblclick(b.x + b.width * 0.5, b.y + b.height * 0.6); await page.waitForTimeout(800);
  R.doubleTap = (await marks()) === n1;
  const cb = await page.locator('#copy').boundingBox();
  R.copyVisible = cb.y + cb.height <= vh && cb.x >= 0 && cb.x + cb.width <= vw;
  R.noSideScrollEnd = await noSideScroll();

  // wind: nothing is asked for before Show wind; then arrows, days, hours and leg wind; off clears it
  await page.goto('about:blank'); await page.goto(URL); await page.waitForTimeout(1000);
  await load([[21.285, -157.84], [21.285, -157.805], [21.24, -157.77], [21.28, -157.73]]);
  R.titleWhole = await page.$eval('h1.title', (h) => h.textContent === 'Angular Nav Coursemaker' && h.scrollWidth <= h.clientWidth);
  R.windQuietBefore = forecasts === 0;
  const inView = async (sel) => { const w = await page.locator(sel).boundingBox(); return !!w && w.x >= 0 && w.y >= 0 && w.x + w.width <= vw + 0.5 && w.y + w.height <= vh + 0.5; };
  // what a finger would hit in the middle of an element is that element
  const reachable = (sel) => page.$eval(sel, (e) => { const r = e.getBoundingClientRect(); const h = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!h && (e === h || e.contains(h)); });
  const arrowsNow = () => page.$$eval('.wind-arrow', (a) => a.length);
  R.windSwitchReachable = (await inView('#wind-toggle')) && (await reachable('#wind-toggle'));
  await page.click('#wind-toggle'); await page.waitForTimeout(1200);
  R.windOn = (await arrowsNow()) > 2 && (await page.getAttribute('#wind-toggle', 'aria-checked')) === 'true' && (await page.isVisible('#wind'))
    && (await page.textContent('#wind-model option')).includes('1.7 km');
  // the moving lines: drawn, under the arrows, and not the same a moment later
  const linesNow = () => page.$eval('canvas.wind-lines', (c) => { const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let ink = 0; let sum = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) { ink++; sum = (sum * 31 + i) % 1000003; } return { ink, sum }; });
  const l1 = await linesNow(); await page.waitForTimeout(300); const l2 = await linesNow();
  R.windLinesMove = l1.ink > 200 && l2.ink > 200 && l1.sum !== l2.sum;
  R.windLinesFitMap = await page.evaluate(() => { const c = document.querySelector('canvas.wind-lines').getBoundingClientRect(); const m = document.getElementById('map').getBoundingClientRect(); return ['x', 'y', 'width', 'height'].every((k) => Math.abs(c[k] - m[k]) < 1.5); });
  R.windSwitchStaysReachable = (await inView('#wind-toggle')) && (await reachable('#wind-toggle'));
  R.windMapRoom = (await page.locator('#map').boundingBox()).height >= 200;
  R.windControlsOnScreen = (await inView('#wind-model')) && (await inView('#wind-hour')) && (await inView('.wind-day:nth-child(1)')) && (await reachable('#wind-model')) && (await noSideScroll());
  R.windLeg = (await page.$eval('#legs tr:first-child td.wnd', (c) => c.innerText.replace(/\s+/g, ' ').trim())) === '10 kn from ahead left';
  R.windCredit = (await page.textContent('.leaflet-control-attribution')).includes('Weather data by Open-Meteo.com') && (await page.textContent('.leaflet-control-attribution')).includes('PacIOOS');
  // days: on a phone a week fits and part of the next day shows; on a wide screen all fit; each is a finger wide
  const dayBoxes = () => page.evaluate(() => { const r = document.getElementById('wind-days').getBoundingClientRect(); const all = [...document.querySelectorAll('.wind-day')]; const b = all.map((d) => d.getBoundingClientRect()); return { n: b.length, whole: b.filter((d) => d.left >= r.left - 0.5 && d.right <= r.right + 0.5).length, part: b.some((d) => d.left < r.right - 8 && d.right > r.right + 1), small: b.some((d) => d.width < 44 || d.height < 44), cut: all.some((d) => [...d.children].some((c) => c.scrollWidth > d.clientWidth)) }; });
  const d1 = await dayBoxes();
  R.windDaysFit = !d1.small && !d1.cut && (vw >= 880 ? d1.whole === d1.n : d1.whole >= 6 && d1.part);
  await page.click('.wind-day:nth-child(6)'); await page.waitForTimeout(900);
  R.windDaysFollow = vw >= 880 || (await page.locator('.wind-day:nth-child(9)').evaluate((d) => d.getBoundingClientRect().right <= window.innerWidth));
  await page.click('.wind-day:nth-child(5)'); await page.waitForTimeout(800);
  R.windDay = (await page.getAttribute('.wind-day:nth-child(5)', 'aria-pressed')) === 'true' && (await page.textContent('#wind-model option')).includes('2 km');
  const f0 = forecasts;
  const t0 = await page.textContent('#wind-time');
  await page.focus('#wind-hour'); await page.keyboard.press('Home'); await page.waitForTimeout(400);
  R.windHour = (await page.textContent('#wind-time')) !== t0 && (await page.textContent('#wind-time')).endsWith('00:00') && forecasts === f0;
  await page.selectOption('#wind-model', 'ecmwf_ifs'); await page.waitForTimeout(800);
  R.windModel = (await page.$eval('#legs tr:first-child td.wnd', (c) => c.innerText.replace(/\s+/g, ' ').trim())) === '20 kn, gusts 25 from ahead left';
  R.windPanelNoSideScroll = await page.$eval('#scroll', (e) => e.scrollWidth <= e.clientWidth);
  // a tap on an arrow still adds a point, and folding keeps the wind controls
  const arrowAt = await page.$$eval('.wind-arrow', (all) => { const m = document.getElementById('map').getBoundingClientRect(); for (const a of all) { const r = a.getBoundingClientRect(); const x = r.x + r.width / 2; const y = r.y + 14; const h = document.elementFromPoint(x, y); if (x > m.x && y > m.y && y < m.bottom && h && h.id === 'map') return [x, y]; } return null; });
  if (arrowAt) { await page.mouse.click(...arrowAt); await page.waitForTimeout(1200); }
  R.windArrowTakesNoTaps = !!arrowAt && (await marks()) === 5;
  await page.click('#fold'); await page.waitForTimeout(900);
  R.windFolded = (await inView('#wind-hour')) && (await reachable('#wind-hour')) && (await inView('#wind-toggle')) && (await reachable('#wind-toggle')) && (await reachable('#fold'));
  R.windLinesFitFolded = await page.evaluate(() => { const c = document.querySelector('canvas.wind-lines').getBoundingClientRect(); const m = document.getElementById('map').getBoundingClientRect(); return ['x', 'y', 'width', 'height'].every((k) => Math.abs(c[k] - m[k]) < 1.5); });
  await page.click('#fold'); await page.waitForTimeout(300);
  await page.click('#wind-toggle'); await page.waitForTimeout(300);
  const f1 = forecasts;
  await tap(0.5, 0.6); await page.waitForTimeout(1500);
  R.windOff = (await arrowsNow()) === 0 && (await page.isHidden('#wind')) && (await page.isHidden('#wind-head')) && forecasts === f1;
  R.windLinesOff = (await linesNow()).ink === 0;
  R.windNothingStored = await page.evaluate(() => localStorage.length === 0 && sessionStorage.length === 0 && document.cookie === '');

  await helper.close();
  R.all = Object.entries(R).filter(([k]) => k !== 'all').every(([, v]) => v === true);
  return R;
}
