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

  // Front side.
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.click('Open Camera');
  await s.page.waitForTimeout(1200);
  // Front clip is landscape & upright (rot 0) — inject the moving clip and let
  // the scanner lock on a steady, aligned frame.
  await s.injectVideo(MEDIA.idFrontVideo, 'contain', 1, 0);
  if ((await s.waitUntil((h) => /captur/i.test(h), { label: 'id-front', timeoutMs: 70000 })) !== 'OK')
    return { ok: false, where: 'id-front', hints: await s.hints() };
  lap('front captured');
  await s.page.waitForTimeout(2000); // advance to the Back side

  // Back side. The back clip is recorded landscape but upside-down, so rotate 180
  // to present the MRZ upright — inject the moving clip and let the scanner lock.
  await s.injectVideo(MEDIA.idBackVideo, 'contain', 1, 180);
  if ((await s.waitUntil(
    (h) => s.sawRequest(/AnalyzeIDCard|Analyze|VerifyAndSearch/i),
    { label: 'id-back', timeoutMs: 70000 })) !== 'OK')
    return { ok: false, where: 'id-back', hints: await s.hints() };
  lap('back captured (AnalyzeIDCard fired)');
  // After both sides, the SDK processes the document ("Please wait while we
  // process your document...") then advances to the face step. Wait that out.
  await s.waitUntil(
    (h) => /face|liveness|look|center|position|smile|start face/i.test(h) && !/process/i.test(h),
    { label: 'id-doc-processing', timeoutMs: 45000 }
  );
  await s.page.waitForTimeout(1500);

  // Face step (same as passport registration: inject the face clip, start capture).
  await s.click('Continue', { optional: true });
  await s.page.waitForTimeout(1500);
  await s.injectVideo(MEDIA.faceVideo, 'contain');
  await s.click('Start Face Capture', { optional: true });
  if ((await s.waitUntil(
    (h) => /Face [Cc]aptur/.test(h) || s.sawRequest(/VerifyAndSearch|CheckFaceLiveness/),
    { label: 'id-face', timeoutMs: 70000 })) !== 'OK')
    return { ok: false, where: 'id-face', hints: await s.hints() };
  lap('face captured');
  await s.page.waitForTimeout(1200);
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
