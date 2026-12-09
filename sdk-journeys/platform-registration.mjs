// Journey: Platform Registration (happy flow)
//   Register a new user: passport scan -> face capture -> signup.
// Proven working; creates a real registrant on the backend.
//
//   node sdk-journeys/platform-registration.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function platformRegistration(s) {
  // Slow the button clicks on the way to the doc-capture screen. Rushing through
  // the steps seems to start the scanner before its on-device models have had a
  // moment to initialize, which surfaces "Couldn't start the scanner". A settle
  // pause after each step gives the SDK time to get ready. Tune via STEP_SETTLE_MS.
  const settle = +(process.env.STEP_SETTLE_MS || 2500);

  // Platform Registration card (first of the two "Start Registration" buttons).
  await s.openFeature('Start Registration');
  await s.page.waitForTimeout(settle);
  await s.click('Start Verification');
  await s.page.waitForTimeout(settle);
  await s.click('Passport International');

  // The "Scan Passport" instruction screen shows an illustration + an intro
  // animation while the scanner loads. Don't rush past it with a blind timer —
  // actually wait until it has LOADED: the illustration image is decoded AND the
  // one-shot entrance animations have finished playing (the scan-line loops
  // forever, so ignore infinite animations). Only then open the camera.
  await s.waitUntil(
    (h) => /scan (your )?passport|position your document|open camera/i.test(h),
    { label: 'scan-passport-screen', timeoutMs: 15000, failFast: false }
  ).catch(() => {});
  // "Loaded" here means the illustration is decoded (the scan-line is an infinite
  // CSS loop with no "finished" state, so we don't wait on animations).
  const imgLoaded = await s.page.waitForFunction(() => {
    const img = document.querySelector('img[src*="Illustrations" i], img[src*="Passport" i]');
    return !img || (img.complete && img.naturalWidth > 0);
  }, { timeout: 8000 }).then(() => true).catch(() => false);
  s.log(`  scan-passport illustration ${imgLoaded ? 'loaded' : 'not confirmed (proceeding)'}`);
  await s.page.waitForTimeout(500);

  // Document step: inject the passport VIDEO, wait for on-device capture (retaking
  // if it doesn't lock), then advance.
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.click('Open Camera');
  // Give the scanner longer to spin up its models BEFORE we start scanning.
  await s.page.waitForTimeout(settle * 2);
  // Faster playback cycles the clip's steady/aligned frame past the scanner more
  // often, so it locks sooner (or fails fast instead of hanging on a long timeout).
  if ((await s.scanDoc(MEDIA.passportVideo, (h) => /Passport [Cc]aptur/.test(h), { mode: 'contain', rate: 2 })) !== 'OK')
    return { ok: false, where: 'passport', hints: await s.hints(), reqs: s.newReqs };
  s.log('  passport captured');
  await s.page.waitForTimeout(1000); // let the "Document verified" screen settle its Continue button
  await s.click('Continue', { timeout: 15000, optional: true });

  // Face step: capture + liveness (CheckFaceLiveness/VerifyAndSearch). captureFace
  // clicks "Start Face Capture", injects the (frozen) face clip, and retakes.
  await s.captureFace(MEDIA.faceVideo, 'contain');
  if ((await s.waitUntil((h) => /Face [Cc]aptur/.test(h) || s.sawRequest(/VerifyAndSearch/), { label: 'face', timeoutMs: 60000 })) !== 'OK')
    return { ok: false, where: 'face', hints: await s.hints(), reqs: s.newReqs };
  s.log('  face captured');
  await s.page.waitForTimeout(1000); // "Liveness confirmed" screen settle

  // The backend may reject right after liveness (e.g. this identity is already
  // registered) and jump straight to "A journey error occurred". Bail immediately
  // so the runner clicks "Back to Home" now instead of us waiting out the submit.
  if (await s.onErrorScreen()) {
    s.log('  backend rejected after liveness -> error screen');
    return { ok: false, backendError: true, where: 'post-liveness', hints: await s.hints(), reqs: s.newReqs };
  }
  await s.click('Continue', { timeout: 15000, optional: true });
  if (await s.onErrorScreen()) return { ok: false, backendError: true, where: 'post-continue', hints: await s.hints(), reqs: s.newReqs };

  // Review & Submit -> Signup -> the final user-details screen (GetUserDetails).
  // The submit control's label varies by screen, so try the known variants; log
  // the actual buttons if none match instead of hard-crashing the whole journey.
  const submitted = await s.click(/submit verification|^submit$|^confirm$|^complete$|^finish$|^register$/i, { timeout: 15000, optional: true });
  if (!submitted) {
    const btns = await s.page.getByRole('button').allInnerTexts().catch(() => []);
    s.log(`  submit button not found; buttons=${JSON.stringify(btns)}`);
  }
  const reached = await s.waitUntil(
    (h) => /Platform Data|Customer platform record|Biometric Data|Gov Data/i.test(h) || s.sawRequest(/GetUserDetails\//),
    { label: 'user-details', timeoutMs: 30000 }
  );
  await s.page.waitForTimeout(800); // let the record render
  s.log(reached === 'OK' ? '  user details shown' : '  user-details screen not detected');
  const uid = (s.newReqs.find((p) => /GetUserDetails\//.test(p)) || '').split('GetUserDetails/')[1] || null;
  return { ok: s.sawRequest(/Signup/) && s.sawRequest(/GetUserDetails\//), uid, hints: await s.hints(), reqs: s.newReqs };
}

// Run directly
if (isMain(import.meta.url)) {
  const res = await runWithRetry(platformRegistration, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
