// Runs off the main thread, as two workers: one finds faces (478 points), the other labels
// skin / hair / clothes. Each runs at its own pace, and the picture never waits for them.
// Nothing leaves the phone; both models are files of this page.
let task, role, files, buffer, using, small;
const base = new URL('vendor/', self.location.href);

async function bytes(name, onBytes) {
  const r = await fetch(new URL(name, base)); if (!r.ok) throw new Error(name + ' ' + r.status);
  const rd = r.body.getReader(), parts = []; let n = 0;
  for (;;) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; onBytes(value.length); }
  const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}

// Some hosts refuse model file types: fall back to a base64 text copy, if one is hosted (see README)
async function model(name, onBytes) {
  try { return await bytes(name, onBytes); } catch {
    const t = await bytes(name + '.b64.txt', n => onBytes(n * .75)), out = new Uint8Array(Math.floor(t.length / 4) * 3), dec = new TextDecoder(); let o = 0;
    for (let i = 0; i < t.length; i += 65536) { const b = atob(dec.decode(t.subarray(i, i + 65536))); for (let j = 0; j < b.length; j++) out[o++] = b.charCodeAt(j); }
    return out.slice(0, o);
  }
}

async function make(d) {
  const { FaceLandmarker, ImageSegmenter } = await import(new URL('vision_bundle.mjs', base).href), baseOptions = { modelAssetBuffer: buffer.slice(), delegate: d };
  return role === 'face' ? FaceLandmarker.createFromOptions(files, { baseOptions, runningMode: 'VIDEO', numFaces: 2 })
    : ImageSegmenter.createFromOptions(files, { baseOptions, runningMode: 'VIDEO', outputCategoryMask: true, outputConfidenceMasks: false });
}
async function init(m) {
  role = m.role; const prog = n => postMessage({ type: 'progress', value: n });
  let wasm; [wasm, buffer] = await Promise.all([bytes('vision_wasm_internal.wasm', role === 'face' ? prog : () => {}), model(role === 'face' ? 'face_landmarker.task' : 'selfie_multiclass_256x256.tflite', prog)]);
  files = { wasmLoaderPath: new URL('vision_wasm_internal.js', base).href, wasmBinaryPath: new URL('vision_wasm_internal.wasm', base).href };
  try { const u = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' })); await (await fetch(u)).body.cancel(); files.wasmBinaryPath = u; } catch {} // where blob: fetches are blocked, use the file itself
  using = m.delegate || 'GPU';
  try { task = await make(using); } catch (e) { using = 'CPU'; task = await make(using); }
  postMessage({ type: 'ready', using });
}

let last = 0;
const stamp = () => last = Math.max(last + 1, Math.round(performance.now()));
function run(t, bitmap) { // one pass, results copied out
  if (role === 'face') return t.detectForVideo(bitmap, stamp()).faceLandmarks.map(l => { const a = new Float32Array(956); l.forEach((p, i) => { a[i*2] = p.x; a[i*2+1] = p.y; }); return a; });
  let out; t.segmentForVideo(bitmap, stamp(), r => { const m = r.categoryMask; out = { w: m.width, h: m.height, c: m.getAsUint8Array().slice() }; r.close?.(); }); return out;
}
function analyse({ bitmap, time }) {
  const t0 = performance.now(), res = run(task, bitmap), ms = performance.now() - t0;
  if (role === 'face') { bitmap.close(); return postMessage({ type: 'faces', faces: res, time, ms }, res.map(f => f.buffer)); }
  const { w, h, c } = res, rgba = new Uint8Array(w * h * 4); let people = 0;
  for (let i = 0, j = 0; i < c.length; i++, j += 4) { const k = c[i]; if (!k) continue; // 1 hair, 2 body skin, 3 face skin, 4 clothes
    rgba[j + (k === 2 || k === 3 ? 0 : k === 1 ? 1 : k === 4 ? 2 : 3)] = 255; rgba[j+3] = 255; if (k < 5) people++; }
  // average colour of each part, so flat fills match the person
  small ||= new OffscreenCanvas(64, 64).getContext('2d', { willReadFrequently: true });
  small.drawImage(bitmap, 0, 0, 64, 64); bitmap.close(); const d = small.getImageData(0, 0, 64, 64).data, sum = [[0,0,0,0],[0,0,0,0],[0,0,0,0]];
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const k = c[((y+.5)*h/64|0)*w + ((x+.5)*w/64|0)], q = k === 3 ? 0 : k === 1 ? 1 : k === 4 ? 2 : -1;
    if (q >= 0) { const i = (y*64+x)*4, s = sum[q]; s[0] += d[i]; s[1] += d[i+1]; s[2] += d[i+2]; s[3]++; } }
  const avg = s => s[3] > 5 ? [s[0]/s[3]/255, s[1]/s[3]/255, s[2]/s[3]/255] : null;
  postMessage({ type: 'mask', data: rgba, w, h, tone: { skin: avg(sum[0]), hair: avg(sum[1]), cloth: avg(sum[2]) }, people: people / c.length, time, ms }, [rgba.buffer]);
}
// Debug report: time this model on the graphics chip and on the processor, and keep the faster one
// (the processor on a near tie, since that leaves the graphics chip free for drawing)
async function bench(bitmap) {
  const out = {}, cv = new OffscreenCanvas(bitmap.width, bitmap.height); cv.getContext('2d').drawImage(bitmap, 0, 0); bitmap.close(); const tasks = { [using]: task };
  for (const d of ['GPU', 'CPU']) try { const t0 = performance.now(), t = tasks[d] ||= await make(d), load = performance.now() - t0, ms = [];
    for (let i = 0; i < 8; i++) { const a = performance.now(); run(t, cv); ms.push(performance.now() - a); if (i > 2 && ms.reduce((x, y) => x + y) > 4000) break; }
    const s = ms.slice(2).sort((x, y) => x - y); out[d] = { load: Math.round(load), first: Math.round(ms[0]), median: +s[s.length >> 1].toFixed(1) }; } catch (e) { out[d] = { error: String(e && e.message || e).slice(0, 200) }; }
  const g = out.GPU.median ?? 1e9, p = out.CPU.median ?? 1e9, best = p < g * 1.15 ? 'CPU' : g < 1e9 ? 'GPU' : 'CPU';
  for (const d in tasks) if (d !== best && tasks[best]) tasks[d].close(); if (tasks[best]) { task = tasks[best]; using = best; }
  postMessage({ type: 'bench', out, using });
}
onmessage = e => {
  const m = e.data, text = err => String(err && err.message || err);
  if (m.type === 'init') init(m).catch(err => postMessage({ type: 'failed', message: text(err) }));
  else if (m.type === 'bench') bench(m.bitmap).catch(err => postMessage({ type: 'bench', out: { error: text(err) }, using }));
  else if (m.type === 'frame') { try { analyse(m); } catch (err) { m.bitmap.close?.(); postMessage({ type: 'error', message: text(err) }); } }
};
