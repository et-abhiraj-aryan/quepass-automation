// Journey: Kiosk QR Check-in (continuous event check-in, happy flow) — pick an
// event, then the kiosk continuously scans a QR pass and checks the registrant
// in. The QR image is injected into the fake camera; no face involved.
//   node sdk-journeys/kiosk-qr-checkin.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function kioskQrCheckin(s, env) {
  await s.page.evaluate(() => window.__ensureCanvas());
  await s.injectImage(MEDIA.eventQr);
  await s.openCard('Kiosk QR Check-in');
  await s.page.waitForTimeout(1200);
  await s.chooseEvent(env.eventName);
  await s.page.waitForTimeout(800);
  await s.injectImage(MEDIA.eventQr); // re-assert once the scanner view mounts

  await s.waitUntil(
    (h) => /checked[- ]?in|success|complete|welcome|already|Failed|error|not registered|invalid/i.test(h) ||
      s.sawRequest(/CheckInRegistrantByQR|CheckIn|Registrant/i),
    { label: 'kiosk-qr-checkin', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /Failed|journey error|not registered|invalid/i.test(hints);
  return { ok: s.sawRequest(/CheckInRegistrantByQR|CheckIn|Registrant/i) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(kioskQrCheckin, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
