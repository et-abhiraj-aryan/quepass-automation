// Journey: Kiosk Face Check-in (continuous event check-in, happy flow) — pick an
// event, then the kiosk continuously detects a face and checks the registrant in.
//   node sdk-journeys/kiosk-face-checkin.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

// Try the same zoomed-out framing kiosk-face uses instead of 'fill'.
const KIOSK_ZOOM = 0.75;
const KIOSK_RATE = 0.5;

export async function kioskFaceCheckin(s, env) {
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.injectVideo(MEDIA.faceVideoVerify, 'contain', KIOSK_ZOOM, 0, KIOSK_RATE);
  await s.openCard('Kiosk Face Check-in');
  await s.page.waitForTimeout(1200);
  await s.chooseEvent(env.eventName);
  await s.page.waitForTimeout(800);
  await s.injectVideo(MEDIA.faceVideoVerify, 'contain', KIOSK_ZOOM, 0, KIOSK_RATE); // re-assert once the scanner view mounts

  await s.waitUntil(
    (h) => /checked[- ]?in|success|complete|welcome|already|Failed|error|not registered|no match/i.test(h) ||
      s.sawRequest(/CheckIn|Registrant/i),
    { label: 'kiosk-face-checkin', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /Failed|journey error|not registered|no match/i.test(hints);
  return { ok: s.sawRequest(/CheckIn|Registrant/i) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(kioskFaceCheckin, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
