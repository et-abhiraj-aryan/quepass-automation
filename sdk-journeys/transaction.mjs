// Journey: Transaction (happy flow) — verify a customer by Face + UID.
//   node sdk-journeys/transaction.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA, REGISTERED_UID } from './lib/config.mjs';

export async function transaction(s) {
  await s.openCard('Transaction');
  await s.page.waitForTimeout(1200);
  await s.page.getByPlaceholder('000-0000-00000000-0').first().fill(REGISTERED_UID);
  await s.click('Continue to Face Verification');
  await s.page.waitForTimeout(1200);
  await s.captureFace(MEDIA.faceVideoVerify, 'fill');
  await s.waitUntil(
    () => s.sawRequest(/BiometricVerify|VerifyAndSearch|BiometricLogin|GetUserDetails|Transaction/),
    { label: 'transaction', timeoutMs: 60000 }
  );
  return { ok: s.sawRequest(/BiometricVerify|VerifyAndSearch|GetUserDetails/), hints: await s.hints(), reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(transaction, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
