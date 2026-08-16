/**
 * Headless QA sweeps over the running dev server (GAME-SPEC §8 / P6).
 *   node tools/qa_sweep.mjs session [n=50]   — drive N demo spins, assert zero console errors
 *   node tools/qa_sweep.mjs social            — social param ON: scan for $ / restricted words in the DOM
 *   node tools/qa_sweep.mjs fps [width=360]   — measure FPS at the given viewport width
 * Uses the same --remote-debugging-pipe CDP transport as cdp_capture.mjs.
 */
import { spawn } from 'node:child_process';

const MODE = process.argv[2] ?? 'session';
const ARG = process.argv[3];
const BASE = process.env.QA_BASE || 'http://localhost:5173/';
const CAP_W = Number(process.env.CAP_W || (MODE === 'fps' ? ARG || 360 : 720));
const CAP_H = Number(process.env.CAP_H || 1280);

const chrome = spawn('google-chrome', [
  '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-pipe',
  `--window-size=${CAP_W},${CAP_H}`, '--hide-scrollbars', 'about:blank',
], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });

const out = chrome.stdio[3], inp = chrome.stdio[4];
let id = 0; const pending = new Map(); let sessionId = null;
const errors = [];
function send(method, params = {}, useSession = true) {
  return new Promise((resolve, reject) => {
    const i = ++id; pending.set(i, { resolve, reject });
    const msg = { id: i, method, params };
    if (useSession && sessionId) msg.sessionId = sessionId;
    out.write(JSON.stringify(msg) + '\0');
  });
}
let buf = '';
inp.setEncoding('utf8');
inp.on('data', (d) => {
  buf += d; let idx;
  while ((idx = buf.indexOf('\0')) >= 0) {
    const raw = buf.slice(0, idx); buf = buf.slice(idx + 1);
    if (!raw) continue;
    let m; try { m = JSON.parse(raw); } catch { continue; }
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error')
      errors.push('console.error: ' + (m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '));
    else if (m.method === 'Runtime.exceptionThrown')
      errors.push('exception: ' + (m.params?.exceptionDetails?.exception?.description ?? m.params?.exceptionDetails?.text ?? '?'));
    else if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error' && !/favicon/.test(m.params.entry.text || ''))
      errors.push('log: ' + m.params.entry.text);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id); pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message)); else resolve(m.result);
    }
  }
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const evalJS = async (expr, awaitPromise = false) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise }).catch(() => null);
  return r?.result?.value;
};

