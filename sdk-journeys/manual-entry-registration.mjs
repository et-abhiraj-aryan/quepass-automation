// Journey: Platform Registration via Manual Entry (Gov Verification).
//   Enable Settings → Mode → Gov Verification, then register by TYPING a
//   document number (no scan). The number is validated against gov records
//   (GetGovtInfoManualEntry), then a face capture confirms liveness.
//     node sdk-journeys/manual-entry-registration.mjs                          # EID (IDN)
//     MANUAL_DOC_TYPE=Passport node sdk-journeys/manual-entry-registration.mjs
// Uses the Express QA numbers (EID 784300000000022 / Passport 900000000027).
import { runWithRetry, isMain } from './lib/session.mjs';
import { MEDIA, MANUAL_DOCS } from './lib/config.mjs';

export async function manualEntryRegistration(s, env, docType = process.env.MANUAL_DOC_TYPE || 'EID (IDN)') {
  const doc = MANUAL_DOCS[docType] || MANUAL_DOCS['EID (IDN)'];
  const t0 = Date.now(); const lap = (n) => s.log(`  [t+${((Date.now() - t0) / 1000).toFixed(1)}s] ${n}`);

  // Gov Verification must be ON for the Manual Entry path to appear/work.
  await s.setGovVerification(true);
  lap('gov verification enabled');

  await s.openFeature('Start Registration');
  await s.page.waitForTimeout(600);
  await s.click('Start Verification');
  await s.page.waitForTimeout(1000);

  // Document selection screen: ID Card / Passport / Manual Entry. Pick Manual Entry.
  await s.page.getByRole('button', { name: /Manual Entry/i }).first().click({ timeout: 6000 });
  await s.page.waitForTimeout(1000);

  // Document Details: a <select> (EID (IDN) / Passport / GCC ID) + a number field.
  await s.page.locator('select').first().selectOption({ label: docType });
  await s.page.waitForTimeout(800);

  // Passport adds a "Nationality" field — a second native <select>. Set it
  // directly by label (no need to drive the styled country scroller).
  if (docType === 'Passport' && doc.country) {
    await s.page.locator('select').nth(1).selectOption({ label: doc.country });
    await s.page.waitForTimeout(500);
    lap(`nationality = ${doc.country}`);
  }

  // The number field's `name` empties after type-select; target it by placeholder.
  const field = s.page.getByPlaceholder(/e\.g\./i).first();
  await field.click({ timeout: 5000 });
  await field.fill(doc.number);
  await s.page.waitForTimeout(400);
  lap(`typed ${docType} = ${doc.number}`);
  await s.click('Continue');

  // Gov lookup resolves to EITHER the face step ("Start Face Capture") OR a
  // backend "journey error" (the gov record lookup rejected the number).
  await s.waitUntil(
    (h) => /start face capture|hold still|good light|remove glasses/i.test(h)
      || /journey error|back to home|failed/i.test(h) || s.sawRequest(/CheckFaceLiveness/),
    { label: 'manual-gov-lookup', timeoutMs: 40000 }
  );
  const govHints = await s.hints();
  if (/journey error|back to home|failed/i.test(govHints) && !/face|light|glasses|steady/i.test(govHints)) {
    lap('gov lookup failed (backend)');
    return { ok: false, backendError: true, where: 'gov-lookup', docType, number: doc.number, hints: govHints, reqs: s.newReqs };
  }
  await s.page.waitForTimeout(1200);
  lap('gov info fetched; starting face capture');
  // Use the authenticate/transaction verify clip in 'fill' mode — it avoids the
  // grey frame-edge that intermittently trips the spoof/anti-tamper check here.
  await s.captureFace(MEDIA.faceVideoVerify, 'fill');

  // Terminal success for the gov-verification path: gov lookup + face liveness +
  // document-identifier analysis all pass and the screen shows "Verification
  // successful". There is NO separate Signup/user-details screen here (clicking
  // Continue just returns to the document picker), so capture success HERE.
  const reached = await s.waitUntil(
    (h) => /verification successful|verified/i.test(h) || s.sawRequest(/AnalyzeDocumentIdentifier/),
    { label: 'manual-verify', timeoutMs: 70000 });
  const hints = await s.hints();
  const ok = reached === 'OK' && s.sawRequest(/GetGovtInfoManualEntry/) && s.sawRequest(/AnalyzeDocumentIdentifier/);
  lap(ok ? 'verification successful' : `not verified (${reached})`);
  await s.page.waitForTimeout(800);
  return { ok, outcome: ok ? 'gov-verified' : 'unknown', docType, number: doc.number, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(manualEntryRegistration, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
