// Journey: QR Check-in (event, happy flow) — check a registrant into an event by
// scanning their venue QR pass. The QR image is injected into the fake camera;
// there is NO face capture in this journey.
//   node sdk-journeys/qr-checkin.mjs
// The QR fixture (fixtures/media/event-qr.png) is produced once from the
// Register-for-Event "Download Pass" button (see tests/_capture-qr.mjs).
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function qrCheckin(s, env) {
  // Make the fake camera show the QR before anything requests getUserMedia.
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.injectImage(MEDIA.eventQr);

  await s.openCard('QR Check-in');
  await s.page.waitForTimeout(1200);
  // Some variants ask for an event first; harmless if absent.
  await s.chooseEvent(env.eventName).catch(() => {});
  await s.page.waitForTimeout(400);

  // "Front Camera" (or similar) starts the scanner; the QR is already on-canvas.
  await s.click(/Front Camera|Open Camera|Start|Scan/, { optional: true });
  await s.page.waitForTimeout(800);
  await s.injectImage(MEDIA.eventQr); // re-assert after the scanner view mounts

  await s.waitUntil(
    (h) => /checked[- ]?in|success|complete|already|Failed|error|not registered|invalid/i.test(h) ||
      s.sawRequest(/CheckIn|Registrant|QR/i),
    { label: 'qr-checkin', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /Failed|journey error|not registered|invalid/i.test(hints);
  return { ok: s.sawRequest(/CheckIn|RegisterEventByQR|Registrant/i) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(qrCheckin, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
