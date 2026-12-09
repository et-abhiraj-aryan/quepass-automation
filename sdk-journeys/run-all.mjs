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
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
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
// verify/auth/event journeys). Journeys with document-type variants are expanded
// into one test case per flow, so EVERY flow is actually exercised (not just the
// default) — authenticate ×3, express-verification ×3, manual-entry ×2.
export const JOURNEYS = [
  ['platform-registration', platformRegistration],
  ['idcard-registration', idCardRegistration],
  ['authenticate (UID)', (s, e) => authenticate(s, e, 'UID')],
  ['authenticate (Passport)', (s, e) => authenticate(s, e, 'Passport')],
  ['authenticate (ID Card)', (s, e) => authenticate(s, e, 'ID Card')],
  ['transaction', transaction],
  ['search-customer', searchCustomer],
  ['face-capture', faceCapture],
  ['register-for-event', registerForEvent],
  ['face-checkin', faceCheckin],
  ['express-verification (EID)', (s, e) => expressVerification(s, e, 'EID (IDN)')],
  ['express-verification (Passport)', (s, e) => expressVerification(s, e, 'Passport')],
  ['express-verification (UN)', (s, e) => expressVerification(s, e, 'Unified Number (UN)')],
  ['qr-checkin', qrCheckin],
  ['kiosk-face', kioskFace],
  ['secure-kiosk', secureKiosk],
  ['kiosk-face-checkin', kioskFaceCheckin],
  ['kiosk-qr-checkin', kioskQrCheckin],
  ['face-search', faceSearch],
  // Last: enables Gov Verification (Settings → Mode), so these run after the
  // scan/verify journeys that expect it off. Both manual-entry flows stay here.
  ['manual-entry-registration (EID)', (s, e) => manualEntryRegistration(s, e, 'EID (IDN)')],
  ['manual-entry-registration (Passport)', (s, e) => manualEntryRegistration(s, e, 'Passport')],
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
        s.journeyId = null;
        res = await fn(s, env);
        break;
      } catch (e) {
        // Only a model-prep stall rebuilds the session (rare). Everything else
        // stays in the SAME window — the whole suite runs in one browser.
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
    // If the journey dead-ended on the SDK error screen, leave it RIGHT NOW so it
    // doesn't linger — click "Back to Home" if the screen offers it, otherwise go
    // straight back to the grid (client-side, no reload). Either way the next
    // journey continues immediately instead of starting from a stuck error page.
    if (await s.onErrorScreen().catch(() => false)) {
      const clicked = await s.clickBackToHome();
      if (!clicked) await s.home();
      console.log(`  ${name}: error screen -> ${clicked ? 'clicked "Back to Home"' : 'returned home'}`);
    }
    await s.page.waitForTimeout(200).catch(() => {});
    const ms = Date.now() - t0;
    const ok = !!(res && res.ok);
    const reqs = res?.reqs || [];
    const status = ok ? 'PASS' : (res?.backendError ? 'BACKEND-FAIL' : 'FAIL');
    results.push({
      name, ok, status, backendError: res?.backendError || false, uid: res?.uid || null,
      error, where: res?.where || null, hints: res?.hints || '', reqs,
      failingApi: (!ok && reqs.length) ? reqs[reqs.length - 1] : null,
      journeyId: s.journeyId || null, ms,
    });
    console.log(`  [${results.length}/${list.length}] ${name.padEnd(24)} ${status.padEnd(12)} ${(ms / 1000).toFixed(1)}s${error ? '  ERR: ' + error : ''}`);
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

  // Write an HTML report and open it in the default browser.
  try {
    const reportPath = writeReport(results, { configs, totalMs, passed });
    console.log(`  report: ${reportPath}`);
    if (process.env.NO_OPEN !== '1') openInBrowser(reportPath);
  } catch (e) { console.log('  (report generation failed: ' + e.message + ')'); }

  return { passed, total: results.length, configs, totalMs, results };
}

