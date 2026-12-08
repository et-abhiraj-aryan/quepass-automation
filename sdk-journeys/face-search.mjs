// Journey: Face Search (event, happy flow) — find an event registrant by face.
//   node sdk-journeys/face-search.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function faceSearch(s, env) {
  await s.openCard('Face Search');
  await s.page.waitForTimeout(1000);
  await s.chooseEvent(env.eventName);
  s.log(`  after event: buttons=${JSON.stringify(await s.page.$$eval('button',e=>[...new Set(e.map(x=>(x.textContent||'').trim()).filter(Boolean))]).catch(()=>[]))}`);
  // Use the verify clip in fill mode (no grey frame edges — the capture-quality
  // model rejects them), same as authenticate/transaction/search-customer.
  await s.captureFace(MEDIA.faceVideoVerify, 'fill');
  await s.waitUntil((h) => /Failed|error|found|match|registrant/i.test(h) || s.sawRequest(/Search|VerifyAndSearch|Registrant/), { label: 'face-search', timeoutMs: 60000 });
  const hints = await s.hints();
  const backendError = /Failed|journey error/i.test(hints);
  return { ok: s.sawRequest(/Search|VerifyAndSearch/) && !backendError, backendError, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(faceSearch, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
