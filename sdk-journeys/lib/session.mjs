// Reusable driver for the QuePass Agent Kiosk SDK (alpha-wsdk.quepass.ae).
//
// Shared by every journey script in ../. Encapsulates the hard-won bits:
//   - launch Chromium with a fake camera + a canvas-video injection layer
//   - configure the SDK via the credentials-only flow (the path that initializes)
//   - inject a real passport/face VIDEO as the camera (stills don't pass doc liveness)
//   - model-stall-aware waits: if "Preparing scanner models…" hangs >5s, abort so the
//     caller can restart the whole session (the on-device models re-download per run
//     and intermittently stall)
//
// Journeys are the feature cards on the landing page (Platform Registration,
// Authenticate, Transaction, …). See ../README.md.
import { chromium, firefox, webkit } from 'playwright';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

/** True when the given module (import.meta.url) is the script being run directly. */
export const isMain = (metaUrl) => {
  try { return !!process.argv[1] && metaUrl === pathToFileURL(process.argv[1]).href; }
  catch { return false; }
};

/** Read BASE_URL / AUTH_EMAIL / AUTH_PASSWORD / CHANNEL from .env (no dotenv dep). */
export function loadEnv(envPath = '.env') {
  const txt = fs.readFileSync(path.resolve(envPath), 'utf8');
  const g = (k) => (txt.match(new RegExp('^' + k + '=(.*)$', 'm')) || [])[1]?.trim() || '';
  const e = { baseUrl: g('BASE_URL'), email: g('AUTH_EMAIL'), password: g('AUTH_PASSWORD'), channel: g('CHANNEL') };
  for (const k of ['baseUrl', 'email', 'password', 'channel'])
    if (!e[k]) throw new Error(`Missing ${k} in ${envPath}`);
  // Optional document fields used by document-based journeys.
  e.docNumber = process.env.DOC_NUMBER || g('DOC_NUMBER');
  e.docCountry = process.env.DOC_COUNTRY || g('DOC_COUNTRY') || 'India';
  // Event used by the event-based journeys.
  e.eventName = process.env.EVENT_NAME || g('EVENT_NAME') || g('DEFAULT_EVENT') || '';
  return e;
}

export const b64 = (p) => fs.readFileSync(path.resolve(p)).toString('base64');
// Cache the (potentially multi-MB) base64 data URL per file — injectVideo is
// called several times per journey, and re-reading + re-encoding a 5 MB clip each
// time is a big chunk of the "clip took so long to load" delay.
const _dataUrlCache = new Map();
export const dataUrl = (p) => {
  const abs = path.resolve(p);
  let u = _dataUrlCache.get(abs);
  if (!u) { u = `data:video/mp4;base64,${fs.readFileSync(abs).toString('base64')}`; _dataUrlCache.set(abs, u); }
  return u;
};

// Default fake-device file: a neutral grey y4m, ALWAYS auto-generated (see
// ensureFakeDeviceY4M). The canvas injection layer overrides the real camera
// content, so this file's only job is to be a valid, non-identifying device.
// Deliberately NOT face.y4m — that name may hold a recorded face clip, and if any
// getUserMedia ever fell back to the device it would leak that face.
const DEFAULT_FACE_Y4M = path.resolve('fixtures/media/fake-device.y4m');

/**
 * Ensure a valid y4m exists for Chromium's --use-file-for-fake-video-capture.
 * The content is irrelevant (the canvas injection layer replaces the stream), so
 * if the file is missing we write a tiny neutral-grey YUV4MPEG2 clip. This keeps
 * the repo free of the large recorded y4m — a fresh clone just needs `.env`.
 */
