'use strict';
{
const VERSION = '0.4.0'; // raise with every build, and add a line to CHANGELOG.md
const $ = id => document.getElementById(id);
const STYLES = [['springfield','Springfield'],['anime','Anime'],['fairytale','Fairy tale'],['steamboat','Steamboat 1928'],['comic','Comic book'],['pencil','Pencil']];
const view = $('view'), g = view.getContext('2d', { alpha:false }), video = $('video'), glc = document.createElement('canvas');
const store = { get(k, d) { try { return JSON.parse(localStorage['toon.' + k]) ?? d; } catch { return d; } }, set(k, v) { try { localStorage['toon.' + k] = JSON.stringify(v); } catch {} } };
let look = store.get('look', 'springfield'), effects = store.get('effects', true), facing = 'user', engine, stream, source = null, still = false;
if (!STYLES.some(s => s[0] === look)) look = STYLES[0][0];
const faces = new Faces();
let downloads = null, db = null, gen = 0, analysed = false, people = false, lastErrors = [];
let work = store.get('work', 560), ceiling = 800, dirty = true, thumbAt = 0, thumbN = 0, lastVideo = -1, crop = [0,0,1,1];
const note = t => { lastErrors.push(String(t).slice(0, 300)); lastErrors = lastErrors.slice(-12); };
addEventListener('error', e => note(e.message)); addEventListener('unhandledrejection', e => note(e.reason?.message || e.reason));

for (const e of document.querySelectorAll('.version')) e.textContent = 'v' + VERSION;

/* ---------- styles row ---------- */
$('styles').innerHTML = STYLES.map(([id, name]) => `<button role="radio" id="s-${id}" data-id="${id}"><canvas width="112" height="112"></canvas><span>${name}</span><small hidden></small></button>`).join('');
function choose(id, scroll = true) {
  look = id; store.set('look', id); dirty = true;
  for (const b of $('styles').children) { const on = b.dataset.id === id; b.setAttribute('aria-checked', on); b.tabIndex = on ? 0 : -1;
    if (on && scroll) $('styles').scrollTo({ left: b.offsetLeft - ($('styles').clientWidth - b.offsetWidth) / 2, behavior: 'smooth' }); }
}
const shift = d => { const i = STYLES.findIndex(s => s[0] === look); choose(STYLES[(i + d + STYLES.length) % STYLES.length][0]); };
$('styles').onclick = e => { const b = e.target.closest('button'); if (b) choose(b.dataset.id); };
addEventListener('keydown', e => { if ($('stage').hidden || !$('result').hidden) return; if (e.key === 'ArrowRight') shift(1); else if (e.key === 'ArrowLeft') shift(-1); });
let sx = null, sy; view.onpointerdown = e => { sx = e.clientX; sy = e.clientY; };
view.onpointerup = e => { if (sx === null) return; const dx = e.clientX - sx; if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(e.clientY - sy) * 1.5) shift(dx < 0 ? 1 : -1); sx = null; };

