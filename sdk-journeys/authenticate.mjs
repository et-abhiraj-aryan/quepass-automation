// Journey: Authenticate (happy flow) — verify an existing user by document + face.
// Document Type dropdown supports UID / Passport / ID Card. Each number is one
// registered to this face identity — the QA testing documents' numbers (see
// AUTH_DOCS): UID, passport N00000030, ID card 784200345009003.
//   node sdk-journeys/authenticate.mjs                         # UID (default)
//   AUTH_DOC_TYPE=Passport  node sdk-journeys/authenticate.mjs
//   AUTH_DOC_TYPE="ID Card" node sdk-journeys/authenticate.mjs
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA, AUTH_DOCS } from './lib/config.mjs';

export async function authenticate(s, env, docType = process.env.AUTH_DOC_TYPE || 'UID') {
  const doc = AUTH_DOCS[docType] || AUTH_DOCS.UID;
  // All document numbers are the QA credentials from AUTH_DOCS (same QA EID /
  // passport used by Express Verification). No real/PII document numbers here.
  const number = doc.number;
  await s.openCard('Authenticate');
  await s.page.waitForTimeout(1200);

  // Document Type (defaults to UID). Open the dropdown and pick another if needed.
  // Unlike Express, Authenticate's Passport option has NO country selector.
  if (docType !== 'UID') {
    await s.page.getByRole('button', { name: 'UID' }).first().click({ timeout: 5000 }).catch(() => {});
    await s.page.waitForTimeout(500);
    await s.page.getByText(new RegExp(`^${docType}$`, 'i')).first().click({ timeout: 5000 }).catch(() => {});
    await s.page.waitForTimeout(500);
  }

  // Document Number (one field: "Enter the identification number from your document").
  await s.page.locator('input:not([disabled])').first().fill(number);
  await s.click('Continue to Face Verification');
  await s.page.waitForTimeout(1500);
  await s.captureFace(MEDIA.faceVideoVerify, 'fill');

  await s.waitUntil(
    (h) => s.sawRequest(/BiometricLogin|GetUserDetails/) || /no match|not found|Failed|invalid/i.test(h),
    { label: `authenticate:${docType}`, timeoutMs: 60000 }
  );
  const uid = (s.newReqs.find((p) => /GetUserDetails\//.test(p)) || '').split('GetUserDetails/')[1] || null;
  const hints = await s.hints();
  const backendError = /no match|not found|Failed|invalid|journey error/i.test(hints);
  return { ok: s.sawRequest(/BiometricLogin/) && !!uid && !backendError, backendError, uid, docType, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(authenticate, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
