// Run the whole journey suite in ONE configured session.
//
// The SDK is initialized exactly ONCE (handshake/Init/GetConfiguration/…); between
// journeys we return to the card grid via client-side history (Session.home()),
// which does NOT reload the page and so preserves the SDK config. This is far
// faster than launching a browser + re-initializing per journey.
//
//   node sdk-journeys/run-all.mjs            # headed
//   HEADLESS=1 node sdk-journeys/run-all.mjs # CI
//   ONLY="authenticate,transaction" node sdk-journeys/run-all.mjs  # subset
//
// If the on-device scanner models stall mid-suite, the session is rebuilt and
// reconfigured once, and the journey retried.
import { Session, loadEnv, ModelStall, isMain } from './lib/session.mjs';
import { platformRegistration } from './platform-registration.mjs';
import { idCardRegistration } from './idcard-registration.mjs';
import { authenticate } from './authenticate.mjs';
import { transaction } from './transaction.mjs';
import { searchCustomer } from './search-customer.mjs';
import { faceCapture } from './face-capture.mjs';
import { registerForEvent } from './register-for-event.mjs';
import { faceCheckin } from './face-checkin.mjs';
import { expressVerification } from './express-verification.mjs';
import { qrCheckin } from './qr-checkin.mjs';
import { kioskFace } from './kiosk-face.mjs';
import { secureKiosk } from './secure-kiosk.mjs';
import { kioskFaceCheckin } from './kiosk-face-checkin.mjs';
import { kioskQrCheckin } from './kiosk-qr-checkin.mjs';
import { faceSearch } from './face-search.mjs';
import { manualEntryRegistration } from './manual-entry-registration.mjs';

// Order matters: platform-registration first (ensures the UID exists for the
// verify/auth/event journeys).
const JOURNEYS = [
  ['platform-registration', platformRegistration],
  ['idcard-registration', idCardRegistration],
  ['authenticate', authenticate],
  ['transaction', transaction],
  ['search-customer', searchCustomer],
  ['face-capture', faceCapture],
  ['register-for-event', registerForEvent],
  ['face-checkin', faceCheckin],
  ['express-verification', expressVerification],
  ['qr-checkin', qrCheckin],
  ['kiosk-face', kioskFace],
  ['secure-kiosk', secureKiosk],
  ['kiosk-face-checkin', kioskFaceCheckin],
  ['kiosk-qr-checkin', kioskQrCheckin],
  ['face-search', faceSearch],
  // Last: enables Gov Verification (Settings → Mode), so it runs after the
  // scan/verify journeys that expect it off.
  ['manual-entry-registration', manualEntryRegistration],
];

export async function runAll({ headless = false, only = null, envPath = '.env' } = {}) {
  const env = loadEnv(envPath);
  const pick = only ? new Set(only.split(',').map((x) => x.trim())) : null;
  const list = JOURNEYS.filter(([name]) => !pick || pick.has(name));

  const suiteStart = Date.now();
  let s = await Session.launch({ headless });
  let configs = 0;
  const reconfigure = async () => { await s.configure(env); configs++; await s.saveState().catch(() => {}); };

  console.log('\n===== configuring SDK (once) =====');
  await reconfigure();

  const results = [];
  for (const [name, fn] of list) {
    const t0 = Date.now();
    let res = null, error = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        if (!(await s.home())) await reconfigure(); // fall back to a clean grid
        s.newReqs = [];
        res = await fn(s, env);
        break;
      } catch (e) {
        if (e instanceof ModelStall && attempt < 2) {
          console.log(`  ${name}: ${e.message} -> rebuild session`);
          try { await s.close(); } catch {}
          s = await Session.launch({ headless });
          await reconfigure();
          continue;
        }
        error = e.message;
        break;
      }
    }
    // Let the result/user-details screen show briefly, then the next iteration's
    // home() routes back instantly (client-side, no reload).
    await s.page.waitForTimeout(1000).catch(() => {});
    const ms = Date.now() - t0;
    const ok = !!(res && res.ok);
    results.push({ name, ok, backendError: res?.backendError || false, uid: res?.uid, error, ms, reqs: res?.reqs });
    console.log(`  [${results.length}/${list.length}] ${name.padEnd(24)} ${ok ? 'PASS' : (res?.backendError ? 'BACKEND-FAIL' : 'FAIL')}  ${(ms / 1000).toFixed(1)}s${error ? '  ERR: ' + error : ''}`);
  }
  await s.close();

  const totalMs = Date.now() - suiteStart;
  const passed = results.filter((r) => r.ok).length;
  console.log('\n===== summary =====');
  console.log(`  SDK initializations: ${configs}`);
  console.log(`  passed: ${passed}/${results.length}`);
  const failed = results.filter((r) => !r.ok);
  if (failed.length) console.log(`  not passing: ${failed.map((r) => r.name + (r.backendError ? '(backend)' : '')).join(', ')}`);
  console.log(`  total time: ${(totalMs / 1000).toFixed(1)}s`);
  return { passed, total: results.length, configs, totalMs, results };
}

if (isMain(import.meta.url)) {
  const out = await runAll({ headless: process.env.HEADLESS === '1', only: process.env.ONLY || null });
  console.log('\nRESULT:', JSON.stringify({ passed: out.passed, total: out.total, configs: out.configs, seconds: +(out.totalMs / 1000).toFixed(1) }));
  process.exit(out.passed === out.total ? 0 : 1);
}
