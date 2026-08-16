// Real-time headless capture via CDP over --remote-debugging-pipe (fd 3/4).
// usage: node cdp_capture.mjs <url> <outPng> <waitMs> [clickX clickY waitAfterClickMs]
// viewport: env CAP_W / CAP_H (default 720x1280). Forces innerWidth/innerHeight via
//           Emulation.setDeviceMetricsOverride so layout() sees the exact size.
//   e.g.  CAP_W=1920 CAP_H=1080 node tools/cdp_capture.mjs http://localhost:5173/ out.png 15000
// Console errors + page exceptions are collected and printed to stderr (QA sweeps),
// and echoed as CONSOLE_ERRORS=<n> so callers can assert a zero-error session.
// NOTE: --virtual-time-budget is broken in this env — never use it (real-time pipe only).
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [, , url, outPng, waitMs = '9000', clickX, clickY, waitAfter = '3000'] = process.argv;
const CAP_W = Number(process.env.CAP_W || 720);
const CAP_H = Number(process.env.CAP_H || 1280);

const chrome = spawn(
  'google-chrome',
  [
    '--headless=new', '--disable-gpu', '--no-sandbox', '--remote-debugging-pipe',
    `--window-size=${CAP_W},${CAP_H}`, '--hide-scrollbars', 'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] },
);

const out = chrome.stdio[3]; // we write CDP here
const inp = chrome.stdio[4]; // we read CDP here

let id = 0;
const pending = new Map();
let sessionId = null;
const consoleErrors = [];

function send(method, params = {}, useSession = true) {
  return new Promise((resolve, reject) => {
    const i = ++id;
    pending.set(i, { resolve, reject });
    const msg = { id: i, method, params };
    if (useSession && sessionId) msg.sessionId = sessionId;
    out.write(JSON.stringify(msg) + '\0');
  });
}

let buf = '';
inp.setEncoding('utf8');
inp.on('data', (d) => {
  buf += d;
  let idx;
  while ((idx = buf.indexOf('\0')) >= 0) {
    const raw = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!raw) continue;
    let m;
    try { m = JSON.parse(raw); } catch { continue; }
    // collect console errors + uncaught exceptions
    if (m.method === 'Runtime.consoleAPICalled' && m.params?.type === 'error') {
      consoleErrors.push('console.error: ' + (m.params.args || []).map((a) => a.value ?? a.description ?? a.type).join(' '));
    } else if (m.method === 'Runtime.exceptionThrown') {
      const ex = m.params?.exceptionDetails;
      const frames = (ex?.stackTrace?.callFrames || [])
        .slice(0, 4)
        .map((f) => `${f.functionName || '<anon>'}@${(f.url || '').split('/').pop()}:${f.lineNumber + 1}`)
        .join(' <- ');
      consoleErrors.push('exception: ' + (ex?.exception?.description ?? ex?.text ?? 'unknown') + (frames ? ' | ' + frames : ''));
    } else if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') {
      consoleErrors.push('log: ' + m.params.entry.text + (m.params.entry.url ? ' <' + m.params.entry.url + '>' : ''));
    } else if (m.method === 'Network.responseReceived' && m.params?.response?.status >= 400) {
      consoleErrors.push('http ' + m.params.response.status + ': ' + m.params.response.url);
    } else if (m.method === 'Network.loadingFailed') {
      consoleErrors.push('net-fail: ' + (m.params?.errorText || '') + ' type=' + (m.params?.type || ''));
    }
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(new Error(m.error.message));
      else resolve(m.result);
    }
  }
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try {
  const t = await send('Target.createTarget', { url: 'about:blank' }, false);
  const a = await send('Target.attachToTarget', { targetId: t.targetId, flatten: true }, false);
  sessionId = a.sessionId;
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable').catch(() => {});
  // Force the exact CSS viewport so window.innerWidth/innerHeight == CAP_W/CAP_H.
  await send('Emulation.setDeviceMetricsOverride', {
    width: CAP_W, height: CAP_H, deviceScaleFactor: 1, mobile: false,
  }).catch(() => {});
  await send('Page.navigate', { url });
  await sleep(Number(waitMs));
  if (clickX != null) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', {
        type, x: Number(clickX), y: Number(clickY), button: 'left', clickCount: 1,
      });
    }
    await sleep(Number(waitAfter));
  }
  const probe = await send('Runtime.evaluate', {
    expression:
      "JSON.stringify({loader:(document.getElementById('loader')||{style:{}}).style.display, canvas:!!document.querySelector('canvas'), iw:window.innerWidth, ih:window.innerHeight})",
    returnByValue: true,
  }).catch(() => null);
  console.error('STATE', probe?.result?.value ?? 'n/a');
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(outPng, Buffer.from(shot.data, 'base64'));
  console.error('WROTE', outPng);
  if (consoleErrors.length) {
    console.error('CONSOLE_ERRORS=' + consoleErrors.length);
    for (const e of consoleErrors) console.error('  ' + e);
  } else {
    console.error('CONSOLE_ERRORS=0');
  }
} catch (e) {
  console.error('ERR', e.message);
  process.exitCode = 2;
} finally {
  chrome.kill('SIGKILL');
}
