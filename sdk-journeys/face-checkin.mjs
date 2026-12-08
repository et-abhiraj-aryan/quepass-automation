// Journey: Face Check-in (event, happy flow) — check a registrant into an event
// using document type + number + face.
//   node sdk-journeys/face-checkin.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA, EXPRESS } from './lib/config.mjs';

export async function faceCheckin(s, env) {
  await s.openCard('Face Check-in');
  await s.page.waitForTimeout(1200);
  await s.chooseEvent(env.eventName);
  await s.page.waitForTimeout(400);

  // Document type + number (log options on first run).
  await s.click('Choose document type', { optional: true });
  await s.page.waitForTimeout(400);
  const opts = await s.page.$$eval('[role=option],li,button', e => [...new Set(e.map(x=>(x.textContent||'').trim()).filter(t=>t&&t.length<30))]).catch(()=>[]);
  s.log(`  doc-type options: ${JSON.stringify(opts)}`);
  await s.page.getByText(new RegExp(`^${EXPRESS.docType.replace(/[()]/g,'\\$&')}$`, 'i')).first().click({ timeout: 5000 }).catch(() => {});
  await s.page.waitForTimeout(400);
  await s.page.locator('input:not([disabled])').first().fill(EXPRESS.number).catch(() => {});
  await s.page.waitForTimeout(300);
  await s.click('Continue to Face Capture', { optional: true });
  await s.page.waitForTimeout(1000);
  await s.captureFace(MEDIA.faceVideo);

  await s.waitUntil(
    (h) => /checked[- ]?in|success|complete|Failed|error|not registered/i.test(h) || s.sawRequest(/CheckIn|EventBiometric|CheckInRegistrant/i),
    { label: 'face-checkin', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /Failed|journey error|not registered/i.test(hints);
  return { ok: s.sawRequest(/CheckIn|EventBiometric/i) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(faceCheckin, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
