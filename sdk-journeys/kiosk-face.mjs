// Journey: Kiosk Face (continuous, happy flow) — a kiosk that continuously
// detects a face and verifies it. Face video is injected into the fake camera.
//   node sdk-journeys/kiosk-face.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function kioskFace(s) {
  // Kiosk auto-starts the camera on mount, so put the face on-canvas first.
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.injectVideo(MEDIA.faceVideo);
  await s.openCard('Kiosk Face');
  await s.page.waitForTimeout(1500);
  await s.injectVideo(MEDIA.faceVideo); // re-assert after the scanner view mounts

  await s.waitUntil(
    (h) => /welcome|verified|match|found|success|hello|Failed|error|not recognized|no match/i.test(h) ||
      s.sawRequest(/BiometricLogin|BiometricVerify|VerifyAndSearch|Search|GetUserDetails/i),
    { label: 'kiosk-face', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /Failed|journey error|not recognized|no match/i.test(hints);
  return { ok: s.sawRequest(/BiometricLogin|BiometricVerify|VerifyAndSearch|Search|GetUserDetails/i) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(kioskFace, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
