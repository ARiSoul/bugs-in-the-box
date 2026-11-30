// Injected before any page script: frame gaps, long tasks, and every pipeline / shader module the page makes.
(() => {
  if (window.__pf) return;
  const pf = (window.__pf = { frames: [], long: [], gpu: [], res: [], marks: [], keepFrames: false });
  let last = performance.now();
  const f = () => {
    const now = performance.now();
    const d = now - last;
    if (pf.keepFrames || d > 33) pf.frames.push([+now.toFixed(1), +d.toFixed(1)]);
    last = now;
    requestAnimationFrame(f);
  };
  requestAnimationFrame(f);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) pf.long.push([+e.startTime.toFixed(1), +e.duration.toFixed(1)]); }).observe({ entryTypes: ['longtask'] }); } catch {}
  pf.mark = (name) => pf.marks.push([+performance.now().toFixed(1), name]);
  const P = window.GPUDevice && GPUDevice.prototype;
  if (!P) return;
  const info = (x) => ({ label: x.label, samples: x.multisample?.count, targets: (x.fragment?.targets || []).map((t) => t && t.format).join(','), depth: x.depthStencil?.format, v: x.vertex?.module?.__len, f: x.fragment?.module?.__len });
  const sm = P.createShaderModule;
  P.createShaderModule = function (x) { const t = performance.now(); const m = sm.call(this, x); m.__len = x.code.length; pf.gpu.push({ k: 'module', t: +t.toFixed(1), len: x.code.length, label: x.label }); return m; };
  for (const name of ['createRenderPipeline', 'createComputePipeline']) {
    const s = P[name];
    P[name] = function (x) { const t = performance.now(); const r = s.call(this, x); pf.gpu.push({ k: name === 'createRenderPipeline' ? 'sync' : 'syncCompute', t: +t.toFixed(1), ms: +(performance.now() - t).toFixed(2), ...info(x) }); return r; };
    const a = P[name + 'Async'];
    P[name + 'Async'] = function (x) { const t = performance.now(); const e = { k: name === 'createRenderPipeline' ? 'async' : 'asyncCompute', t: +t.toFixed(1), done: -1, ...info(x) }; pf.gpu.push(e); const r = a.call(this, x); r.then(() => (e.done = +(performance.now() - t).toFixed(1)), () => (e.done = -2)); return r; };
  }
  // other things made or sent that can stall a frame: textures, large buffers, texture uploads
  const ct = P.createTexture;
  P.createTexture = function (x) { pf.res.push([+performance.now().toFixed(1), 'texture', x.format, JSON.stringify(x.size), x.sampleCount || 1, x.label || '']); return ct.call(this, x); };
  const cb = P.createBuffer;
  P.createBuffer = function (x) { if (x.size >= 65536) pf.res.push([+performance.now().toFixed(1), 'buffer', x.size, x.label || '']); return cb.call(this, x); };
  const Q = window.GPUQueue && GPUQueue.prototype;
  if (Q) {
    const wt = Q.writeTexture;
    Q.writeTexture = function (d, data, l, size) { pf.res.push([+performance.now().toFixed(1), 'writeTexture', JSON.stringify(size), data.byteLength]); return wt.apply(this, arguments); };
    const ce = Q.copyExternalImageToTexture;
    Q.copyExternalImageToTexture = function (src, dst, size) { pf.res.push([+performance.now().toFixed(1), 'copyExternalImage', JSON.stringify(size)]); return ce.apply(this, arguments); };
  }
})();
