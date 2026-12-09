// Journey: Express Verification (happy flow) — verify identity by document number.
// Uses a QA test document (EID by default). For Passport, also selects a country.
//   node sdk-journeys/express-verification.mjs
//   EXPRESS_DOC_TYPE="Passport" EXPRESS_DOC_NUMBER=900000000027 node sdk-journeys/express-verification.mjs

import { runWithRetry, isMain } from './lib/session.mjs';
import { EXPRESS, EXPRESS_DOCS, MEDIA } from './lib/config.mjs';

export async function expressVerification(s, env, docType = EXPRESS.docType) {
  // Pull the verified QA number/country for this doc type (falls back to the
  // env-driven EXPRESS default for standalone runs).
  const doc = EXPRESS_DOCS[docType] || { number: EXPRESS.number, country: EXPRESS.country };
  await s.openCard('Express Verification');
  await s.page.waitForTimeout(1200);

  // Document type (the number field stays disabled until this is chosen). The
  // option label can render with a parenthetical (e.g. "Unified Number (UN)") that
  // an anchored exact match misses, so try exact, then a loosened label (without
  // the "(...)"), then the option role.
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const bare = docType.replace(/\s*\(.*?\)\s*/g, '').trim(); // "Unified Number (UN)" -> "Unified Number"
  const pick = async (val) => {
    for (const loc of [
      s.page.getByText(new RegExp(`^${esc(val)}$`, 'i')).first(),
      s.page.getByText(new RegExp(esc(bare), 'i')).first(),
      s.page.getByRole('option', { name: new RegExp(esc(bare), 'i') }).first(),
    ]) {
      if (await loc.count().catch(() => 0)) { await loc.click({ timeout: 4000 }).catch(() => {}); return true; }
    }
    return false;
  };
  await s.click('Select document type', { optional: true });
  await s.page.waitForTimeout(500);
  await pick(docType);
  await s.page.waitForTimeout(500);

  // Passport needs a country; EID / Unified Number / GCC ID do not.
  if (/passport/i.test(docType)) {
    await s.click('Select country', { optional: true });
    await s.page.waitForTimeout(500);
    await s.page.getByText(new RegExp(`^${esc(doc.country)}$`, 'i')).first().click({ timeout: 5000 }).catch(() => {});
    await s.page.waitForTimeout(500);
  }

  // Number enables Continue. The field only enables once the doc type is set, so
  // wait for an enabled input before filling (otherwise fill times out).
  const field = s.page.locator('input:not([disabled])').first();
  await field.waitFor({ state: 'visible', timeout: 15000 }).catch(() => {});
  if (!(await field.count().catch(() => 0))) {
    const opts = await s.page.getByRole('option').allInnerTexts().catch(() => []);
    s.log(`  express: number field never enabled for "${docType}"; options=${JSON.stringify(opts)}`);
    return { ok: false, where: 'doc-type-select', docType, hints: await s.hints(), reqs: s.newReqs };
  }
  await field.fill(doc.number);
  await s.page.waitForTimeout(400);

  // The face-liveness step auto-starts right after Continue (no camera button).
  // Mirror authentication: reset to the default canvas, open the camera (Continue),
  // THEN inject the SAME clip authentication uses. Injecting before the camera
  // opens makes the liveness fail to lock ("Please ensure face is clear").
  await s.page.evaluate(() => window.__resetCanvas());
  await s.click('Continue');
  await s.page.waitForTimeout(1500);
  await s.injectVideo(MEDIA.faceVideoVerify, 'fill');

  await s.waitUntil(
    (h) => /verified|success|complete|match|found|Failed|error/i.test(h) || s.sawRequest(/ExpressVerification|GetUserDetails/),
    { label: 'express', timeoutMs: 60000 }
  );
  const hints = await s.hints();
  const backendError = /Failed|journey error/i.test(hints);
  return { ok: s.sawRequest(/ExpressVerification/) && !backendError, backendError, docType, hints, reqs: s.newReqs };
}

if (isMain(import.meta.url)) {
  const res = await runWithRetry(expressVerification, { launch: { headless: process.env.HEADLESS === '1' } });
  console.log('\nRESULT:', JSON.stringify(res));
  process.exit(res && res.ok ? 0 : 1);
}
