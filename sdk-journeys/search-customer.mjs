// Journey: Search Customer (happy flow) — find a customer by face biometric only.
//   node sdk-journeys/search-customer.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA } from './lib/config.mjs';

export async function searchCustomer(s) {
  await s.openCard('Search Customer');
  await s.page.waitForTimeout(1200);
  await s.captureFace(MEDIA.faceVideoVerify, 'fill');
  await s.waitUntil(
    () => s.sawRequest(/Search|VerifyAndSearch|GetUserDetails/),
    { label: 'search', timeoutMs: 60000 }
  );
  const uid = (s.newReqs.find((p) => /GetUserDetails\//.test(p)) || '').split('GetUserDetails/')[1] || null;
  return { ok: s.sawRequest(/Search/) , uid, hints: await s.hints(), reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(searchCustomer, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
