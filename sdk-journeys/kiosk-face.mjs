// Journey: Kiosk Face (continuous, happy flow) — a kiosk that continuously
// detects a face and verifies it. Face video is injected into the fake camera.
//   node sdk-journeys/kiosk-face.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

// Kiosk face DETECTION wants a fuller, steadier face than the close-up verify
// clip gives: zoom out so the whole head sits in frame, and play at half speed so
// there's gentle (not jittery) motion for the continuous detector to lock onto.
const KIOSK_ZOOM = 0.75; // <1 = zoom out (smaller face, more margin)
const KIOSK_RATE = 0.5;  // <1 = slow-mo (smooth, stable — less movement per frame)

const VERIFIED = /welcome|verified|match|found|success|hello|Failed|error|not recognized|no match/i;
const BACKEND = /BiometricLogin|BiometricVerify|VerifyAndSearch|Search|GetUserDetails/i;

// WARM-UP WORKAROUND for the first-kiosk-mount miss.
// The on-device continuous-face DETECTOR model loads on the FIRST kiosk mount of a
// session and never locks on while loading (~60s); the NEXT kiosk mount, with the
// model resident, detects within seconds. Crucially this "next mount" must be a
// DIFFERENT kiosk card — re-opening the SAME card via client-side home() does not
// behave like a fresh second mount (confirmed: same-card re-mount still missed).
// So we burn a sacrificial mount on the Secure Kiosk card to warm the detector,
// then open Kiosk Face to actually verify.
const WARMUP_MS = 60000; // sacrificial Secure-Kiosk mount: let the detector model load
const DETECT_MS = 40000; // real Kiosk-Face mount on the now-warm detector

export async function kioskFace(s) {
  const mountKioskFace = async () => {
    await s.page.evaluate(() => window.__ensureCanvas());
    await s.injectVideo(MEDIA.faceVideoVerify, 'contain', KIOSK_ZOOM, 0, KIOSK_RATE);
    await s.openCard('Kiosk Face');
    await s.page.waitForTimeout(1500);
    await s.injectVideo(MEDIA.faceVideoVerify, 'contain', KIOSK_ZOOM, 0, KIOSK_RATE); // re-assert after scanner view mounts
  };
  const mountWarmCard = async () => {
    await s.page.evaluate(() => window.__ensureCanvas());
    await s.injectVideo(MEDIA.faceVideoVerify, 'fill');
    await s.openCard('Secure Kiosk');
    await s.page.waitForTimeout(1500);
    await s.injectVideo(MEDIA.faceVideoVerify, 'fill');
  };

  // Patient wait that NEVER throws ModelStall — the point of warm-up is to sit
  // through the model load, not abort on it (a rebuild would reset warm-up).
  const watch = async (ms) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (s.sawRequest(BACKEND)) return 'OK';
      const h = await s.hints().catch(() => '');
      if (VERIFIED.test(h)) return 'OK';
      await s.page.waitForTimeout(1000);
    }
    return 'TIMEOUT';
  };

  // Phase 1 — sacrificial warm-up on a DIFFERENT kiosk card (Secure Kiosk).
  await mountWarmCard();
  await watch(WARMUP_MS);
  s.newReqs = []; // discard warm-up traffic; only the real Kiosk Face run counts

  // Phase 2 — open Kiosk Face on the now-warm detector; this is the one that verifies.
  s.log('  kiosk-face: detector warmed via Secure Kiosk -> open Kiosk Face to detect');
  await s.home();
  await s.page.waitForTimeout(800);
  await mountKioskFace();
  await watch(DETECT_MS);

  const hints = await s.hints();
  const backendError = /Failed|journey error|not recognized|no match/i.test(hints);
  return { ok: s.sawRequest(BACKEND) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(kioskFace, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
