// Runs off the main thread: finds faces (478 points) and labels skin / hair / clothes.
// Nothing leaves the phone; both models are files of this page.
let face, seg, prev = null, small;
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

async function init(force) {
  let got = 0; const TOTAL = 29.7e6, prog = n => { got += n; postMessage({ type: 'progress', value: Math.min(.99, got / TOTAL) }); };
  const [{ FaceLandmarker, ImageSegmenter }, wasm, fm, sm] = await Promise.all([import(new URL('vision_bundle.mjs', base).href),
    bytes('vision_wasm_internal.wasm', prog), model('face_landmarker.task', prog), model('selfie_multiclass_256x256.tflite', prog)]);
  const files = { wasmLoaderPath: new URL('vision_wasm_internal.js', base).href, wasmBinaryPath: new URL('vision_wasm_internal.wasm', base).href };
  try { const u = URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' })); await (await fetch(u)).body.cancel(); files.wasmBinaryPath = u; } catch {} // where blob: fetches are blocked, use the file itself
  const make = async d => {
    face = await FaceLandmarker.createFromOptions(files, { baseOptions: { modelAssetBuffer: fm.slice(), delegate: d }, runningMode: 'VIDEO', numFaces: 3 });
    seg = await ImageSegmenter.createFromOptions(files, { baseOptions: { modelAssetBuffer: sm.slice(), delegate: d }, runningMode: 'VIDEO', outputCategoryMask: true, outputConfidenceMasks: false });
  };
  try { await make(force || 'GPU'); } catch (e) { await make('CPU'); }
  postMessage({ type: 'ready' });
}

let last = 0, view, cost = 0;
// The frame is handed back with its result, so the page paints faces on the very frame they were found in
function analyse({ bitmap, still }) {
  const t0 = performance.now(), k = Math.min(1, 384 / Math.max(bitmap.width, bitmap.height)), vw = Math.round(bitmap.width*k), vh = Math.round(bitmap.height*k);
  if (!view || view.canvas.width !== vw || view.canvas.height !== vh) view = new OffscreenCanvas(vw, vh).getContext('2d', { willReadFrequently: false });
  view.drawImage(bitmap, 0, 0, vw, vh);
  const ts = last = Math.max(last + 1, Math.round(performance.now())), res = face.detectForVideo(view.canvas, ts);
  const faces = res.faceLandmarks.map(l => { const a = new Float32Array(956); l.forEach((p, i) => { a[i*2] = p.x; a[i*2+1] = p.y; }); return a; });
  const out = { type: 'result', faces, still }, move = faces.map(f => f.buffer);
  { // every frame: a mask from an older frame would sit beside a moving face
    seg.segmentForVideo(view.canvas, ts, r => {
      const m = r.categoryMask, w = m.width, h = m.height, c = m.getAsUint8Array(), rgba = new Uint8Array(w * h * 4);
      const keep = prev && !still && prev.length === rgba.length ? .25 : 0; let people = 0;
      for (let i = 0, j = 0; i < c.length; i++, j += 4) { const k = c[i]; // 1 hair, 2 body skin, 3 face skin, 4 clothes
        const s = k === 2 || k === 3 ? 255 : 0, a = k === 1 ? 255 : 0, t = k === 4 ? 255 : 0, p = k > 0 ? 255 : 0; if (k > 0 && k < 5) people++;
        if (keep) { rgba[j] = s + (prev[j]-s)*keep; rgba[j+1] = a + (prev[j+1]-a)*keep; rgba[j+2] = t + (prev[j+2]-t)*keep; rgba[j+3] = p + (prev[j+3]-p)*keep; }
        else { rgba[j] = s; rgba[j+1] = a; rgba[j+2] = t; rgba[j+3] = p; } }
      prev = rgba.slice();
      // average colour of each part, so flat fills match the person
      small ||= new OffscreenCanvas(64, 64).getContext('2d', { willReadFrequently: true });
      small.drawImage(bitmap, 0, 0, 64, 64); const d = small.getImageData(0, 0, 64, 64).data, sum = [[0,0,0,0],[0,0,0,0],[0,0,0,0]];
      for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) { const k = c[((y+.5)*h/64|0)*w + ((x+.5)*w/64|0)], q = k === 3 ? 0 : k === 1 ? 1 : k === 4 ? 2 : -1;
        if (q >= 0) { const i = (y*64+x)*4, s = sum[q]; s[0] += d[i]; s[1] += d[i+1]; s[2] += d[i+2]; s[3]++; } }
      const avg = s => s[3] > 5 ? [s[0]/s[3]/255, s[1]/s[3]/255, s[2]/s[3]/255] : null;
      out.people = people / c.length; out.mask = { data: rgba, w, h, tone: { skin: avg(sum[0]), hair: avg(sum[1]), cloth: avg(sum[2]) } }; move.push(rgba.buffer);
      r.close?.();
    });
  }
  cost = cost * .8 + (performance.now() - t0) * .2; out.ms = cost; out.bitmap = bitmap; move.push(bitmap); postMessage(out, move);
}

onmessage = e => {
  const m = e.data;
  if (m.type === 'init') init(m.delegate).catch(err => postMessage({ type: 'failed', message: String(err && err.message || err) }));
  else if (m.type === 'frame') { try { analyse(m); } catch (err) { m.bitmap.close?.(); postMessage({ type: 'result', faces: [], error: String(err) }); } }
};