/* ---------- speed readout ---------- */
// Pictures drawn per second (the camera gives at most 30), time to find a face, and working size.
// Each style keeps its latest figure under its name so styles can be compared.
let speedOn = store.get('speed', true), drawn = 0, speedAt = 0, speedLook = '', camFrames = 0, camAt = 0; const stats = { fps: 0, camera: 0, byStyle: {} };
function speedState() { $('speed').setAttribute('aria-pressed', speedOn); if (!speedOn) $('speed').textContent = 'FPS'; for (const e of document.querySelectorAll('#styles small')) e.hidden = !speedOn || !e.textContent; }
$('speed').onclick = () => { speedOn = !speedOn; store.set('speed', speedOn); if (speedOn) $('speed').textContent = 'Measuring'; speedState(); };
function speedTick(now) {
  if (speedLook !== look || !speedAt || now - speedAt > 6000) { speedLook = look; speedAt = now; drawn = 0; camAt = camFrames; return; }
  drawn++; const s = (now - speedAt) / 1000; if (s < 1.5) return;
  stats.fps = drawn / s; stats.camera = counting ? (camFrames - camAt) / s : 0; stats.byStyle[look] = Math.round(stats.fps); speedAt = now; drawn = 0; camAt = camFrames; pace();
  if (!speedOn) return; const fps = Math.round(stats.fps);
  $('speed').textContent = `${fps} fps` + (face.ready && faces.list.length ? ` · face ${Math.round(face.ms)} ms` : '') + ` · ${work}p`;
  const e = $('s-' + look).querySelector('small'); e.textContent = `${fps} fps`; e.hidden = false;
}
// Work at a smaller size when the phone cannot keep up with its camera, and creep back up when it can
let good = 0;
function pace() { const cam = Math.min(30, stats.camera || 30), r = stats.fps / cam;
  if (r < .82 && work > 360) { ceiling = Math.max(360, work - 40); work = Math.max(360, work - (r < .5 ? 120 : 80)); good = 0; } else if (r > .94 && work + 40 <= ceiling && ++good >= 3) { work += 40; good = 0; } else return; store.set('work', work); }
// The camera's own rate, where the browser reports it
let counting = false; if (video.requestVideoFrameCallback) { const tick = (_, m) => { counting = true; camFrames = m.presentedFrames; video.requestVideoFrameCallback(tick); }; video.requestVideoFrameCallback(tick); }
speedState();

/* ---------- messages ---------- */
let toastT; const toast = (t, ms = 2600) => { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => $('toast').hidden = true, ms); };

/* ---------- face tracking ---------- */
// Two helpers work in the background. Each gets a small copy of a picture whenever it is free.
const face = { role:'face', size:320, ms:0, lag:0 }, body = { role:'body', size:256, ms:0, lag:0 }, small = {}; let got = 0, mask = null;
function startTracker(h = face) {
  if (h.worker) return; const w = h.worker = new Worker('tracker-worker.js');
  w.onmessage = ({ data: m }) => {
    if (m.type === 'progress') { got += m.value; $('load').hidden = false; $('bar').style.width = Math.min(99, got / 29.7e4) + '%'; }
    else if (m.type === 'ready') { h.ready = true; h.using = m.using; dirty = true; if (h === face) startTracker(body); else $('load').hidden = true; }
    else if (m.type === 'failed') { note(h.role + ': ' + m.message); $('load').hidden = true; h.dead = true; toast('Part of the face tracking could not load. Styles still work.', 4000); if (h === face) startTracker(body); }
    else if (m.type === 'error') { note(h.role + ': ' + m.message); h.busy = false; h.free = performance.now() + 500; }
    else if (m.type === 'bench') { if (m.using) { h.using = m.using; h.ms = 0; store.set('use.' + h.role, m.using); } h.test = m.out; h.busy = false; h.onbench?.(m); }
    else { const now = performance.now(); h.busy = false; h.ms = h.ms ? h.ms * .8 + m.ms * .2 : m.ms; if (h.sentGen !== gen || !engine) return;
      h.lag = h.lag ? h.lag * .8 + (now - m.time) * .2 : now - m.time; if (h.at) h.gap = (h.gap || now - h.at) * .8 + Math.min(500, now - h.at) * .2; h.at = now; h.count = (h.count || 0) + 1;
      // leave the graphics chip some room between runs
      h.free = now + (h === face ? 0 : Math.max(40, h.ms * 1.2));
      if (h === face) { faces.add(m.time, m.faces, mirrored(), view.width / view.height); h.seen = true; }
      else { engine.setMask(m.data, m.w, m.h, m.tone); mask = { time: m.time, list: null }; people = m.people > .01; h.seen = true; }
      analysed = (face.seen || face.dead) && (body.seen || body.dead); dirty = true; if (still) thumbN = thumbAt = 0; }
  };
  w.onerror = e => { note(h.role + ' worker: ' + e.message); $('load').hidden = true; h.dead = true; if (h === face) startTracker(body); };
  w.postMessage({ type:'init', role:h.role, delegate:store.get('use.' + h.role, null) });
}
function snap(h) { // small upright copy of the visible part of the picture
  const [W, H] = dims(source), cw = crop[2]*W, ch = crop[3]*H, k = h.size / Math.max(cw, ch), c = small[h.role] ||= document.createElement('canvas'), w = Math.round(cw*k), hh = Math.round(ch*k);
  if (c.width !== w || c.height !== hh) { c.width = w; c.height = hh; } c.getContext('2d', { alpha:false }).drawImage(source, crop[0]*W, crop[1]*H, cw, ch, 0, 0, w, hh); return c;
}
// Exposure: read a 24 x 24 copy of the view now and then
let lightAt = 0, lightC = null;
function light(now) {
  if (now < lightAt) return; const first = !lightAt; lightAt = now + (still ? 1e9 : 200); lightC ||= Object.assign(document.createElement('canvas'), { width:24, height:24 }).getContext('2d', { willReadFrequently:true });
  const [W, H] = dims(source); lightC.drawImage(source, crop[0]*W, crop[1]*H, crop[2]*W, crop[3]*H, 0, 0, 24, 24); const d = lightC.getImageData(0, 0, 24, 24).data, v = [];
  for (let i = 0; i < d.length; i += 4) v.push(d[i]*.299 + d[i+1]*.587 + d[i+2]*.114); v.sort((p, q) => p - q); engine.setLevels(v[12]/255*.9, v[563]/255*1.02, first);
}
function track(h, time) {
  if (!h.ready || h.busy || benching || !source || (still && h.seen) || performance.now() < (h.free || 0)) return; h.busy = true; h.sentGen = gen;
  // first time on this phone: try the graphics chip and the processor, and remember the faster one
  const tune = !still && !h.tuned && !store.get('use.' + h.role, null) && h.count > 5; if (tune) h.tuned = true;
  createImageBitmap(snap(h)).then(b => h.worker.postMessage({ type: tune ? 'bench' : 'frame', bitmap:b, time }, [b]), e => { note('bitmap: ' + e.message); h.busy = false; });
}