try {
  // social mode: ARG may carry extra query params (e.g. a replay launch) to scan that surface
  const url = MODE === 'social' ? BASE + '?social=true&currency=XSC' + (ARG ? '&' + ARG : '') : BASE;
  const t = await send('Target.createTarget', { url: 'about:blank' }, false);
  const a = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true }, false);
  sessionId = a.sessionId;
  await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: CAP_W, height: CAP_H, deviceScaleFactor: 1, mobile: false }).catch(() => {});
  await send('Page.navigate', { url });
  // wait for boot
  for (let i = 0; i < 40; i++) {
    await sleep(500);
    if (await evalJS("(document.getElementById('loader')||{}).style?.display==='none' && !!window.__paws")) break;
  }

  if (MODE === 'session') {
    const N = Number(ARG || 50);
    const withFeatures = process.argv[4] === 'feat';
    // sustained-play stability: quick base outcomes by default; `feat` also folds in
    // the long vault/free-spins presentations (slow — several minutes).
    const plan = [];
    const quick = ['dead', 'small', 'nice', 'nearmiss', 'big'];
    for (let i = 0; i < N; i++)
      plan.push(withFeatures && i % 9 === 4 ? 'vault' : withFeatures && i % 9 === 8 ? 'freespins' : quick[i % quick.length]);
    let started = 0;
    for (let i = 0; i < N; i++) {
      // wait until idle (cap ~14s so a stuck present can't hang the sweep)
      for (let g = 0; g < 70; g++) { if (!(await evalJS('window.__paws.stats().busy'))) break; await sleep(200); }
      const before = await evalJS('window.__paws.stats().spins');
      await evalJS(`window.__paws.spin(${JSON.stringify(plan[i])})`);
      await sleep(150);
      const after = await evalJS('window.__paws.stats().spins');
      if (after > before) started++;
      process.stderr.write(`  spin ${i + 1}/${N} (${plan[i]}) started=${started} errs=${errors.length}\n`);
    }
    // let the last present settle
    for (let g = 0; g < 70; g++) { if (!(await evalJS('window.__paws.stats().busy'))) break; await sleep(200); }
    const total = await evalJS('window.__paws.stats().spins');
    console.log(`SESSION spins_requested=${N} spins_started=${started} controller_count=${total}`);
    console.log(`CONSOLE_ERRORS=${errors.length}`);
    errors.slice(0, 20).forEach((e) => console.log('  ' + e));
  } else if (MODE === 'social') {
    await sleep(600);
    // populate + sweep every dynamic surface: info/paytable, buy menu, autoplay, menu
    await evalJS('window.__paws && window.__paws.info && window.__paws.info()'); await sleep(400);
    await evalJS("document.querySelector('[data-close-modal]') && document.querySelector('[data-close-modal]').click()"); await sleep(200);
    await evalJS('window.__paws && window.__paws.buyMenu && window.__paws.buyMenu()'); await sleep(400);
    // scan textContent (includes hidden modals) + every text-bearing attribute.
    // SUBSTRING scan, not \\b-bounded — compound words are how leaks survive QA
    // (Stake round 2: "paylines" passed a word-boundary scan, failed review).
    // "Stake Engine" (the brand, mandatory in the verbatim disclaimer) is allowlisted.
    const scan = await evalJS(`(function(){
      const text = document.body.textContent || '';
      const attrs = [];
      document.querySelectorAll('*').forEach(el => {
        for (const a of ['aria-label','title','placeholder','alt','value']) { const v = el.getAttribute && el.getAttribute(a); if (v) attrs.push(v); }
      });
      const hay = (text + ' ' + attrs.join(' ')).toLowerCase().replace(/stake\\s+engine/g, '[brand]');
      const stems = ['bet','buy','pay','cash','money','cost','wager','gamble','stake','credit','fund','deposit','withdraw','currency','purchase','rebet'];
      const hits = [];
      if (hay.includes('$')) hits.push({ w: '$', n: (hay.match(/\\$/g)||[]).length });
      for (const w of stems) {
        let i = -1; const ctx = [];
        while ((i = hay.indexOf(w, i + 1)) >= 0 && ctx.length < 5) ctx.push(hay.slice(Math.max(0, i - 28), i + w.length + 28).replace(/\\s+/g, ' '));
        if (ctx.length) hits.push({ w, n: ctx.length, ctx });
      }
      return JSON.stringify({ hits, socialClass: document.body.classList.contains('social'), textLen: text.length });
    })()`);
    console.log('SOCIAL scan:', scan);
    console.log(`CONSOLE_ERRORS=${errors.length}`);
  } else if (MODE === 'fps') {
    // sample rAF frame times over ~3s while a spin runs
    await evalJS('window.__paws && window.__paws.spin && window.__paws.spin("big")');
    const fps = await evalJS(`new Promise(res=>{let f=0,t0=performance.now();function loop(t){f++;if(t-t0<3000)requestAnimationFrame(loop);else res(Math.round(f/((t-t0)/1000)))}requestAnimationFrame(loop)})`, true);
    console.log(`FPS@${CAP_W}px = ${fps}`);
    console.log(`CONSOLE_ERRORS=${errors.length}`);
  }
} catch (e) {
  console.error('ERR', e.message); process.exitCode = 2;
} finally {
  chrome.kill('SIGKILL');
}
