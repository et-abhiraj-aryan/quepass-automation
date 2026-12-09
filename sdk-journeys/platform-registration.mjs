// Journey: Platform Registration (happy flow)
//   Register a new user: passport scan -> face capture -> signup.
// Proven working; creates a real registrant on the backend.
//
//   node sdk-journeys/platform-registration.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function platformRegistration(s) {
  // Platform Registration card (first of the two "Start Registration" buttons).
  await s.openFeature('Start Registration');
  await s.click('Start Verification');
  await s.click('Passport International');

  // Document step: inject the passport VIDEO, wait for on-device capture (retaking
  // if it doesn't lock), then advance.
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.click('Open Camera');
  await s.page.waitForTimeout(1000);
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
  await s.click('Continue', { timeout: 15000, optional: true });

  // Review & Submit -> Signup -> the final user-details screen (GetUserDetails).
  await s.click('Submit Verification', { exact: false });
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