/** Build a self-contained HTML report of the run and return its path. */
export function writeReport(results, { configs, totalMs, passed }) {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const ts = new Date();
  const rows = results.map((r, i) => {
    const color = r.status === 'PASS' ? '#16a34a' : r.status === 'BACKEND-FAIL' ? '#d97706' : '#dc2626';
    const apis = (r.reqs || []).map((p) => {
      const bad = !r.ok && p === r.failingApi;
      return `<code class="api${bad ? ' bad' : ''}">${esc(p)}</code>`;
    }).join(' ') || '<span class="muted">—</span>';
    const detail = r.ok ? '' : esc(r.hints || r.error || '').slice(0, 300);
    return `<tr class="${r.ok ? '' : 'failrow'}">
      <td class="num">${i + 1}</td>
      <td class="jn">${esc(r.name)}</td>
      <td><span class="badge" style="background:${color}">${r.status}</span></td>
      <td class="dur">${(r.ms / 1000).toFixed(1)}s</td>
      <td class="failapi">${r.failingApi ? '<code class="api bad">' + esc(r.failingApi) + '</code>' : '<span class="muted">—</span>'}</td>
      <td class="jid">${r.journeyId ? esc(r.journeyId) : '<span class="muted">n/a</span>'}</td>
      <td class="err">${detail ? esc(detail) : '<span class="muted">—</span>'}</td>
      <td class="apis">${apis}</td>
    </tr>`;
  }).join('\n');

  const failed = results.filter((r) => !r.ok);
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>QuePass SDK Journey Report</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 14px/1.5 -apple-system, Segoe UI, Roboto, sans-serif; margin: 0; background: #0b1020; color: #e5e7eb; }
  .wrap { max-width: 1100px; margin: 0 auto; padding: 28px 20px 60px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .sub { color: #94a3b8; margin: 0 0 20px; font-size: 13px; }
  .cards { display: flex; gap: 12px; flex-wrap: wrap; margin-bottom: 22px; }
  .card { background: #111830; border: 1px solid #1e293b; border-radius: 12px; padding: 14px 18px; min-width: 120px; }
  .card .k { font-size: 12px; color: #94a3b8; }
  .card .v { font-size: 26px; font-weight: 700; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; background: #0e1530; border-radius: 12px; overflow: hidden; }
  th, td { padding: 9px 10px; text-align: left; border-bottom: 1px solid #1e293b; vertical-align: top; }
  th { background: #111a38; color: #cbd5e1; font-size: 12px; text-transform: uppercase; letter-spacing: .04em; }
  td.num, td.dur { color: #94a3b8; white-space: nowrap; }
  td.jn { font-weight: 600; }
  .badge { color: #fff; padding: 2px 9px; border-radius: 999px; font-size: 11px; font-weight: 700; }
  .failrow { background: #1a1020; }
  code.api { display: inline-block; background: #0b2a1a; color: #86efac; border: 1px solid #14532d; border-radius: 6px; padding: 1px 6px; margin: 1px 2px; font-size: 11px; }
  code.api.bad { background: #3b0d12; color: #fca5a5; border-color: #7f1d1d; }
  td.jid { font-family: ui-monospace, monospace; font-size: 11px; color: #a5b4fc; }
  td.err { color: #fca5a5; max-width: 320px; }
  .muted { color: #475569; }
  .apis { max-width: 360px; }
</style></head>
<body><div class="wrap">
  <h1>QuePass SDK Journey Report</h1>
  <p class="sub">${esc(ts.toString())} · single session, ${configs} SDK init${configs === 1 ? '' : 's'} · total ${(totalMs / 1000).toFixed(1)}s</p>
  <div class="cards">
    <div class="card"><div class="k">Passed</div><div class="v" style="color:#4ade80">${passed}/${results.length}</div></div>
    <div class="card"><div class="k">Failed</div><div class="v" style="color:#f87171">${failed.length}</div></div>
    <div class="card"><div class="k">SDK inits</div><div class="v">${configs}</div></div>
    <div class="card"><div class="k">Total time</div><div class="v">${(totalMs / 1000).toFixed(0)}s</div></div>
  </div>
  <table>
    <thead><tr><th>#</th><th>Journey</th><th>Status</th><th>Time</th><th>Failing API</th><th>Journey ID</th><th>Error</th><th>APIs called</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
</div></body></html>`;

  const dir = path.resolve('reports');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = ts.toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(dir, `sdk-report-${stamp}.html`);
  fs.writeFileSync(file, html);
  // Also write/overwrite a stable "latest" copy.
  fs.writeFileSync(path.join(dir, 'latest.html'), html);
  return file;
}

/** Open a file in the OS default browser (best-effort, cross-platform). */
export function openInBrowser(file) {
  const plat = process.platform;
  try {
    if (plat === 'win32') spawn('cmd', ['/c', 'start', '', file], { detached: true, stdio: 'ignore' }).unref();
    else if (plat === 'darwin') spawn('open', [file], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [file], { detached: true, stdio: 'ignore' }).unref();
  } catch { /* non-fatal */ }
}

if (isMain(import.meta.url)) {
  const out = await runAll({ headless: process.env.HEADLESS === '1', only: process.env.ONLY || null });
  console.log('\nRESULT:', JSON.stringify({ passed: out.passed, total: out.total, configs: out.configs, seconds: +(out.totalMs / 1000).toFixed(1) }));
  process.exit(out.passed === out.total ? 0 : 1);
}
