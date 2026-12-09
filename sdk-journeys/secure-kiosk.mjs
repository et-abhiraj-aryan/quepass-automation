// Journey: Secure Kiosk (continuous, happy flow) — the secure variant of Kiosk
// Face: continuously detects a face and verifies it. Face video injected.
//   node sdk-journeys/secure-kiosk.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

// Try the same zoomed-out framing kiosk-face uses (whole head in frame, gentle
// slow-mo) instead of 'fill'. Tune/revert via these constants.
const KIOSK_ZOOM = 0.75;
const KIOSK_RATE = 0.5;

export async function secureKiosk(s) {
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.injectVideo(MEDIA.faceVideoVerify, 'contain', KIOSK_ZOOM, 0, KIOSK_RATE);
  await s.openCard('Secure Kiosk');
  await s.page.waitForTimeout(1500);
  await s.injectVideo(MEDIA.faceVideoVerify, 'contain', KIOSK_ZOOM, 0, KIOSK_RATE);

  await s.waitUntil(
    (h) => /welcome|verified|match|found|success|hello|granted|Failed|error|not recognized|no match|denied/i.test(h) ||
      s.sawRequest(/BiometricLogin|BiometricVerify|VerifyAndSearch|Search|GetUserDetails/i),
    { label: 'secure-kiosk', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /Failed|journey error|not recognized|no match|denied/i.test(hints);
  return { ok: s.sawRequest(/BiometricLogin|BiometricVerify|VerifyAndSearch|Search|GetUserDetails/i) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(secureKiosk, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
