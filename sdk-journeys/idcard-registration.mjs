// Journey: Platform Registration via ID Card (happy flow)
//   Register a new user with an ID card: front scan -> back scan -> face -> signup.
//   node sdk-journeys/idcard-registration.mjs
// Uses the QA ID-card clips (id-front.mp4 / id-back.mp4). Document scans use
// 'contain' (the clips loop until a steady, aligned frame triggers capture).
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function idCardRegistration(s) {
  const t0 = Date.now(); let tp = t0;
  const lap = (name) => { const now = Date.now(); s.log(`  [t+${((now - t0) / 1000).toFixed(1)}s | +${((now - tp) / 1000).toFixed(1)}s] ${name}`); tp = now; };
  await s.openFeature('Start Registration');
  await s.page.waitForTimeout(700);
  await s.click('Start Verification');
  await s.page.waitForTimeout(1000);
  await s.page.getByRole('button', { name: /^ID Card/i }).first().click({ timeout: 6000 });
  await s.page.waitForTimeout(1000);

  // Front side (landscape & upright, rot 0). scanDoc retakes if it doesn't lock.
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.click('Open Camera');
  await s.page.waitForTimeout(1000);
  let r = await s.scanDoc(MEDIA.idFrontVideo, (h) => /captur/i.test(h), { mode: 'contain', rotate: 0 });
  if (r !== 'OK') return { ok: false, where: 'id-front', hints: await s.hints(), reqs: s.newReqs };
  lap('front captured');
  await s.page.waitForTimeout(1500); // advance to the Back side

  // Back side (landscape but upside-down, rot 180). scanDoc retakes on failure.
  r = await s.scanDoc(MEDIA.idBackVideo, () => s.sawRequest(/AnalyzeIDCard|Analyze|VerifyAndSearch/i), { mode: 'contain', rotate: 180 });
  if (r !== 'OK') return { ok: false, where: 'id-back', hints: await s.hints(), reqs: s.newReqs };
  lap('back captured (AnalyzeIDCard fired)');

  // After the back scan the SDK shows a document-review / extracted-data screen
  // with a Continue button — the FACE step only appears once that's clicked. So
  // don't wait for the face prompt first (that deadlocks): actively click
  // Continue/Next/Proceed to walk through the review screen(s) until the face
  // step is reached (a "Start Face Capture" button, or face-prompt text).
  const faceReady = async () => {
    if (await s.page.getByRole('button', { name: /start face capture/i }).count().catch(() => 0)) return true;
    const h = await s.hints().catch(() => '');
    return /start face|face capture|look|center|position|smile/i.test(h) && !/process/i.test(h);
  };
  for (let i = 0; i < 12; i++) {
    if (await faceReady()) break;
    // Click whatever advances the review screen, if present.
    const advanced = await s.click(/^(Continue|Next|Proceed|Confirm)$/i, { optional: true, timeout: 2500 });
    s.log(`  advancing review ${i + 1}: ${advanced ? 'clicked continue' : 'waiting'} | ${(await s.hints().catch(() => '')).slice(0, 80)}`);
    await s.page.waitForTimeout(advanced ? 900 : 1500);
    if (await s.onErrorScreen()) return { ok: false, where: 'id-doc-review', hints: await s.hints(), reqs: s.newReqs };
  }
  lap('advancing to face');
  // captureFace clicks "Start Face Capture", injects the face clip, and retakes.
  await s.captureFace(MEDIA.faceVideo, 'contain');
  if ((await s.waitUntil(
    (h) => /Face [Cc]aptur|verification successful/i.test(h) || s.sawRequest(/VerifyAndSearch|CheckFaceLiveness/),
    { label: 'id-face', timeoutMs: 60000 })) !== 'OK')
    return { ok: false, where: 'id-face', hints: await s.hints(), reqs: s.newReqs };
  lap('face captured');
  await s.page.waitForTimeout(1000);
  await s.click('Continue', { optional: true });

  // Terminal state. Two valid outcomes:
  //   - NEW identity:      Review & Submit -> Signup -> user-details (GetUserDetails)
  //   - EXISTING identity: VerifyAndSearch matches the registered person and the
  //                        SDK shows "Verification Successful" (dedup, no new Signup)
  await s.click('Submit Verification', { exact: false, optional: true });
  const reached = await s.waitUntil(
    (h) => /Verification Successful|Platform Data|Customer platform record|Biometric Data|Gov Data/i.test(h)
      || s.sawRequest(/GetUserDetails\//),
    { label: 'id-done', timeoutMs: 30000 }
  );
  await s.page.waitForTimeout(800);
  const uid = (s.newReqs.find((p) => /GetUserDetails\//.test(p)) || '').split('GetUserDetails/')[1] || null;
  const signedUp = s.sawRequest(/Signup/) && s.sawRequest(/GetUserDetails\//);
  const hints = await s.hints();
  const existing = /Verification Successful/i.test(hints) && s.sawRequest(/VerifyAndSearch/);
  lap(signedUp ? `signed up (${uid})` : existing ? 'verified (already registered)' : 'no terminal state');
  return { ok: signedUp || existing, outcome: signedUp ? 'registered' : existing ? 'already-registered' : 'unknown', uid, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(idCardRegistration, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
