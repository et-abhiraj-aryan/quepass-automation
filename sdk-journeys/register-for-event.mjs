// Journey: Register for Event (happy flow) — register a participant for an event by face.
//   node sdk-journeys/register-for-event.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function registerForEvent(s, env) {
  await s.openCard('Register for Event');
  await s.page.waitForTimeout(1000);
  await s.chooseEvent(env.eventName);
  // Vendor (defaults to "Standard"); select if offered.
  await s.page.getByRole('button', { name: 'Standard' }).first().click({ timeout: 4000 }).catch(() => {});
  await s.page.waitForTimeout(400);
  await s.click('Continue to Face Capture');
  await s.page.waitForTimeout(1000);
  await s.captureFace(MEDIA.faceVideo);
  await s.waitUntil(
    (h) => /registered|success|complete|Failed|error/i.test(h) || s.sawRequest(/RegisterEvent|event\/Register|Registrant|GetUserDetails/),
    { label: 'register-event', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /Failed|journey error/i.test(hints);
  return { ok: s.sawRequest(/Register|Registrant/) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(registerForEvent, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