function ensureFakeDeviceY4M(p = DEFAULT_FACE_Y4M) {
  try { if (fs.existsSync(p) && fs.statSync(p).size > 0) return p; } catch {}
  const W = 128, H = 128; // tiny; the real camera content comes from the canvas
  const header = Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg\n`, 'ascii');
  const frameHdr = Buffer.from('FRAME\n', 'ascii');
  const yPlane = Buffer.alloc(W * H, 128);            // mid-grey luma
  const uPlane = Buffer.alloc((W / 2) * (H / 2), 128); // neutral chroma
  const vPlane = Buffer.alloc((W / 2) * (H / 2), 128);
  const frame = Buffer.concat([frameHdr, yPlane, uPlane, vPlane]);
  // A few frames so the looping fake device has something to cycle.
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.concat([header, frame, frame, frame]));
  return p;
}

// Injected into every page before app code: a canvas exposed as the camera whose
// content is a <video> we swap per step, plus getUserMedia relaxing + native-disguise.
function initScript() {
  const md = navigator.mediaDevices; if (!md || !md.getUserMedia) return;
  const proto = Object.getPrototypeOf(md); const origGUM = proto.getUserMedia;
  const w = window; const CW = 1280, CH = 960; let cv = null, cx = null, vid = null, img = null, mode = 'contain', zoom = 1, rot = 0;
  const ensure = () => {
    if (cv) return;
    cv = document.createElement('canvas'); cv.width = CW; cv.height = CH; cx = cv.getContext('2d');
    const loop = () => {
      if (cx) {
        if (img && img.complete && img.naturalWidth) {
          // Still image (e.g. a QR code): white background, centered, with a
          // quiet zone so detectors can find the finder patterns.
          if (cv.width !== CW || cv.height !== CH) { cv.width = CW; cv.height = CH; }
          cx.fillStyle = '#fff'; cx.fillRect(0, 0, cv.width, cv.height);
          const iw = img.naturalWidth, ih = img.naturalHeight;
          const s = Math.min(cv.width / iw, cv.height / ih) * 0.85;
          const dw = iw * s, dh = ih * s;
          cx.drawImage(img, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
        } else if (vid && vid.videoWidth) {
          const iw = vid.videoWidth, ih = vid.videoHeight;
          if (mode === 'fill') {
            // Size the canvas to the video's own aspect ratio and draw it edge to
            // edge: no grey borders AND no crop/zoom. The captured stream is the
            // video, exactly. Best for face capture (the model rejects frame edges).
            if (cv.width !== iw || cv.height !== ih) { cv.width = iw; cv.height = ih; }
            cx.drawImage(vid, 0, 0, iw, ih);
          } else {
            if (cv.width !== CW || cv.height !== CH) { cv.width = CW; cv.height = CH; }
            cx.fillStyle = '#8b8b8b'; cx.fillRect(0, 0, cv.width, cv.height);
            // After a 90/270 rotation the video's effective footprint has its
            // width/height swapped, so fit the rotated bounding box to the canvas.
            const swap = rot === 90 || rot === 270;
            const ew = swap ? ih : iw, eh = swap ? iw : ih;
            const base = mode === 'cover' ? Math.max(cv.width / ew, cv.height / eh) : Math.min(cv.width / ew, cv.height / eh);
            const s = base * zoom; // zoom lets document scans fill the scanner frame without full cover
            const dw = iw * s, dh = ih * s;
            if (rot) {
              cx.save();
              cx.translate(cv.width / 2, cv.height / 2);
              cx.rotate((rot * Math.PI) / 180);
              cx.drawImage(vid, -dw / 2, -dh / 2, dw, dh);
              cx.restore();
            } else {
              cx.drawImage(vid, (cv.width - dw) / 2, (cv.height - dh) / 2, dw, dh);
            }
          }
        } else {
          if (cv.width !== CW || cv.height !== CH) { cv.width = CW; cv.height = CH; }
          cx.fillStyle = '#8b8b8b'; cx.fillRect(0, 0, cv.width, cv.height);
        }
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  };
  w.__ensureCanvas = () => { ensure(); };
  w.__setZoom = (z) => { zoom = z || 1; };
  w.__setRotate = (r) => { rot = ((r || 0) % 360 + 360) % 360; };
  // Reset the canvas to the default size and clear any prior video/image, so every
  // capture starts from an identical state (otherwise a previous journey's fill
  // resize carries over and the SDK frames the next capture differently).
  w.__resetCanvas = () => { ensure(); if (cv) { cv.width = CW; cv.height = CH; } vid = null; img = null; mode = 'contain'; zoom = 1; rot = 0; };
  w.__setCameraImage = (u) => new Promise((res, rej) => {
    ensure();
    const el = new Image();
    el.onload = () => { img = el; if (vid) { try { vid.remove(); } catch {} vid = null; } res(true); };
    el.onerror = () => rej(new Error('camera image failed to load'));
    el.src = u;
  });
  w.__setCameraVideo = (u, m, rate) => new Promise((res, rej) => {
    ensure(); if (m) mode = m;
    const el = document.createElement('video');
    el.muted = true; el.loop = true; el.playsInline = true; el.autoplay = true;
    if (rate && rate > 0) el.playbackRate = rate; // slow motion -> steadier for "Hold steady" doc scans
    el.style.cssText = 'position:fixed;left:-10000px;top:0;width:2px;height:2px;opacity:0';
    document.body.appendChild(el);
    el.onloadeddata = () => el.play().then(() => { if (rate && rate > 0) el.playbackRate = rate; if (vid) { try { vid.remove(); } catch {} } vid = el; img = null; res(true); }, rej);
    el.onerror = () => rej(new Error('camera video failed to load'));
    el.src = u;
  });
  const relax = (v) => (v && typeof v === 'object' && 'exact' in v ? { ideal: v.exact } : v);
  function fakeGUM(c) {
    const wantsVideo = !!(c && c.video);
    if (c && typeof c.video === 'object') {
      const v = { ...c.video };
      for (const k of ['width', 'height', 'frameRate', 'aspectRatio']) if (k in v) v[k] = relax(v[k]);
      delete v.deviceId; delete v.facingMode; c = { ...c, video: v };
    }
    // Audio-only (or no-video) requests pass through untouched.
    if (!wantsVideo) return origGUM.call(this, c);
    // ALWAYS serve the injection canvas for any video request. Never fall back to
    // the underlying fake-device file: a retake that reopens the camera fires a
    // fresh getUserMedia, and if we fell through to the device the raw clip would
    // show through (e.g. a real face) until the step re-injects. Build the canvas
    // on demand if it doesn't exist yet so there is never a frame without it.
    ensure();
    return Promise.resolve(cv.captureStream(30));
  }
  Object.defineProperty(fakeGUM, 'name', { value: 'getUserMedia' });
  Object.defineProperty(proto, 'getUserMedia', { value: fakeGUM, writable: true, configurable: true });
  const nts = Function.prototype.toString;
  function sts() {
    if (this === fakeGUM) return 'function getUserMedia() { [native code] }';
    if (this === sts) return 'function toString() { [native code] }';
    return nts.call(this);
  }
  Object.defineProperty(Function.prototype, 'toString', { value: sts, writable: true, configurable: true });
}

/** Thrown when the on-device scanner models stall; runWithRetry restarts the session. */
export class ModelStall extends Error { constructor(where) { super(`model-prep stall >5s at ${where}`); this.name = 'ModelStall'; } }

// Terminal failure screens the SDK dead-ends on. Seeing any of these means the
// journey has failed — bail IMMEDIATELY instead of waiting out a timeout, so a
// failing test costs seconds, not minutes (automation should be fast).
const ERROR_SCREEN = /journey error occurred|back to home|verification failed|couldn't start the scanner|could ?n't start|something went wrong|please try again|unable to process|request failed/i;

/**
 * A live SDK session: a headed/headless browser already launched with the fake
 * camera + injection layer. Call configure() then drive the feature cards.
 */
export class Session {
  constructor(opts = {}) { this.opts = opts; this.newReqs = []; }

  static async launch(opts = {}) {
    const s = new Session(opts);
    const faceDevice = ensureFakeDeviceY4M(opts.faceDevice || DEFAULT_FACE_Y4M);
    // OPT-IN engine: BROWSER_ENGINE=chromium|firefox|webkit (default chromium).
    // Firefox/WebKit are different engines — their camera + GPU behavior differs,
    // useful for isolating whether "Couldn't start the scanner" is Chromium-specific.
    const engineName = (opts.engine || process.env.BROWSER_ENGINE || 'chromium').toLowerCase();
    const ENGINES = { chromium, firefox, webkit };
    const engine = ENGINES[engineName] || chromium;

    const launchOpts = { headless: opts.headless ?? false };
    if (engineName === 'chromium') {
      // The --use-fake-*-for-media-stream flags are Chromium-only; Firefox/WebKit
      // rely purely on our getUserMedia->canvas override in the init script.
      launchOpts.args = [
        '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream',
        `--use-file-for-fake-video-capture=${faceDevice}`,
        // Keep the canvas-camera animation loop running at full rate even when the
        // headed window is unfocused/occluded (otherwise rAF throttles and the
        // injected face freezes mid-capture → face journeys flake in headed mode).
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
      ];
      // OPT-IN: real installed Chrome (hardware GPU) via BROWSER_CHANNEL=chrome, and/or
      // force GPU on bundled Chromium via GPU=1. The SDK's on-device scanner models
      // compile under WebGL/WebGPU; Chromium's default software renderer makes that
      // cold prep slow and sometimes fail ("Couldn't start the scanner").
      const channel = opts.channel || process.env.BROWSER_CHANNEL;
      if (channel) launchOpts.channel = channel;
      if (opts.gpu ?? (process.env.GPU === '1')) {
        launchOpts.args.push('--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy', '--enable-unsafe-webgpu');
        if (launchOpts.headless) launchOpts.args.push('--headless=new'); // new headless supports the GPU stack
      }
    }
    s.engineName = engineName;
    s.browser = await engine.launch(launchOpts);
    // Reuse a saved session (persisted credentials) so configure() can skip the
    // manual settings flow. SDK_STATE (or opts.statePath) points at the file.
    s.statePath = opts.statePath || process.env.SDK_STATE || '.sdk-state.json';
    // 'camera' permission grant is a Chromium feature; Firefox/WebKit reject it and
    // don't need it (our init script replaces getUserMedia with a canvas stream).
    const ctxOpts = engineName === 'chromium' ? { permissions: ['camera'] } : {};
    if (s.statePath && fs.existsSync(path.resolve(s.statePath))) ctxOpts.storageState = path.resolve(s.statePath);
    s.ctx = await s.browser.newContext(ctxOpts);
    await s.ctx.addInitScript(initScript);
    s.page = await s.ctx.newPage();
    s.page.setDefaultTimeout(opts.defaultTimeout || 15000);
    // Track the business endpoints (ignore the per-session boilerplate).
    const boiler = /handshake|Init|GetConfiguration|registerDeviceMeta|TriggerJourney|pushActivity/;
    s.page.on('request', (r) => {
      const u = r.url();
      if (u.includes('quepass.ae/v1')) {
        const p = u.replace(/\?.*/, '').split('/v1/')[1];
        if (p && !boiler.test(p)) { s.newReqs.push(p); if (opts.logNet !== false) console.log(`   >>> ${r.method()} v1/${p}`); }
      }
    });
    // Capture the backend journey id (shown in the report so a failure can be
    // traced in the platform logs). TriggerJourney starts a journey and returns
    // its id; other endpoints echo it back too.
    s.journeyId = null;
    s.page.on('response', async (r) => {
      const u = r.url();
      if (!u.includes('quepass.ae/v1')) return;
      if (!/TriggerJourney|StartJourney|CreateJourney/i.test(u) && s.journeyId) return;
      try {
        const ct = (r.headers()['content-type'] || '');
        if (!ct.includes('json')) return;
        const body = await r.json();
        const id = body?.journeyId || body?.journey_id || body?.data?.journeyId ||
          body?.data?.journey_id || body?.result?.journeyId || body?.id;
        if (id && typeof id === 'string') s.journeyId = id;
      } catch { /* body unavailable / not json */ }
    });
    return s;
  }

  log(m) { if (this.opts.quiet !== true) console.log(m); }
  async close() { try { await this.page.waitForTimeout(300); } catch {} try { await this.browser.close(); } catch {} }

  /** Persist the browser session (credentials etc.) so later runs skip the
   *  manual settings flow. Writes to statePath (SDK_STATE). */
  async saveState(file = this.statePath) {
    if (!file) return false;
    await this.ctx.storageState({ path: path.resolve(file) });
    return true;
  }
  sawRequest(re) { return this.newReqs.some((p) => re.test(p)); }

  /** Visible, actionability-filtered status/instruction text on the current screen. */
  async hints() {
    return (await this.page.$$eval('body *', (els) => {
      const t = els.map((e) => (e.childElementCount === 0 ? (e.textContent || '').trim() : '')).filter((s) => s && s.length < 60);
      return [...new Set(t)].filter((s) => /steady|hold|move|closer|farther|detect|align|scan|captur|process|wait|fail|error|retry|success|good|analy|prepar|selecting|searching|profile|position|welcome|granted|denied|smile|look|turn|blink|liveness|complete|signed|verif|match|found|no\s|uid|result/i.test(s));
    })).join(' | ');
  }

  /**
   * Poll until `predicate(hintText)` is true. Throws ModelStall if the scanner
   * model-prep hint persists >5s. Returns 'OK' | 'TIMEOUT'.
   */
  async waitUntil(predicate, { label = 'step', timeoutMs = 45000, failFast = true } = {}) {
    const start = Date.now(); let modelStart = 0;
    while (Date.now() - start < timeoutMs) {
      let h = '';
      try { h = await this.hints(); } catch { await this.page.waitForTimeout(400); continue; }
      // Bail immediately when the SDK dead-ends on its error screen ("A journey
      // error occurred" / "Back to Home") — no point waiting out the full timeout.
      if (failFast && ERROR_SCREEN.test(h) && !(await predicate(h))) return 'ERROR';
      // "Preparing scanner models" is normal on a COLD start (first scan of a
      // fresh session) and can legitimately take ~15-20s. Only treat it as a true
      // stall if it persists well beyond that, so we don't needlessly rebuild the
      // session (which just cold-starts the models all over again).
      if (/Preparing scanner models/i.test(h)) {
        if (!modelStart) modelStart = Date.now();
        else if (Date.now() - modelStart > 30000) throw new ModelStall(label);
      } else modelStart = 0;
      if (await predicate(h)) return 'OK';
      await this.page.waitForTimeout(800);
    }
    return 'TIMEOUT';
  }

  /** Return true if the SDK is sitting on its terminal error screen. */
  async onErrorScreen() {
    const h = await this.hints().catch(() => '');
    return ERROR_SCREEN.test(h);
  }

  /** Credentials-only config: the path that actually initializes the SDK.
   *  If the creds already persist (reload, or a loaded storageState), the app
   *  auto-initializes and we skip the manual settings flow. */
  async configure(env) {
    const p = this.page;
    this.baseUrl = env.baseUrl;
    await p.goto(env.baseUrl, { waitUntil: 'domcontentloaded' });
    // Already configured? The grid + an enabled Start button appear without the
    // settings flow. Give the auto re-init a moment, then check.
    const anyStartQuick = p.getByRole('button', { name: /^(Start Registration|Start)$/ }).first();
    for (let i = 0; i < 6; i++) {
      if (await anyStartQuick.isEnabled().catch(() => false)) return true;
      if (await p.getByRole('button', { name: 'Update Settings' }).count().catch(() => 0)) break;
      await p.waitForTimeout(500);
    }
    if (!(await p.getByRole('button', { name: 'Update Settings' }).count().catch(() => 0))) {
      // No settings button and no Start yet — wait a bit more for auto-init.
      for (let i = 0; i < 10; i++) { if (await anyStartQuick.isEnabled().catch(() => false)) return true; await p.waitForTimeout(500); }
    }
    await p.getByRole('button', { name: 'Update Settings' }).click();
    await p.getByRole('button', { name: 'Enter credentials' }).click();
    await p.getByRole('textbox', { name: 'Base URL' }).fill(env.baseUrl);
    await p.getByRole('textbox', { name: 'Email' }).fill(env.email);
    await p.getByRole('textbox', { name: 'Password' }).fill(env.password);
    await p.getByRole('textbox', { name: 'Channel ID' }).fill(env.channel);
    await p.getByRole('button', { name: 'Update setting', exact: true }).click();
    // Any feature "Start" button enabling means Init + GetConfiguration are done.
    const anyStart = p.getByRole('button', { name: /^(Start Registration|Start)$/ }).first();
    for (let i = 0; i < 20; i++) { if (await anyStart.isEnabled().catch(() => false)) return true; await p.waitForTimeout(1000); }
    return false;
  }

  /** Click a feature card's action button (its name as shown on the landing page). */
  async openFeature(buttonName) {
    // The grid button can be briefly DISABLED while the page settles (e.g. right
    // after a Settings/Gov-Verification toggle, or while a prior journey's screen
    // is still tearing down). Clicking it then times out, so wait for enabled.
    const btn = this.page.getByRole('button', { name: buttonName }).first();
    await btn.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    for (let i = 0; i < 30; i++) { // up to ~15s for it to become enabled
      if (!(await btn.isDisabled().catch(() => true))) break;
      await this.page.waitForTimeout(500);
    }
    await btn.click({ timeout: 10000 });
  }

  /** Open the Settings panel. After a successful init the entry point is a gear
   *  "Open settings" button; before init it's "Update Settings". */
  async openSettings() {
    const open = this.page.getByRole('button', { name: 'Open settings' }).first();
    if (await open.count().catch(() => 0)) await open.click({ timeout: 8000 });
    else await this.page.getByRole('button', { name: 'Update Settings' }).first().click({ timeout: 8000 });
    await this.page.waitForTimeout(1200);
  }

  /** Toggle the Mode → "Gov Verification" (govIntegration) checkbox and save.
   *  The option only appears in Settings AFTER a successful SDK init (below
   *  "Response Control"). Enables the Manual Entry registration path. */
  async setGovVerification(on = true) {
    await this.openSettings();
    const cb = this.page.locator('input[name="govIntegration"]');
    const isOn = await cb.isChecked().catch(() => false);
    if (isOn !== on) {
      await this.page.getByText('Gov Verification', { exact: false }).first().click({ timeout: 5000 });
      await this.page.waitForTimeout(300);
    }
    await this.page.getByRole('button', { name: 'Update setting', exact: true }).click({ timeout: 8000 });
    await this.page.waitForTimeout(2500);
    return true;
  }

  /**
   * Return to the landing card grid. The app has no home button and goBack is a
   * no-op on card routes, so we reload the root URL. The entered credentials
   * persist in browser storage, so this does NOT require the manual settings
   * flow again — it only triggers the cheap automatic re-init (handshake/Init/
   * GetConfiguration). Returns true when the grid is visible.
   */
  /** Click the SDK error screen's "Back to Home" control if it is showing.
   *  The control may be a button OR a link, and the label varies, so try several
   *  names across both roles. Returns true if something was found and clicked. */
  async clickBackToHome() {
    const NAME = /back to home|back home|go to home|return home|return to home|go home|back to dashboard|^home$/i;
    for (const role of ['button', 'link']) {
      const el = this.page.getByRole(role, { name: NAME }).first();
      if (await el.count().catch(() => 0)) {
        await el.click({ timeout: 4000 }).catch(() => {});
        await this.page.waitForTimeout(400);
        return true;
      }
    }
    // Last resort: any clickable element whose visible text is a home/back label.
    const byText = this.page.getByText(NAME, { exact: false }).first();
    if (await byText.count().catch(() => 0)) {
      await byText.click({ timeout: 4000 }).catch(() => {});
      await this.page.waitForTimeout(400);
      return true;
    }
    // Not found — log what IS on screen so we can learn the real label.
    const btns = await this.page.getByRole('button').allInnerTexts().catch(() => []);
    const links = await this.page.getByRole('link').allInnerTexts().catch(() => []);
    this.log(`  [back-to-home] not found. buttons=${JSON.stringify(btns)} links=${JSON.stringify(links)}`);
    return false;
  }

  async home(minCards = 12, tries = 10) {
    const count = () => this.page.$$eval('h3', (e) => e.length).catch(() => 0);
    // If the journey dead-ended on the error screen, the fastest way back to the
    // grid is its own "Back to Home" button — click it before anything else.
    await this.clickBackToHome();
    if ((await count()) >= minCards) return true;
    // Client-side route to the grid: pushState + popstate makes the SPA render
    // the landing page WITHOUT a reload, so there is NO SDK re-init — instant.
    await this.page.evaluate(() => {
      window.history.pushState({}, '', '/');
      window.dispatchEvent(new PopStateEvent('popstate'));
    }).catch(() => {});
    for (let i = 0; i < tries; i++) {
      if ((await count()) >= minCards) return true;
      await this.page.waitForTimeout(300);
    }
    // Fallback only if client nav didn't land: full reload (triggers re-init).
    await this.page.goto(this.baseUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
    for (let i = 0; i < tries; i++) {
      if ((await count()) >= minCards) return true;
      await this.page.waitForTimeout(400);
    }
    return (await count()) >= minCards;
  }

  /** Open a feature by its card heading (robust for duplicate button labels like "Start"). */
  async openCard(cardHeading) {
    const sel = `xpath=(//h3[normalize-space()=${JSON.stringify(cardHeading)}]/following::button[1])[1]`;
    // Re-resolve the locator each attempt: the kiosk view can re-render between
    // scroll and click, detaching the element ("not attached to the DOM").
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const btn = this.page.locator(sel);
        await btn.scrollIntoViewIfNeeded({ timeout: 6000 }).catch(() => {}); // click auto-scrolls; tolerate detach here
        await btn.click({ timeout: 10000 });
        return;
      } catch (e) {
        lastErr = e;
        if (!/not attached to the DOM|detached|Element is not/i.test(e.message || '')) throw e;
        await this.page.waitForTimeout(500); // let the re-render settle, then retry
      }
    }
    throw lastErr;
  }

  /** Select an event from a "Choose an event" dropdown. */
  async chooseEvent(eventName) {
    // The "Choose an event" dropdown stays DISABLED until the events list loads
    // (GetEvents). Clicking it while disabled times out ("element is not enabled"),
    // so wait for it to become enabled first.
    const dd = this.page.getByRole('button', { name: /choose an event/i }).first();
    await dd.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
    for (let i = 0; i < 40; i++) { // up to ~20s for events to load
      if (!(await dd.isDisabled().catch(() => true))) break;
      await this.page.waitForTimeout(500);
    }
    await dd.click({ timeout: 8000 }).catch(() => {});
    await this.page.waitForTimeout(800);
    const opt = this.page.getByText(eventName, { exact: true });
    if (await opt.count().catch(() => 0)) await opt.first().click({ timeout: 6000 });
    else await this.page.getByRole('option', { name: eventName }).first().click({ timeout: 6000 });
    await this.page.waitForTimeout(600);
  }

  /** Fill a textbox by its placeholder or accessible name. */
  async fill(nameOrPlaceholder, value) {
    const tb = this.page.getByRole('textbox', { name: nameOrPlaceholder });
    if (await tb.count().catch(() => 0)) return tb.first().fill(value);
    return this.page.getByPlaceholder(nameOrPlaceholder).first().fill(value);
  }

  /** Create the grey canvas, open the camera, then inject a video clip. */
  async openCameraWithVideo(openButtonName, videoPath, mode = 'contain', settleMs = 1200) {
    await this.page.evaluate(() => window.__ensureCanvas());
    await this.page.getByRole('button', { name: openButtonName }).first().click();
    await this.page.waitForTimeout(settleMs);
    await this.injectVideo(videoPath, mode);
  }

  /** Inject a video into an already-open camera (e.g. switching from doc to face).
   *  `rotate` (0/90/180/270) rotates the clip on the canvas — for document clips
   *  recorded in the wrong orientation for the scanner. */
  async injectVideo(videoPath, mode = 'contain', zoom = 1, rotate = 0, rate = 1) {
    const u = dataUrl(videoPath); // built in Node (reads the file), passed into the page
    try {
      await this.page.evaluate(async ({ u, m, z, r, pr }) => {
        window.__setZoom(z); window.__setRotate(r); await window.__setCameraVideo(u, m, pr);
      }, { u, m: mode, z: zoom, r: rotate, pr: rate });
    } catch (e) {
      // The SDK may navigate (e.g. to its error screen) exactly as we inject,
      // destroying the execution context. That's not an injection failure — the
      // surrounding wait/retry will observe the new screen. Swallow only that.
      if (!/Execution context was destroyed|navigation|Target closed|detached/i.test(e.message || '')) throw e;
    }
  }

  /**
   * Scan a document side from a looping clip, retaking if it doesn't capture.
   * Injects the clip and waits for `success(hints)`; on timeout (the scanner
   * never locked) or a "retake" prompt, re-injects and tries again, up to `tries`.
   * Returns 'OK' | 'ERROR' (SDK error screen) | 'TIMEOUT'.
   */
  async scanDoc(videoPath, success, { mode = 'contain', zoom = 1, rotate = 0, rate = 1, tries = 2, perTryMs = 22000 } = {}) {
    for (let i = 0; i < tries; i++) {
      await this.injectVideo(videoPath, mode, zoom, rotate, rate);
      // The first try of a fresh session also absorbs cold "Preparing scanner
      // models" (~15-20s); retries are fast-fail since the models are warm by then.
      const budget = i === 0 ? Math.max(perTryMs, 45000) : perTryMs;
      const r = await this.waitUntil((h) => success(h) || /please retake|did not meet/i.test(h), { label: 'doc-scan', timeoutMs: budget });
      if (r === 'ERROR') return 'ERROR';
      if (r === 'OK' && success(await this.hints())) return 'OK';
      // Not captured (timeout) or a retake prompt — click Retake if offered, then re-inject.
      await this.click(/retake|re-?scan|try again/i, { optional: true });
      await this.page.waitForTimeout(700);
      this.log(`  doc scan retake ${i + 1}/${tries}`);
    }
    return 'TIMEOUT';
  }

  /** Inject a still image (e.g. a QR code) as the camera content. */
  async injectImage(imagePath) {
    const p = path.resolve(imagePath);
    const ext = (path.extname(p).slice(1) || 'png').toLowerCase();
    const mime = ext === 'svg' ? 'image/svg+xml' : `image/${ext === 'jpg' ? 'jpeg' : ext}`;
    const u = `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
    await this.page.evaluate(async (u) => { await window.__setCameraImage(u); }, u);
  }

  /** Ensure the canvas, inject a QR/still image, then open the camera so the
   *  scanner reads our image from the very first frame. */
  async openCameraWithImage(openButtonName, imagePath, settleMs = 1200) {
    await this.page.evaluate(() => window.__ensureCanvas());
    await this.injectImage(imagePath);
    if (openButtonName) await this.page.getByRole('button', { name: openButtonName }).first().click({ timeout: 8000 }).catch(() => {});
    await this.page.waitForTimeout(settleMs);
    await this.injectImage(imagePath); // re-assert after camera (re)mounts
  }

  /**
   * Perform a face capture on the current screen: ensure the grey canvas, click
   * whatever opens/starts the camera, inject the face video, then start capture.
   *
   * Handles the "Picture did not meet the required criteria. Please retake."
   * quality rejection: when a Retake control appears, it re-injects the face and
   * re-captures (up to `retakes` times). Returns once the capture is submitted
   * (a new backend request fires) or the watch window elapses — the caller's
   * waitUntil then confirms the specific success signal.
   */
  async captureFace(faceVideo, mode = 'contain', { retakes = 2, watchMs = 20000 } = {}) {
    // Start from the default canvas state every time, so the capture stream always
    // begins identically regardless of a previous journey's fill resize.
    await this.page.evaluate(() => window.__resetCanvas());
    await this.click(/Open Camera|Start Face Capture|Start Verification|Capture|Start/, { optional: true });
    await this.page.waitForTimeout(1000);
    await this.injectVideo(faceVideo, mode);
    await this.click(/Start Face Capture|Capture|Start/, { optional: true });

    const base = this.newReqs.length;
    const retakeBtn = () => this.page.getByRole('button', { name: /retake|re-?capture|try again/i }).first();
    const start = Date.now();
    let used = 0;
    while (Date.now() - start < watchMs) {
      if (this.newReqs.length > base) return; // capture submitted to the backend
      if (await this.onErrorScreen()) return;  // SDK dead-ended — stop immediately
      const hasRetake = await retakeBtn().count().catch(() => 0);
      if (hasRetake && used < retakes) {
        used++;
        this.log(`  capture did not meet criteria -> retake ${used}/${retakes}`);
        await retakeBtn().click({ timeout: 5000 }).catch(() => {});
        await this.page.waitForTimeout(900);
        await this.injectVideo(faceVideo, mode); // re-assert the face on the reopened camera
        await this.click(/Start Face Capture|Capture|Start/, { optional: true });
        await this.page.waitForTimeout(500);
      } else if (hasRetake && used >= retakes) {
        // Retakes exhausted and it STILL wants a retake — it won't submit. Don't
        // idle until watchMs; give up now so the journey fails fast.
        this.log('  capture retakes exhausted -> give up');
        return;
      }
      await this.page.waitForTimeout(700);
    }
  }

  async click(name, { exact = false, timeout = 10000, optional = false } = {}) {
    const target = this.page.getByRole('button', { name, exact }).first();
    if (!optional) { await target.click({ timeout }); return true; }
    // Optional click: poll for the button, but BAIL THE MOMENT the SDK error screen
    // appears instead of waiting out the whole timeout. This stops journeys from
    // lingering ~15s on a dead "A journey error occurred" screen before returning,
    // so the runner can click "Back to Home" and move on immediately.
    const start = Date.now();
    while (Date.now() - start < timeout) {
      if (await target.count().catch(() => 0)) {
        try { await target.click({ timeout: 2000 }); return true; } catch { /* re-render; retry */ }
      }
      if (await this.onErrorScreen().catch(() => false)) return false; // dead-end — stop waiting
      await this.page.waitForTimeout(250);
    }
    return false;
  }
}

/**
 * Run a journey with automatic session restart on ModelStall. `task(session,env)`
 * does the whole flow on a fresh, already-configured session and returns a result.
 */
export async function runWithRetry(task, { attempts = 4, launch = {}, envPath = '.env' } = {}) {
  const env = loadEnv(envPath);
  let last;
  for (let a = 1; a <= attempts; a++) {
    const s = await Session.launch(launch);
    try {
      console.log(`\n===== session attempt ${a} =====`);
      const ok = await s.configure(env);
      if (!ok) { console.log('  SDK did not initialize'); last = 'INIT_FAIL'; await s.close(); continue; }
      await s.saveState().catch(() => {});
      const r = await task(s, env);
      await s.close();
      return r;
    } catch (e) {
      await s.close();
      if (e instanceof ModelStall) { console.log(`  ${e.message} -> restart`); last = 'MODEL_STALL'; continue; }
      throw e;
    }
  }
  return last || 'FAILED';
}
