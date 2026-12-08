// Journey: Face Capture (happy flow) — one-time face capture + search customer.
//   node sdk-journeys/face-capture.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function faceCapture(s) {
  await s.openCard('Face Capture'); // first "Face Capture" card = Standard Features one
  await s.page.waitForTimeout(1200);
  await s.captureFace(MEDIA.faceVideo);
  await s.waitUntil(() => s.sawRequest(/Search|VerifyAndSearch|GetUserDetails/), { label: 'face-capture', timeoutMs: 60000 });
  const uid = (s.newReqs.find((p) => /GetUserDetails\//.test(p)) || '').split('GetUserDetails/')[1] || null;
  return { ok: s.sawRequest(/Search|VerifyAndSearch/), uid, hints: await s.hints(), reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(faceCapture, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
