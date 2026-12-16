/* Tests for glasshouse-camera-card, run with node + jsdom (not a repo dependency):
 *   mkdir /tmp/ghtest && cd /tmp/ghtest && npm i jsdom
 *   node /path/to/repo/test/camera.test.cjs
 * jsdom does not fetch images, so tests fire `load` / `error` on the card's <img> by hand.
 */
const fs = require('fs');
const path = require('path');
const { JSDOM } = require(require.resolve('jsdom', { paths: [process.cwd(), __dirname] }));

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0, failed = 0;
function ok(cond, msg) {
  if (cond) { passed += 1; console.log('  ✓', msg); }
  else { failed += 1; console.log('  ✗', msg); }
}
function eq(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), `${msg} (got ${JSON.stringify(a)})`); }

const windows = [];

function setup(config, opts) {
  const o = opts || {};
  const dom = new JSDOM('<!doctype html><body></body>', { runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  windows.push(w);
  w.eval(`
    customElements.define('ha-card', class extends HTMLElement {});
    customElements.define('ha-icon', class extends HTMLElement {});
    window.__vis = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.__vis });
  `);
  if (o.io) {
    w.eval(`
      window.__io = [];
      window.IntersectionObserver = class {
        constructor(cb) { this.cb = cb; this.els = []; window.__io.push(this); }
        observe(el) { this.els.push(el); }
        disconnect() { this.els = []; }
        fire(v) { this.cb(this.els.map((target) => ({ target, isIntersecting: v }))); }
      };
    `);
  }
  w.console.info = () => {};
  w.eval(read('test/mock-hass.js'));
  w.eval(read('glasshouse-camera-card.js'));
  const mock = w.GHMock.createHass(undefined, { hassUrl: 'http://ha.local:8123' });
  const card = w.document.createElement('glasshouse-camera-card');
  card.setConfig(config || {
    title: 'Cameras', refresh: 1, zoom: false,
    cameras: [
      { entity: 'camera.front_door', name: 'Front Door', motion: 'binary_sensor.front_door_motion', person: 'binary_sensor.front_door_person' },
      { entity: 'camera.driveway', vehicle: 'binary_sensor.driveway_vehicle', motion: 'binary_sensor.driveway_motion', tap_action: 'more-info' },
      { entity: 'camera.side_gate', tap_action: 'none' },
    ],
  });
  w.document.body.append(card);
  mock.subscribe((hass) => { card.hass = hass; });
  const events = [];
  card.addEventListener('hass-more-info', (e) => events.push(['more-info', e.detail.entityId]));
  const $ = (sel) => card.shadowRoot.querySelector(sel);
  const tile = (id) => card._tiles.find((t) => t.cam.entity === id);
  // complete (or fail) the outstanding request of a tile
  const finish = (t, type) => {
    const img = t.fader.imgs.find((i) => i.getAttribute('src') === t.lastUrl);
    img.dispatchEvent(new w.Event(type || 'load'));
  };
  const setVis = (v) => { w.__vis = v; w.document.dispatchEvent(new w.Event('visibilitychange')); };
  return { w, mock, card, events, $, tile, finish, setVis };
}

(async () => {
  console.log('URL building');
  {
    const { w } = setup();
    const C = w.customElements.get('glasshouse-camera-card');
    const st = (pic) => ({ attributes: { entity_picture: pic } });
    const hass = { hassUrl: (p) => `http://ha.local:8123${p || ''}` };
    eq(C.buildUrl(st('/api/camera_proxy/camera.a?token=abc'), hass, 123),
      'http://ha.local:8123/api/camera_proxy/camera.a?token=abc&t=123', 'relative path gets hassUrl prefix and &t=');
    eq(C.buildUrl(st('/api/camera_proxy/camera.a?token=abc'), {}, 5), '/api/camera_proxy/camera.a?token=abc&t=5', 'no hassUrl: stays relative');
    eq(C.buildUrl(st('/api/camera_proxy/camera.a?token=abc'), hass), 'http://ha.local:8123/api/camera_proxy/camera.a?token=abc', 'no t: no cache-buster');
    eq(C.buildUrl(st('/local/snap.jpg'), hass, 9), 'http://ha.local:8123/local/snap.jpg?t=9', 'no query string -> ?t=');
    eq(C.buildUrl(st('/api/camera_proxy/camera.a?t=1&token=abc'), hass, 2), 'http://ha.local:8123/api/camera_proxy/camera.a?token=abc&t=2', 'existing t replaced, not duplicated');
    eq(C.buildUrl(st('/api/camera_proxy/camera.a?token=abc&t=1'), hass, 2), 'http://ha.local:8123/api/camera_proxy/camera.a?token=abc&t=2', 'trailing t replaced');
    eq(C.buildUrl(st('https://cam.example/snap.jpg?x=1'), hass, 3), 'https://cam.example/snap.jpg?x=1&t=3', 'absolute URL not prefixed');
    eq(C.buildUrl(st('data:image/jpeg;base64,AAAA'), hass, 3), 'data:image/jpeg;base64,AAAA', 'data: URL untouched');
    eq(C.buildUrl(st(undefined), hass, 3), null, 'no entity_picture -> null');
    eq(C.buildUrl(undefined, hass, 3), null, 'no state -> null');
    eq(C.parseAspect('16:9'), { w: 16, h: 9 }, 'aspect 16:9');
    eq(C.parseAspect('4/3'), { w: 4, h: 3 }, 'aspect 4/3');
    eq(C.parseAspect('56.25%'), { w: 100, h: 56.25 }, 'aspect percent');
    eq(C.parseAspect(1), { w: 1, h: 1 }, 'aspect number');
    eq(C.parseAspect('wide'), null, 'bad aspect -> null');
    eq(C.parseAspect('auto'), { w: 16, h: 9, auto: true }, 'aspect auto (16:9 until the first frame)');
    eq([1000, 4000, 125000, 7200000].map(C.fmtAgo), ['just now', '4s ago', '2m ago', '2h ago'], 'ago formatting');
  }

  console.log('initial load, crossfade, refresh scheduling');
  {
    const { card, tile, finish, $ } = setup();
    const fd = tile('camera.front_door');
    eq(fd.requests, 1, 'visible card requests a frame at once');
    ok(fd.lastUrl.startsWith('http://ha.local:8123/api/camera_proxy/camera.front_door?token=') && /&t=\d+$/.test(fd.lastUrl), 'proxy URL with hassUrl prefix and cache-buster');
    eq(tile('camera.side_gate').requests, 0, 'unavailable camera is not fetched');
    ok(fd.el.classList.contains('loading'), 'skeleton until the first frame');
    finish(fd);
    ok(!fd.el.classList.contains('loading') && fd.el.classList.contains('has-frame'), 'first frame replaces the skeleton');
    const shown = fd.fader.current;
    ok(shown.classList.contains('show') && shown.classList.contains('front'), 'new frame shown on top');
    eq(fd.agoText.textContent, 'just now', 'updated label');
    finish(tile('camera.driveway'));

    await sleep(1150);
    eq(fd.requests, 2, 'refreshes after `refresh` seconds');
    const prev = fd.fader.current;
    const next = fd.fader.imgs.find((i) => i !== prev);
    eq(next.getAttribute('src'), fd.lastUrl, 'next frame loads into the hidden image');
    ok(prev.classList.contains('show'), 'old frame stays visible while the new one loads (no spinner)');
    await sleep(1100);
    eq(fd.requests, 2, 'no new request while one is still in flight');
    finish(fd);
    ok(fd.fader.current === next, 'frames swap on load');
    await sleep(600);
    ok(!prev.classList.contains('show'), 'old frame hidden after the crossfade');
    ok($('.summary').textContent.includes('3 cameras') && $('.summary').textContent.includes('1 offline'), 'header summary');
    card.remove();
  }

  console.log('aspect_ratio auto: tile takes the frame shape');
  {
    const { card, tile, finish, w } = setup({ refresh: 1, zoom: false, aspect_ratio: 'auto', cameras: ['camera.front_door'] });
    const fd = tile('camera.front_door');
    const img = fd.fader.imgs.find((i) => i.getAttribute('src') === fd.lastUrl);
    Object.defineProperty(img, 'naturalWidth', { value: 1680 }); Object.defineProperty(img, 'naturalHeight', { value: 1080 });
    finish(fd);
    eq([fd.el.style.getPropertyValue('--arw'), fd.el.style.getPropertyValue('--arh')], ['1680', '1080'], 'tile sized to the 1680x1080 frame');
    const { card: c2, tile: t2, finish: f2 } = setup({ refresh: 1, zoom: false, aspect_ratio: '16:9', cameras: ['camera.front_door'] });
    const fd2 = t2('camera.front_door');
    f2(fd2);
    eq(fd2.el.style.getPropertyValue('--arw'), '', 'fixed aspect: tile not resized');
    card.remove(); c2.remove();
  }

  console.log('visibility gating (document hidden)');
  {
    const { tile, finish, setVis, card } = setup();
    const fd = tile('camera.front_door');
    finish(fd);
    setVis('hidden');
    ok(!card._running, 'stops when the tab is hidden');
    await sleep(1200);
    eq(fd.requests, 1, 'no requests while hidden');
    setVis('visible');
    eq(fd.requests, 2, 'stale frame refreshed the moment the tab is visible again');
    ok(card._running, 'running again');
    card.remove();
    ok(!card._running && card._timer === null && card._ticker === null, 'timers cleared on disconnect');
  }

  console.log('visibility gating (IntersectionObserver)');
  {
    const { w, tile, finish, card } = setup(undefined, { io: true });
    const fd = tile('camera.front_door');
    eq(fd.requests, 0, 'nothing fetched before the card is on screen');
    ok(fd.el.classList.contains('loading'), 'skeleton while off screen');
    w.__io[0].fire(true);
    eq(fd.requests, 1, 'fetched when scrolled into view');
    finish(fd);
    w.__io[0].fire(false);
    await sleep(1200);
    eq(fd.requests, 1, 'no refresh while scrolled out of view');
    w.__io[0].fire(true);
    eq(fd.requests, 2, 'refreshes on return');
    card.remove();
  }

  console.log('refresh: 0 (state changes only)');
  {
    const { mock, tile, finish, card } = setup({
      refresh: 0, cameras: ['camera.front_door', { entity: 'camera.driveway', motion: 'binary_sensor.driveway_motion' }],
    });
    const fd = tile('camera.front_door'), dw = tile('camera.driveway');
    finish(fd); finish(dw);
    await sleep(1200);
    eq(fd.requests, 1, 'no periodic refresh');
    mock.setState('camera.front_door', undefined, { entity_picture: '/api/camera_proxy/camera.front_door?token=rotated' });
    eq(fd.requests, 2, 'new entity_picture -> immediate fetch');
    ok(fd.lastUrl.includes('token=rotated'), 'uses the new token');
    mock.setState('binary_sensor.driveway_motion', 'off');
    eq(dw.requests, 1, 'sensor change does not refetch the picture');
    card.remove();
  }

  console.log('offline and errors');
  {
    const { mock, tile, finish, $, card } = setup();
    const sg = tile('camera.side_gate');
    ok(sg.el.classList.contains('offline'), 'unavailable camera shows the Offline tile');
    eq(sg.offT.textContent, 'Offline', 'offline title');
    ok(/^Last seen /.test(sg.offS.textContent), `last seen (${sg.offS.textContent})`);
    ok(!sg.el.classList.contains('loading'), 'no skeleton on an offline tile');
    mock.setState('camera.side_gate', 'idle');
    eq(sg.requests, 1, 'fetches as soon as the camera comes back');
    finish(sg);
    ok(!sg.el.classList.contains('offline'), 'back online');

    const dw = tile('camera.driveway');
    finish(dw, 'error');
    ok(dw.el.classList.contains('offline'), 'first frame failing -> offline');
    eq(dw.offT.textContent, 'No signal', 'no frame yet -> "No signal"');

    const fd = tile('camera.front_door');
    finish(fd);
    await sleep(1100);
    finish(fd, 'error');
    ok(!fd.el.classList.contains('offline'), 'one failed refresh keeps the last frame');
    await sleep(1000);
    finish(fd, 'error');
    ok(fd.el.classList.contains('offline') && fd.el.classList.contains('has-frame'), 'repeated failures -> offline over the last frame');
    eq(fd.offT.textContent, 'Offline', 'offline title with a frame');
    ok($('.summary').textContent.includes('2 offline'), 'header counts offline cameras');
    await sleep(1000);
    finish(fd);
    ok(!fd.el.classList.contains('offline'), 'recovers on the next good frame');
    card.remove();
  }

  console.log('badges and header status');
  {
    const { mock, tile, $, card } = setup();
    const fd = tile('camera.front_door');
    ok(!fd.badgeEls.person.hidden && !fd.badgeEls.motion.hidden, 'person + motion badges on');
    ok(fd.el.classList.contains('person') && !fd.el.classList.contains('motion'), 'tile ring follows the most important detection');
    eq($('.status').textContent, 'Person · Front Door', 'header status names the camera');
    ok($('.status').classList.contains('person'), 'header status in alert colour');
    ok(fd.el.getAttribute('aria-label').includes('person and motion detected'), 'aria-label mentions detections');
    const dw = tile('camera.driveway');
    ok(!dw.badgeEls.vehicle.hidden && dw.el.classList.contains('vehicle'), 'vehicle badge');
    mock.setState('binary_sensor.front_door_person', 'off');
    ok(fd.badgeEls.person.hidden && fd.el.classList.contains('motion'), 'person off -> motion ring');
    eq($('.status').textContent, 'Vehicle · Driveway', 'status falls back to the next detection');
    mock.setState('binary_sensor.front_door_motion', 'off');
    mock.setState('binary_sensor.driveway_vehicle', 'off');
    mock.setState('binary_sensor.driveway_motion', 'off');
    ok(fd.badgeEls.motion.hidden && !fd.el.classList.contains('motion'), 'all badges off');
    eq($('.status').textContent, 'All clear', 'all clear');
    ok(tile('camera.side_gate').el.querySelectorAll('.badge').length === 0, 'no badges without sensors');

    let renders = 0;
    const orig = card._renderTile.bind(card);
    card._renderTile = (t) => { renders += 1; orig(t); };
    card.hass = mock.current;
    eq(renders, 0, 'same states -> no re-render');
    mock.setState('binary_sensor.driveway_motion', 'on');
    eq(renders, 1, 'only the affected tile re-renders');
    card.remove();
  }

  console.log('tap actions, live view, hold');
  {
    const { w, tile, events, card, finish } = setup();
    const fd = tile('camera.front_door');
    finish(fd);
    fd.el.click();
    const dlg = card.shadowRoot.querySelector('dialog');
    ok(dlg.hasAttribute('open'), 'tap opens the live view');
    ok(dlg.querySelector('.stage .snap img'), 'no ha-camera-stream -> snapshot fallback');
    eq(dlg.querySelector('.sh-title').textContent, 'Front Door', 'live view title');
    eq(dlg.querySelector('.pill-live').textContent, 'SNAPSHOT', 'fallback pill');
    ok(!card._running, 'grid refresh pauses while the live view is open');
    dlg.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    ok(!dlg.hasAttribute('open') && !dlg.querySelector('.stage'), 'Escape closes and tears down the view');
    ok(card._running, 'grid refresh resumes');
    fd.el.click();
    dlg.querySelector('.close').click();
    ok(!dlg.hasAttribute('open'), 'close button');

    tile('camera.driveway').el.click();
    eq(events.at(-1), ['more-info', 'camera.driveway'], 'tap_action more-info');
    const n = events.length;
    tile('camera.side_gate').el.click();
    ok(events.length === n && !dlg.hasAttribute('open'), 'tap_action none');

    const P = w.PointerEvent || w.MouseEvent;
    fd.el.dispatchEvent(new P('pointerdown', { bubbles: true, button: 0, clientX: 5, clientY: 5 }));
    await sleep(560);
    fd.el.dispatchEvent(new P('pointerup', { bubbles: true, button: 0 }));
    fd.el.click();
    eq(events.at(-1), ['more-info', 'camera.front_door'], 'hold opens more-info');
    ok(!dlg.hasAttribute('open'), 'click after a hold does not open the live view');
    card.remove();
  }

  console.log('live view with ha-camera-stream');
  {
    const { w, tile, card, mock } = setup();
    w.eval(`customElements.define('ha-camera-stream', class extends HTMLElement {})`);
    tile('camera.front_door').el.click();
    const s = card.shadowRoot.querySelector('ha-camera-stream');
    ok(s && s.hass === mock.current && s.stateObj === mock.current.states['camera.front_door'], 'stream element gets hass + stateObj');
    eq(card.shadowRoot.querySelector('dialog .pill-live').textContent, 'LIVE', 'LIVE pill');
    mock.setState('camera.front_door', undefined, { entity_picture: '/x?token=new' });
    ok(s.stateObj === mock.current.states['camera.front_door'], 'stateObj kept current');
    card.remove();
  }

  console.log('live tile: a failed still never covers playing video');
  {
    const { w, card, tile, finish } = setup({ refresh: 1, live: true, zoom: false, cameras: [{ entity: 'camera.front_door' }] });
    w.eval(`customElements.define('ha-camera-stream', class extends HTMLElement {})`);
    card._syncStreams(true); // the stream element was defined after the card started
    const fd = tile('camera.front_door');
    const s = fd.stream;
    ok(s && s.tagName === 'HA-CAMERA-STREAM', 'live tile starts a stream element');
    finish(fd, 'error');
    ok(fd.el.classList.contains('offline'), 'still failing before video -> "No signal" (as before)');
    const v = w.document.createElement('video');
    Object.defineProperty(v, 'videoWidth', { value: 1280 });
    Object.defineProperty(v, 'readyState', { value: 4 });
    s.attachShadow({ mode: 'open' }).append(v);
    await sleep(1150);
    ok(fd.liveOn, 'video with frames is detected inside the player');
    ok(!fd.el.classList.contains('offline') && !fd.el.classList.contains('loading'), 'playing video clears "No signal" and the skeleton');
    const before = fd.requests;
    await sleep(1150);
    eq(fd.requests, before, 'no stills fetched while the video plays');
    fd.error = false; card._onFail(fd);
    ok(!fd.el.classList.contains('offline'), 'a late still failure does not cover the video');
    card.remove();
    ok(!fd.vidWatch, 'video watcher stopped when the card leaves');
  }

  console.log('in-tile zoom');
  {
    const { w, card, events } = setup({ refresh: 1, cameras: [{ entity: 'camera.front_door' }, { entity: 'camera.driveway' }] });
    const C = w.customElements.get('glasshouse-camera-card');
    eq(C.clampZoom({ z: 2, x: 50, y: -500 }, 200, 100), { z: 2, x: 0, y: -100 }, 'clamp keeps the view covering the tile');
    eq(C.zoomAt({ z: 1, x: 0, y: 0 }, 2, 100, 50, 200, 100), { z: 2, x: -100, y: -50 }, 'zoom about the centre');
    eq(C.zoomAt({ z: 1, x: 0, y: 0 }, 2, 0, 0, 200, 100), { z: 2, x: 0, y: 0 }, 'zoom about the corner');
    const fd = card._tiles[0];
    Object.defineProperty(fd.el, 'clientWidth', { value: 200 });
    Object.defineProperty(fd.el, 'clientHeight', { value: 100 });
    fd.el.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100 });
    ok(fd.el.classList.contains('zoomable'), 'tiles are zoomable by default');
    const dlg = () => card.shadowRoot.querySelector('dialog');
    const P = w.PointerEvent || w.MouseEvent;
    const click = (x, y) => fd.el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, clientX: x, clientY: y }));
    // double tap zooms in at the point
    click(100, 50); click(100, 50);
    await sleep(320);
    ok(fd.el.classList.contains('zoomed'), 'double tap zooms in');
    eq(fd.zm, { z: 2.5, x: -150, y: -75 }, 'zoomed 2.5x about the tap');
    ok(!dlg() || !dlg().hasAttribute('open'), 'double tap does not open the live view');
    ok(!fd.zpill.hidden && fd.zpill.textContent.startsWith('2.5×'), 'zoom pill shows the level');
    ok(fd.el.classList.contains('swiper'), 'zoomed tiles opt out of swipe navigation');
    // drag pans the zoomed view
    fd.el.dispatchEvent(new P('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 50, pointerId: 1 }));
    fd.el.dispatchEvent(new P('pointermove', { bubbles: true, buttons: 1, clientX: 140, clientY: 50, pointerId: 1 }));
    fd.el.dispatchEvent(new P('pointerup', { bubbles: true, button: 0, clientX: 140, clientY: 50, pointerId: 1 }));
    click(140, 50);
    eq(fd.zm.x, -110, 'drag pans while zoomed');
    await sleep(320);
    ok(!dlg() || !dlg().hasAttribute('open'), 'a drag is not a tap');
    // single tap while zoomed does nothing
    click(10, 10);
    await sleep(320);
    ok((!dlg() || !dlg().hasAttribute('open')) && fd.zm.z === 2.5, 'tap while zoomed keeps the zoom, no live view');
    // pill resets
    fd.zpill.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
    ok(!fd.el.classList.contains('zoomed') && fd.zm.z === 1 && fd.zpill.hidden, 'pill resets the zoom');
    // pinch
    fd.el.dispatchEvent(new P('pointerdown', { bubbles: true, button: 0, clientX: 80, clientY: 50, pointerId: 1 }));
    fd.el.dispatchEvent(new P('pointerdown', { bubbles: true, button: 0, clientX: 120, clientY: 50, pointerId: 2 }));
    fd.el.dispatchEvent(new P('pointermove', { bubbles: true, buttons: 1, clientX: 60, clientY: 50, pointerId: 1 }));
    fd.el.dispatchEvent(new P('pointermove', { bubbles: true, buttons: 1, clientX: 140, clientY: 50, pointerId: 2 }));
    eq(fd.zm.z, 2, 'pinch out doubles the zoom');
    fd.el.dispatchEvent(new P('pointerup', { bubbles: true, button: 0, pointerId: 1 }));
    fd.el.dispatchEvent(new P('pointerup', { bubbles: true, button: 0, pointerId: 2 }));
    await sleep(320);
    ok(!dlg() || !dlg().hasAttribute('open'), 'a pinch is not a tap');
    // ctrl+wheel (trackpad pinch) zooms, max_zoom caps it
    fd.el.dispatchEvent(new w.WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -2000, clientX: 100, clientY: 50 }));
    eq(fd.zm.z, 4, 'capped at max_zoom (4)');
    fd.el.dispatchEvent(new w.WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: 4000, clientX: 100, clientY: 50 }));
    eq(fd.zm.z, 1, 'zoom out back to 1');
    // single tap unzoomed still opens the live view (after the double-tap window)
    fd.el.dispatchEvent(new P('pointerdown', { bubbles: true, button: 0, clientX: 100, clientY: 50, pointerId: 3 }));
    fd.el.dispatchEvent(new P('pointerup', { bubbles: true, button: 0, clientX: 100, clientY: 50, pointerId: 3 }));
    click(100, 50);
    ok(!dlg() || !dlg().hasAttribute('open'), 'tap waits for a possible double tap');
    await sleep(320);
    ok(dlg() && dlg().hasAttribute('open'), 'then opens the live view');
    eq(events.length, 0, 'no more-info');
    card.remove();
    const off = setup({ zoom: false, cameras: ['camera.front_door'] });
    ok(!off.card._tiles[0].el.classList.contains('zoomable'), 'zoom: false turns it off');
    const C2 = off.w.customElements.get('glasshouse-camera-card');
    let threw = false;
    try { new C2().setConfig({ cameras: ['camera.a'], max_zoom: 20 }); } catch (e) { threw = true; }
    ok(threw, 'max_zoom range');
    off.card.remove();
  }

  console.log('config');
  {
    const { w, card } = setup();
    const C = w.customElements.get('glasshouse-camera-card');
    const bad = (cfg) => { try { new C().setConfig(cfg); return false; } catch (e) { return /glasshouse-camera-card/.test(e.message); } };
    ok(bad({}), 'cameras required');
    ok(bad({ cameras: [] }), 'cameras non-empty');
    ok(bad({ cameras: [{ name: 'x' }] }), 'camera needs entity');
    ok(bad({ cameras: [{ entity: 'camera.a', person: 'nope' }] }), 'sensor must be an entity id');
    ok(bad({ cameras: ['camera.a'], columns: 9 }), 'columns range');
    ok(bad({ cameras: ['camera.a'], refresh: -1 }), 'refresh >= 0');
    ok(bad({ cameras: ['camera.a'], aspect_ratio: 'wide' }), 'aspect ratio format');
    ok(bad({ cameras: [{ entity: 'camera.a', tap_action: 'toggle' }] }), 'tap_action values');
    ok(!bad({ cameras: [{ entity: 'camera.a', tap_action: { action: 'more-info' } }], columns: 'auto', aspect_ratio: '4:3', refresh: 0 }), 'valid config');
    eq(card.getGridOptions(), { columns: 'full', rows: 'auto' }, 'getGridOptions');
    eq(C.getStubConfig({ states: { 'camera.a': {}, 'light.b': {} } }), { title: 'Cameras', cameras: [{ entity: 'camera.a' }] }, 'stub config');
    ok(card.getCardSize() >= 4, 'card size');
    card.remove();
  }

  console.log('info bar on hover / tap');
  {
    const { w, card } = setup({ info_bar: 'hover', zoom: false, cameras: [{ entity: 'camera.front_door' }] });
    const t = card._tiles[0];
    ok(card.shadowRoot.querySelector('ha-card').classList.contains('hoverbar'), 'hover mode marks the card');
    const dlg = card.shadowRoot.querySelector('dialog');
    const press = (type) => { const e = new w.MouseEvent('pointerdown', { bubbles: true, button: 0 }); Object.defineProperty(e, 'pointerType', { value: type }); t.el.dispatchEvent(e); t.el.dispatchEvent(new w.MouseEvent('pointerup', { bubbles: true })); };
    press('touch'); t.el.click();
    ok(t.el.classList.contains('bar-on') && !dlg.hasAttribute('open'), 'touch: first tap shows the bar, no live view');
    press('touch'); t.el.click();
    ok(dlg.hasAttribute('open'), 'touch: a tap while the bar shows opens the live view');
    dlg.querySelector('.close').click();
    t.el.classList.remove('bar-on');
    press('mouse'); t.el.click();
    ok(dlg.hasAttribute('open'), 'mouse: a click opens the live view straight away');
    dlg.querySelector('.close').click();
    const { card: c2 } = setup({ zoom: false, cameras: [{ entity: 'camera.front_door' }] });
    ok(!c2.shadowRoot.querySelector('ha-card').classList.contains('hoverbar'), 'default: bar always shown');
  }

  console.log('view switch (view_select)');
  {
    const { w, mock, card } = setup({ zoom: false, cameras: [{ entity: 'camera.front_door', view_select: 'select.printer_view' }] });
    const t = card._tiles[0];
    ok(t.vsw.hidden, 'hidden while the select entity is missing');
    mock.current.states['select.printer_view'] = { entity_id: 'select.printer_view', state: 'unknown', attributes: {} }; // the mock only updates known ids
    mock.setState('select.printer_view', 'main', { options: ['main', 'birdseye'] });
    const opts = [...t.vsw.querySelectorAll('.vo')];
    eq(opts.map((b) => b.textContent), ['Main', "Bird's eye"], 'one pill per option, readable labels');
    ok(!t.vsw.hidden && opts[0].classList.contains('on'), 'current option highlighted');
    const before = mock.calls.length;
    const dlg = card.shadowRoot.querySelector('dialog');
    opts[1].click();
    eq(mock.calls.slice(before), [{ domain: 'select', service: 'select_option', data: { entity_id: 'select.printer_view', option: 'birdseye' } }], 'tap calls select.select_option');
    ok(opts[1].classList.contains('on') && opts[1].classList.contains('busy'), 'tapped pill shows at once (pending)');
    ok(!dlg.hasAttribute('open'), 'tapping the switch does not open the live view');
    mock.setState('select.printer_view', 'birdseye', { options: ['main', 'birdseye'] });
    ok(opts[1].classList.contains('on') && !opts[1].classList.contains('busy'), 'settles when HA reports the new option');
    opts[1].click();
    eq(mock.calls.length, before + 1, 'tapping the current option does nothing');
    // the larger live view has the same switch, in sync with the tile
    t.el.click();
    ok(dlg.hasAttribute('open'), 'live view opens');
    const lv = dlg.querySelector('.sh-vsw');
    ok(lv && !lv.hidden, 'live view shows the switch');
    const lopts = [...lv.querySelectorAll('.vo')];
    ok(lopts[1].classList.contains('on'), 'live view switch shows the current option');
    const n = mock.calls.length;
    lopts[0].click();
    eq(mock.calls.slice(n).map((c) => c.data.option), ['main'], 'tap in the live view calls select_option');
    ok(lopts[0].classList.contains('on') && opts[0].classList.contains('on'), 'tile and live view switch move together');
    ok(dlg.hasAttribute('open'), 'live view stays open after switching');
    mock.setState('select.printer_view', 'main', { options: ['main', 'birdseye'] });
    dlg.querySelector('.close').click();
    const { card: c3 } = setup({ zoom: false, cameras: [{ entity: 'camera.front_door' }] });
    c3._tiles[0].el.click();
    ok(!c3.shadowRoot.querySelector('dialog .sh-vsw'), 'no view_select: no switch in the live view');
    mock.setState('select.printer_view', 'unavailable', { options: ['main', 'birdseye'] });
    ok(t.vsw.hidden, 'hidden while the select is unavailable');
    const { card: c2 } = setup({ zoom: false, cameras: [{ entity: 'camera.front_door' }] });
    ok(c2._tiles[0].vsw.hidden, 'no view_select: no switch');
    let threw = false;
    try { setup({ cameras: [{ entity: 'camera.front_door', view_select: 'sensor.x' }] }); } catch (e) { threw = true; }
    ok(threw, 'view_select must be a select entity');
  }

  console.log('view rotation (view_rotate)');
  {
    const { mock, card } = setup({ zoom: false, cameras: [{ entity: 'camera.front_door', view_select: 'select.printer_view', view_rotate: { birdseye: -90 } }] });
    const t = card._tiles[0];
    mock.current.states['select.printer_view'] = { entity_id: 'select.printer_view', state: 'unknown', attributes: {} };
    mock.setState('select.printer_view', 'main', { options: ['main', 'birdseye'] });
    ok(!t.el.classList.contains('rq'), 'main: not rotated');
    ok(t.rotor.parentNode === t.media && t.fader.imgs.every((i) => i.parentNode === t.rotor), 'frames live in the rotor, inside the zoom layer');
    t.vsw.querySelectorAll('.vo')[1].click();
    ok(!t.el.classList.contains('rq'), 'a pending tap does not rotate yet (waits for the camera)');
    mock.setState('select.printer_view', 'birdseye');
    ok(t.el.classList.contains('rq') && t.el.style.getPropertyValue('--rot') === '-90deg', "bird's eye: tile turned 90° counter-clockwise");
    t.el.click();
    const stage = card.shadowRoot.querySelector('dialog .stage');
    ok(stage.classList.contains('rq') && stage.style.getPropertyValue('--rot') === '-90deg', 'live view rotated too');
    mock.setState('select.printer_view', 'main');
    ok(!t.el.classList.contains('rq') && !stage.classList.contains('rq'), 'back to main: rotation removed in both');
    card.shadowRoot.querySelector('dialog .close').click();
    let threw = false;
    try { setup({ cameras: [{ entity: 'camera.front_door', view_select: 'select.x', view_rotate: { a: 45 } }] }); } catch (e) { threw = true; }
    ok(threw, 'view_rotate only takes quarter turns');
    // fixed aspect: main keeps the card's shape; a turned view uses the camera's real shape
    const { mock: m2, card: c4 } = setup({ zoom: false, aspect_ratio: '16:10', cameras: [{ entity: 'camera.front_door', view_select: 'select.printer_view', view_rotate: { birdseye: 90 } }] });
    const t4 = c4._tiles[0];
    m2.current.states['select.printer_view'] = { entity_id: 'select.printer_view', state: 'unknown', attributes: {} };
    m2.setState('select.printer_view', 'main', { options: ['main', 'birdseye'] });
    c4._setNatural(t4.el, 1632, 1224);
    ok(!t4.el.style.getPropertyValue('--arw') && t4.el.style.getPropertyValue('--nw') === '1632', 'fixed aspect: natural size noted, tile shape untouched');
    m2.setState('select.printer_view', 'birdseye');
    ok(t4.el.classList.contains('rq') && t4.el.style.getPropertyValue('--rot') === '90deg', 'clockwise quarter turn');
    m2.setState('select.printer_view', 'main');
    ok(!t4.el.classList.contains('rq'), 'back to main: card shape again');
    const { card: c5 } = setup({ zoom: false, aspect_ratio: 'auto', cameras: [{ entity: 'camera.front_door' }] });
    c5._setNatural(c5._tiles[0].el, 1680, 1080);
    ok(c5._tiles[0].el.style.getPropertyValue('--arw') === '1680', 'auto aspect still follows the picture');
    // other cards open the live view through openLive(); closing it announces gh-live-closed
    const { card: c6 } = setup({ zoom: false, cameras: [{ entity: 'camera.front_door' }, { entity: 'camera.driveway' }] });
    const d6 = c6.shadowRoot.querySelector('dialog');
    let closed = null;
    c6.addEventListener('gh-live-closed', (e) => { closed = e.detail.entity; });
    ok(c6.openLive('camera.driveway') && d6.hasAttribute('open') && c6._live.t.cam.entity === 'camera.driveway', 'openLive opens the named camera');
    d6.querySelector('.close').click();
    eq(closed, 'camera.driveway', 'closing reports gh-live-closed');
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  windows.forEach((w) => w.close());
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