/* ---------- camera and photo ---------- */
const mirrored = () => !still && facing === 'user';
const dims = s => [s.videoWidth || s.naturalWidth || s.width, s.videoHeight || s.naturalHeight || s.height];
function reset() { gen++; faces.reset(); mask = null; engine?.clearMask(); if (engine) engine.frames = []; analysed = face.seen = body.seen = people = false; dirty = true; lastVideo = -1; thumbN = thumbAt = 0; speedAt = 0; lightAt = 0; shown = -1; $('speed').hidden = still; }
function stopCamera() { stream?.getTracks().forEach(t => t.stop()); stream = null; video.srcObject = null; }
function show(name) { $('stage').classList.toggle('still', still); $('start').hidden = name !== 'start'; $('stage').hidden = name !== 'stage'; }
function begin() {
  try { engine ||= new CartoonEngine(glc); } catch (e) { console.error(e); problem('This browser cannot draw the effects', 'Try Chrome, with its latest update installed.'); return false; }
  show('stage'); choose(look); startTracker(); return true;
}
const problem = (h, p) => { show('start'); $('problem').hidden = false; $('ph').textContent = h; $('pp').textContent = p; $('problem').scrollIntoView({ block:'nearest' }); };

async function camera(quiet) {
  if (!navigator.mediaDevices?.getUserMedia) return problem('The camera is not available here', 'Open this page in Chrome to use the live camera. You can still turn a photo into a cartoon here.');
  $('go').disabled = true; stopCamera();
  try { sessionStorage.toonResume = '1'; } catch {}
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio:false, video:{ facingMode:{ ideal:facing }, width:{ ideal:1280 }, height:{ ideal:720 }, frameRate:{ ideal:30 } } });
    const real = stream.getVideoTracks()[0].getSettings().facingMode; if (real) facing = real;
    stream.getVideoTracks()[0].onended = () => { if (stream) { stopCamera(); source = null; problem('The camera stopped', 'Another app may be using it. Tap Start camera to try again.'); } };
    video.srcObject = stream; await video.play(); still = false; source = video; $('problem').hidden = true; reset(); if (!begin()) stopCamera();
    try { delete sessionStorage.toonResume; } catch {}
  } catch (e) {
    source = null; stopCamera(); setTimeout(() => { try { delete sessionStorage.toonResume; } catch {} }, 4000);
    if (quiet) return show('start');
    if (e.name === 'NotAllowedError') problem('The camera is blocked here', 'The Claude app does not pass the camera to pages like this one. Copy the link and open it in Chrome, then allow the camera. You can still use a photo here.');
    else if (e.name === 'NotFoundError') problem('No camera found', 'You can still turn a photo into a cartoon.');
    else problem('The camera did not start', 'Close other apps that use the camera, then try again.');
  } finally { $('go').disabled = false; }
}
async function photo(file) {
  if (!file) return;
  try { const b = await createImageBitmap(file, { imageOrientation:'from-image' }); const k = Math.min(1, 1600 / Math.max(b.width, b.height)), c = document.createElement('canvas');
    c.width = Math.round(b.width*k); c.height = Math.round(b.height*k); c.getContext('2d').drawImage(b, 0, 0, c.width, c.height); b.close(); if (recorder) stopRecording();
    stopCamera(); still = true; source = c; $('problem').hidden = true; reset(); begin(); } catch (e) { console.warn(e); toast('That file is not a picture this browser can open.'); }
}
$('go').onclick = () => camera();
$('flip').onclick = () => { if (recorder) return; if (!still) facing = facing === 'user' ? 'environment' : 'user'; camera(); };
for (const id of ['file', 'file2']) $(id).onchange = e => { photo(e.target.files[0]); e.target.value = ''; };
$('copy').onclick = async () => { try { await navigator.clipboard.writeText($('link').value); $('copy').textContent = 'Copied'; } catch { $('link').focus(); $('link').select(); } };
if (!document.fullscreenEnabled) $('full').hidden = true;
$('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen({ navigationUI:'hide' })).catch(() => { $('full').hidden = true; toast('Full screen is not available here.'); });
document.addEventListener('fullscreenchange', () => { $('full').textContent = document.fullscreenElement ? 'Exit' : 'Full screen'; });
$('fx').onclick = () => { effects = !effects; store.set('effects', effects); fxState(); dirty = true; };
const fxState = () => { $('fx').setAttribute('aria-pressed', effects); $('fx').title = effects ? 'Cartoon eyes are on' : 'Cartoon eyes are off'; };
fxState();
document.addEventListener('visibilitychange', () => { if (!document.hidden && stream) video.play().catch(() => {}); });

/* ---------- drawing ---------- */
function layout() {
  const [sw, sh] = dims(source), box = $('frame'), dpr = Math.min(devicePixelRatio || 1, 1.5); let W, H;
  const bw = box.clientWidth, bh = box.clientHeight; if (!sw || !bw || !bh) return false;
  if (still) { const k = Math.min(1, 1600 / Math.max(sw, sh)); W = sw*k; H = sh*k; crop = [0,0,1,1]; }
  else { const k = Math.min(dpr, 1200 / Math.max(bw, bh)); W = bw*k; H = bh*k; const a = W/H, s = sw/sh; crop = s > a ? [(1-a/s)/2, 0, a/s, 1] : [0, (1-s/a)/2, 1, s/a]; }
  W = Math.round(W/2)*2; H = Math.round(H/2)*2;
  if (recorder) { W = view.width; H = view.height; }
  if (view.width !== W || view.height !== H) { view.width = W; view.height = H; view.classList.toggle('fit', still); gen++; faces.reset(); mask = null; engine.clearMask(); analysed = face.seen = body.seen = false; }
  engine.resize(W, H, still ? 1000 : work); return true;
}
// The picture runs a moment behind the camera, just long enough for the face found in it to be known.
let shown = -1, delay = 0;
function render(now) {
  requestAnimationFrame(render);
  if (!source || !engine || document.hidden || !$('result').hidden || benching) return;
  const animated = look === 'steamboat' || look === 'fairytale' || look === 'pencil';
  if (still) { if (!dirty && !animated && thumbN > STYLES.length) return; if (!layout()) return; if (!engine.frames.length) engine.capture(source, crop, false, 0); track(face, 0); track(body, 0); }
  else { const id = counting ? camFrames : video.currentTime; if (video.readyState < 2 || id === lastVideo || !layout()) return; /* each camera picture once */ lastVideo = id; const t = performance.now();
    engine.capture(video, crop, mirrored(), t); track(face, t); track(body, t);
    const want = face.ready && faces.past.at(-1)?.list.length ? Math.min(240, face.lag + (face.gap || 0) * .8) : 0; delay += (want - delay) * .15; }
  draw(engine.pick(still ? 0 : performance.now() - delay), now); dirty = false; if (!still) speedTick(now);
}
function draw(frame, now, mark = () => {}) {
  light(now);
  const t = now / 1000, warp = effects ? LOOKS[look].eye : 0; faces.list = faces.at(frame.time);
  if (mask && !mask.list) { const l = faces.at(mask.time); if (l.length) mask.list = l; }
  const any = faces.list.length > 0; if (any) engine.setFeatures(faces.features(warp));
  engine.prepare(frame, look, { mirror:mirrored(), eyes: warp && any ? faces.warp(warp) : null, move: any && mask?.list ? faces.motion(faces.list, mask.list) : null, still, mark });
  if (now > thumbAt) { // refresh one little preview at a time
    const id = STYLES[thumbN++ % STYLES.length][0], c = $('s-' + id).firstChild, s = Math.min(view.width, view.height);
    engine.paint(id, t, any); c.getContext('2d').drawImage(glc, (view.width-s)/2, (view.height-s)/3, s, s, 0, 0, c.width, c.height); thumbAt = now + (thumbN <= STYLES.length ? 120 : 2500);
  }
  engine.paint(look, t, any); mark('paint'); g.drawImage(glc, 0, 0); if (look === 'fairytale') faces.sparkle(g, view.width, view.height, t); if (effects) faces.draw(g, look, view.width, view.height); mark('copy');
}
requestAnimationFrame(render);

/* ---------- photo and video capture ---------- */
let recorder = null, chunks, recT, recStart, blob, name, url;
const stamp = () => { const d = new Date(), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`; };
function result(b, ext) { blob = b; name = `cartoon-${look}-${stamp()}.${ext}`; if (url) URL.revokeObjectURL(url); url = URL.createObjectURL(b);
  const v = ext !== 'jpg'; $('rimg').hidden = v; $('rvid').hidden = !v; $(v ? 'rvid' : 'rimg').src = url; if (v) $('rvid').play().catch(() => {}); $('result').hidden = false; $('save').focus(); }
$('shot').onclick = () => { if (recorder) return stopRecording(); view.toBlob(b => b && result(b, 'jpg'), 'image/jpeg', .93); };
function stopRecording() { if (recorder?.state === 'recording') recorder.stop(); }
$('rec').onclick = () => {
  if (recorder) return stopRecording();
  const type = ['video/mp4;codecs=avc1.42E01F','video/mp4','video/webm;codecs=vp9','video/webm'].find(t => window.MediaRecorder?.isTypeSupported(t));
  if (!type || !view.captureStream) return toast('This browser cannot record video.');
  try { recorder = new MediaRecorder(view.captureStream(30), { mimeType:type, videoBitsPerSecond:8e6 }); } catch { recorder = null; return toast('This browser cannot record video.'); }
  chunks = []; recorder.ondataavailable = e => e.data.size && chunks.push(e.data);
  recorder.onstop = () => { recorder.stream.getTracks().forEach(t => t.stop()); recorder = null; clearInterval(recT); $('stage').classList.remove('recording'); $('clock').hidden = true; const b = new Blob(chunks, { type:type.split(';')[0] }); if (b.size) result(b, type.includes('mp4') ? 'mp4' : 'webm'); };
  recorder.start(500); recStart = Date.now(); $('stage').classList.add('recording'); $('clock').hidden = false; $('clock').textContent = '0:00';
  recT = setInterval(() => { const s = (Date.now()-recStart)/1000|0; $('clock').textContent = `${s/60|0}:${String(s%60).padStart(2,'0')}`; if (s >= 60) stopRecording(); }, 250);
};
$('discard').onclick = () => { $('result').hidden = true; $('rvid').pause(); $('rvid').removeAttribute('src'); dirty = true; };
$('save').onclick = async () => {
  if (!downloads) return toast('Saving is not available here. Press and hold the picture, or take a screenshot.', 4500);
  try { await downloads.save({ filename:name, data:blob }); toast('Saved to your phone'); $('discard').click(); }
  catch (e) { toast(e.code === 'declined' ? 'Not saved' : e.code === 'host_unavailable' ? 'This app cannot save files. Open the page in Chrome.' : 'Could not save. Try again.', 4000); }
};
window.claude?.use?.('downloads').then(d => downloads = d).catch(() => {});
window.claude?.use?.('db').then(d => db = d).catch(() => {});

/* ---------- debug report ---------- */
let benching = false, report = null, pics = null;
// 8 x 12 average brightness values: enough to see which part of a picture is empty, too coarse to show what it is of
function grid(src, box) { const c = document.createElement('canvas'); c.width = 8; c.height = 12; const x = c.getContext('2d', { willReadFrequently:true }); x.imageSmoothingQuality = 'high';
  try { x.drawImage(src, ...box, 0, 0, 8, 12); const d = x.getImageData(0, 0, 8, 12).data; return Array.from({ length:12 }, (_, y) => Array.from({ length:8 }, (_, i) => { const p = (y*8+i)*4; return Math.round((d[p]+d[p+1]+d[p+2])/3); }).join(' ')); } catch (e) { return [String(e.message)]; } }
function mini(src, box) { const k = 300 / box[3], c = document.createElement('canvas'); c.width = Math.round(box[2]*k); c.height = 300; c.getContext('2d').drawImage(src, ...box, 0, 0, c.width, 300); return c.toDataURL('image/jpeg', .6); }
const frameOf = () => { const [W, H] = dims(source); return [crop[0]*W, crop[1]*H, crop[2]*W, crop[3]*H]; };
async function measure() {
  const say = t => $('dstate').textContent = t, gl = engine.gl, info = gl.getExtension('WEBGL_debug_renderer_info'), tr = stream?.getVideoTracks()[0]?.getSettings() || {}, r = $('frame').getBoundingClientRect(), all = [0, 0, view.width, view.height];
  report = { version:VERSION, when:new Date().toISOString(), style:look, eyes:effects, photo:still, browser:navigator.userAgent, cores:navigator.hardwareConcurrency, memoryGB:navigator.deviceMemory,
    gpu:info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER), halfFloat:engine.half, glError:gl.getError(), glLost:gl.isContextLost(),
    screen:[innerWidth, innerHeight, devicePixelRatio, screen.width, screen.height], angle:screen.orientation?.angle, camera:{ w:tr.width, h:tr.height, fps:tr.frameRate, facing:tr.facingMode }, video:dims(source), crop:crop.map(v => +v.toFixed(3)),
    view:[view.width, view.height], shown:[Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)], work:[engine.w, engine.h], fps:+stats.fps.toFixed(1), cameraFps:+stats.camera.toFixed(1), byStyle:stats.byStyle,
    delayMs:Math.round(delay), faces:faces.list.length, people, tracker:Object.fromEntries([face, body].map(h => [h.role, { using:h.using, ms:+h.ms.toFixed(1), lag:Math.round(h.lag), runs:h.count || 0, dead:!!h.dead }])), errors:lastErrors };
  report.brightness = { camera:grid(source, frameOf()), result:grid(view, all) }; pics = { camera:mini(source, frameOf()), result:mini(view, all) };
  benching = true; try {
    say('Timing each drawing step'); await new Promise(r => setTimeout(r, 300)); const steps = {}; let runs = 0; const began = performance.now();
    for (let i = 0; i < 10 && performance.now() - began < 4000; i++) { let t = performance.now(); const mark = n => { engine.finish(); const e = performance.now(); if (i) steps[n] = (steps[n] || 0) + e - t; t = performance.now(); };
      engine.finish(); t = performance.now(); if (!still) engine.capture(source, crop, mirrored(), t); mark('capture'); thumbAt = Infinity; draw(engine.frames.at(-1), t, mark); if (i) runs++; await new Promise(r => setTimeout(r, 10)); }
    thumbAt = 0; for (const n in steps) steps[n] = +(steps[n] / Math.max(1, runs)).toFixed(1); report.stepMs = steps;
    let t = performance.now(); for (let i = 0; i < 5; i++) (await createImageBitmap(snap(face))).close(); report.snapMs = +((performance.now() - t) / 5).toFixed(1);
    for (const h of [face, body]) if (h.ready) { say(h === face ? 'Timing face tracking' : 'Timing skin and hair detection'); for (let i = 0; h.busy && i < 40; i++) await new Promise(r => setTimeout(r, 100));
      const b = await createImageBitmap(snap(h)); const m = await new Promise(ok => { const T = setTimeout(() => ok({ out:{ error:'timed out' } }), 40000); h.onbench = m => { clearTimeout(T); ok(m); }; h.worker.postMessage({ type:'bench', bitmap:b }, [b]); });
      report.tracker[h.role].test = m.out; h.onbench = null; }
  } catch (e) { report.failed = String(e.message || e); } finally { benching = false; h0(); }
}
const h0 = () => { face.busy = body.busy = false; speedAt = 0; };
$('bug').onclick = async () => { if (recorder || benching || !source) return; $('debug').hidden = false; $('dwork').hidden = false; $('ddone').hidden = true; $('dpic').checked = false; $('dpics').hidden = true;
  await measure(); $('dtext').textContent = JSON.stringify(report, null, 1); for (const k in pics) $('p-' + k).src = pics[k]; $('dwork').hidden = true; $('ddone').hidden = false; $('dsend').hidden = !db; $('dsend').disabled = false; $('dsend').textContent = 'Send to Claude'; };
$('dpic').onchange = () => $('dpics').hidden = !$('dpic').checked;
const bundle = () => ({ ...report, note:$('dnote').value.trim().slice(0, 1000), ...($('dpic').checked ? { pictures:pics } : {}) });
$('dsend').onclick = async () => { $('dsend').disabled = true; $('dsend').textContent = 'Sending'; try { await db.collection('reports').doc('r' + Date.now()).set(JSON.parse(JSON.stringify(bundle()))); $('dsend').textContent = 'Sent'; toast('Sent. Now tell Claude in the chat.', 5000); } catch (e) { $('dsend').disabled = false; $('dsend').textContent = 'Try again'; toast('Could not send. Use Copy instead.', 4000); } };
$('dcopy').onclick = async () => { const t = JSON.stringify({ ...bundle(), pictures:undefined }); try { await navigator.clipboard.writeText(t); toast('Copied, without pictures. Paste it in the chat.', 4000); } catch { getSelection().selectAllChildren($('dtext')); toast('Press and hold the text to copy it.', 4000); } };
$('dclose').onclick = () => { $('debug').hidden = true; dirty = true; };

/* Allowing the camera reloads the page once: carry on where the tap left off */
let resume; try { resume = sessionStorage.toonResume; delete sessionStorage.toonResume; } catch {}
if (resume) camera(true);
if (/debug/.test(location.hash)) window.toon = { photo, choose, faces, get engine() { return engine; }, face, body, stats, get delay() { return delay; }, get analysed() { return analysed; }, get work() { return work; } };
}
