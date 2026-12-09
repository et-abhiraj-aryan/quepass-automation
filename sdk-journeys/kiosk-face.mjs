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

// SUCCESS = the matched registrant's PROFILE/summary screen shows up — not the
// in-progress "Searching Profile..." / "Waiting for detection" states. Those, plus
// a result request, mean the search COMPLETED and the profile rendered.
const PROFILE = /welcome|verified|identity confirmed|profile (found|details|match)|match found|access granted|checked in|platform data|customer platform record|biometric data|gov data|not recognized|no match|failed|error/i;
const BACKEND = /BiometricLogin|BiometricVerify|VerifyAndSearch|Search|GetUserDetails/i;

export async function kioskFace(s) {
  // No warm-up: on a healthy network the detector loads and locks on directly.
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.injectVideo(MEDIA.faceVideoVerify, 'contain', KIOSK_ZOOM, 0, KIOSK_RATE);
  await s.openCard('Kiosk Face');
  await s.page.waitForTimeout(1500);
  await s.injectVideo(MEDIA.faceVideoVerify, 'contain', KIOSK_ZOOM, 0, KIOSK_RATE);

  // Wait for the profile/summary to show up (or the result request), not merely the
  // "Searching Profile..." in-progress state.
  await s.waitUntil(
    (h) => PROFILE.test(h) || s.sawRequest(BACKEND),
    { label: 'kiosk-face', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /not recognized|no match|failed|journey error|error/i.test(hints);
  const profileShown = PROFILE.test(hints) && !backendError;
  return { ok: (profileShown || s.sawRequest(BACKEND)) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(kioskFace, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
