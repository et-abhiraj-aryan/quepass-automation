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

  // Document step: inject the passport VIDEO, wait for on-device capture.
  await s.openCameraWithVideo('Open Camera', MEDIA.passportVideo, 'contain');
  if ((await s.waitUntil((h) => /Passport [Cc]aptur/.test(h), { label: 'passport' })) !== 'OK')
    return { ok: false, where: 'passport', hints: await s.hints() };
  s.log('  passport captured');
  await s.page.waitForTimeout(1200); // let the "Document verified" screen settle its Continue button
  await s.click('Continue', { timeout: 20000 });

  // Face step: inject the face VIDEO, capture + liveness (CheckFaceLiveness/VerifyAndSearch).
  await s.injectVideo(MEDIA.faceVideo, 'contain');
  await s.click('Start Face Capture');
  if ((await s.waitUntil((h) => /Face [Cc]aptur/.test(h) || s.sawRequest(/VerifyAndSearch/), { label: 'face', timeoutMs: 60000 })) !== 'OK')
    return { ok: false, where: 'face', hints: await s.hints() };
  s.log('  face captured');
  await s.page.waitForTimeout(1200); // "Liveness confirmed" screen settle
  await s.click('Continue', { timeout: 20000 });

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
