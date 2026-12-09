// Run the journey suite with 2 journeys executing AT THE SAME TIME.
//
// Unlike run-all.mjs (one browser, one SDK init, journeys back-to-back), this
// launches CONCURRENCY independent sessions (each its own browser window + its
// own SDK init) and feeds them journeys from a shared queue, so two journeys run
// in parallel. Wall-clock time drops; the trade-off is CONCURRENCY SDK inits.
//
// Two ordering constraints are preserved with barriers:
//   * platform-registration runs FIRST, alone (seeds the identity).
//   * manual-entry-registration runs LAST, alone (flips Gov Verification mode,
//     a global setting that would corrupt journeys running beside it).
// Everything in between runs CONCURRENCY-wide.
//
//   HEADLESS=1 node sdk-journeys/run-parallel.mjs              # 2-wide (default)
//   HEADLESS=1 CONCURRENCY=3 node sdk-journeys/run-parallel.mjs
//   HEADLESS=1 ONLY="authenticate,transaction" node sdk-journeys/run-parallel.mjs
import { Session, loadEnv, ModelStall, isMain } from './lib/session.mjs';
import { JOURNEYS, writeReport, openInBrowser } from './run-all.mjs';

const FIRST = 'platform-registration';   // barrier: runs solo, before the pool
const LAST = 'manual-entry-registration'; // barrier: runs solo, after the pool

/** Run one journey on a given worker session; never throws — returns a result row. */
async function runOne([name, fn], s, env) {
  const t0 = Date.now();
  let res = null, error = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      if (!(await s.home())) { await s.configure(env); s.configs++; }
      s.newReqs = [];
      s.journeyId = null;
      res = await fn(s, env);
      break;
    } catch (e) {
      if (e instanceof ModelStall && attempt < 2) {
        try { await s.close(); } catch {}
        const fresh = await Session.launch({ headless: s.__headless });
        fresh.__headless = s.__headless; fresh.configs = s.configs;
        await fresh.configure(env); fresh.configs++;
        Object.assign(s, fresh); // keep the same worker slot
        continue;
      }
      error = e.message;
      break;
    }
  }
  await s.page.waitForTimeout(300).catch(() => {});
  const ms = Date.now() - t0;
  const ok = !!(res && res.ok);
  const reqs = res?.reqs || [];
  const status = ok ? 'PASS' : (res?.backendError ? 'BACKEND-FAIL' : 'FAIL');
  return {
    name, ok, status, backendError: res?.backendError || false, uid: res?.uid || null,
    error, where: res?.where || null, hints: res?.hints || '', reqs,
    failingApi: (!ok && reqs.length) ? reqs[reqs.length - 1] : null,
    journeyId: s.journeyId || null, ms,
  };
}

export async function runParallel({ headless = true, concurrency = 2, only = null, envPath = '.env' } = {}) {
  const env = loadEnv(envPath);
  const pick = only ? new Set(only.split(',').map((x) => x.trim())) : null;
  const list = JOURNEYS.filter(([name]) => !pick || pick.has(name));

  const first = list.find(([n]) => n === FIRST);
  const last = list.find(([n]) => n === LAST);
  const middle = list.filter(([n]) => n !== FIRST && n !== LAST);
  concurrency = Math.max(1, Math.min(concurrency, middle.length || 1));

  const suiteStart = Date.now();
  const results = [];
  const done = (r) => {
    results.push(r);
    console.log(`  [${results.length}/${list.length}] ${r.name.padEnd(24)} ${r.status.padEnd(12)} ${(r.ms / 1000).toFixed(1)}s${r.error ? '  ERR: ' + r.error : ''}`);
  };

  // --- spin up the worker pool (each worker = its own browser + SDK init) ---
  console.log(`\n===== launching ${concurrency} sessions (each initializes the SDK once) =====`);
  const workers = [];
  for (let i = 0; i < concurrency; i++) {
    const s = await Session.launch({ headless });
    s.__headless = headless; s.configs = 0;
    await s.configure(env); s.configs++;
    workers.push(s);
  }

  // --- barrier 1: platform-registration solo on worker 0 ---
  if (first) {
    console.log(`\n----- barrier: ${FIRST} (solo, first) -----`);
    done(await runOne(first, workers[0], env));
  }

  // --- parallel phase: middle journeys, CONCURRENCY at a time ---
  console.log(`\n----- parallel phase: ${middle.length} journeys, ${concurrency} at a time -----`);
  let next = 0;
  const pump = async (s) => {
    while (next < middle.length) {
      const job = middle[next++];
      done(await runOne(job, s, env));
    }
  };
  await Promise.all(workers.map((s) => pump(s)));

  // --- barrier 2: manual-entry-registration solo on worker 0 ---
  if (last) {
    console.log(`\n----- barrier: ${LAST} (solo, last) -----`);
    if (!(await workers[0].home())) { await workers[0].configure(env); workers[0].configs++; }
    done(await runOne(last, workers[0], env));
  }

  const configs = workers.reduce((a, s) => a + (s.configs || 0), 0);
  for (const s of workers) { try { await s.close(); } catch {} }

  // --- report (ordered to match the canonical journey order) ---
  const order = new Map(list.map(([n], i) => [n, i]));
  results.sort((a, b) => (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0));

  const totalMs = Date.now() - suiteStart;
  const passed = results.filter((r) => r.ok).length;
  console.log('\n===== summary =====');
  console.log(`  sessions (SDK inits): ${configs}`);
  console.log(`  concurrency: ${concurrency}`);
  console.log(`  passed: ${passed}/${results.length}`);
  const failed = results.filter((r) => !r.ok);
  if (failed.length) console.log(`  not passing: ${failed.map((r) => r.name + (r.backendError ? '(backend)' : '')).join(', ')}`);
  console.log(`  total time: ${(totalMs / 1000).toFixed(1)}s`);

  try {
    const reportPath = writeReport(results, { configs, totalMs, passed });
    console.log(`  report: ${reportPath}`);
    if (process.env.NO_OPEN !== '1') openInBrowser(reportPath);
  } catch (e) { console.log('  (report generation failed: ' + e.message + ')'); }

  return { passed, total: results.length, configs, concurrency, totalMs, results };
}

if (isMain(import.meta.url)) {
  const out = await runParallel({
    headless: process.env.HEADLESS === '1',
    concurrency: process.env.CONCURRENCY ? +process.env.CONCURRENCY : 2,
    only: process.env.ONLY || null,
  });
  console.log('\nRESULT:', JSON.stringify({ passed: out.passed, total: out.total, configs: out.configs, concurrency: out.concurrency, seconds: +(out.totalMs / 1000).toFixed(1) }));
  process.exit(out.passed === out.total ? 0 : 1);
}
