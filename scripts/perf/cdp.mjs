// Shared helper: start a headless Chrome (always muted), connect over CDP, inject the instrumentation.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function open(url, { size = '1600,900', instrument = true } = {}) {
  const port = 9500 + Math.floor(Math.random() * 400);
  const chrome = 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe';
  const profile = mkdtempSync(join(tmpdir(), 'perf-'));
  const proc = spawn(chrome, ['--headless=new', '--mute-audio', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--use-angle=d3d11', '--enable-unsafe-webgpu', `--window-size=${size}`, '--hide-scrollbars', '--autoplay-policy=no-user-gesture-required', 'about:blank'], { stdio: 'ignore' });
  let ws;
  for (let i = 0; i < 60 && !ws; i++) {
    await sleep(250);
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      const page = list.find((t) => t.type === 'page');
      if (page) ws = new WebSocket(page.webSocketDebuggerUrl);
    } catch {}
  }
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const waits = new Map();
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Runtime.exceptionThrown') console.log('EXC', JSON.stringify(d.params.exceptionDetails).slice(0, 700));
    if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') console.log('CERR', JSON.stringify(d.params.args).slice(0, 500));
    if (d.id && waits.has(d.id)) { waits.get(d.id)(d); waits.delete(d.id); }
  });
  const send = (method, params = {}) => new Promise((r) => { const n = ++id; waits.set(n, r); ws.send(JSON.stringify({ id: n, method, params })); });
  const run = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result?.exceptionDetails) console.log('ERR', JSON.stringify(r.result.exceptionDetails).slice(0, 600));
    return r.result?.result?.value;
  };
  const [w, h] = size.split(',').map(Number);
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  if (instrument) await send('Page.addScriptToEvaluateOnNewDocument', { source: readFileSync(join(here, 'instrument_page.js'), 'utf8') });
  await send('Page.navigate', { url });
  const key = async (code, { down = true, up = true, hold = 0 } = {}) => {
    const text = code.startsWith('Digit') ? code.slice(5) : code.startsWith('Key') ? code.slice(3).toLowerCase() : undefined;
    if (down) await send('Input.dispatchKeyEvent', { type: 'keyDown', code, key: text ?? code, text, windowsVirtualKeyCode: text ? text.toUpperCase().charCodeAt(0) : 0 });
    if (hold) await sleep(hold);
    if (up) await send('Input.dispatchKeyEvent', { type: 'keyUp', code, key: text ?? code, windowsVirtualKeyCode: text ? text.toUpperCase().charCodeAt(0) : 0 });
  };
  const profStart = async (interval = 200) => { await send('Profiler.enable'); await send('Profiler.setSamplingInterval', { interval }); await send('Profiler.start'); };
  const profStop = async () => (await send('Profiler.stop')).result.profile;
  // (the profile folder holds a shader cache of hundreds of MB: it goes with the browser)
  const close = () => {
    try { ws.close(); } catch {}
    proc.kill();
    // (the scripts end with process.exit: a small detached job removes the folder once the browser has let go of it)
    proc.once('exit', () => { try { rmSync(profile, { recursive: true, force: true }); } catch {} });
    spawn(process.execPath, ['-e', `setTimeout(() => { try { require('fs').rmSync(${JSON.stringify(profile)}, { recursive: true, force: true }); } catch {} }, 4000)`], { detached: true, stdio: 'ignore' }).unref();
  };
  return { send, run, key, profStart, profStop, close };
}
/** Self and inclusive times of a CPU profile, optionally only samples inside [from, to] (ms from profile start). */
export function summarize(prof, { from = 0, to = Infinity, top = 25, topIncl = 45 } = {}) {
  const nodes = new Map(prof.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of prof.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const name = (n) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').slice(-2).join('/').split('?')[0]}:${n.callFrame.lineNumber + 1}`;
  const self = new Map();
  const incl = new Map();
  let t = 0;
  let busy = 0;
  prof.samples.forEach((sid, k) => {
    const dt = (prof.timeDeltas[k] ?? 0) / 1000;
    t += dt;
    if (t < from || t > to) return;
    const n = nodes.get(sid);
    const key = name(n);
    if (!key.startsWith('(idle)')) busy += dt;
    self.set(key, (self.get(key) ?? 0) + dt);
    const seen = new Set();
    let cur = sid;
    while (cur !== undefined) { const kk = name(nodes.get(cur)); if (!seen.has(kk)) { incl.set(kk, (incl.get(kk) ?? 0) + dt); seen.add(kk); } cur = parent.get(cur); }
  });
  const skip = (k) => k.startsWith('(idle)') || k.startsWith('(root)');
  const out = [`busy ${busy.toFixed(0)} ms in window`, '--- self'];
  for (const [k, v] of [...self].filter(([k]) => !skip(k)).sort((a, b) => b[1] - a[1]).slice(0, top)) out.push(`${v.toFixed(1).padStart(8)} ms  ${k}`);
  out.push('--- inclusive');
  for (const [k, v] of [...incl].filter(([k]) => !skip(k)).sort((a, b) => b[1] - a[1]).slice(0, topIncl)) out.push(`${v.toFixed(1).padStart(8)} ms  ${k}`);
  return out.join('\n');
}
