'use strict';
{
const $ = id => document.getElementById(id);
const STYLES = [['springfield','Springfield'],['anime','Anime'],['fairytale','Fairy tale'],['steamboat','Steamboat 1928'],['comic','Comic book'],['pencil','Pencil']];
const view = $('view'), g = view.getContext('2d', { alpha:false }), video = $('video'), glc = document.createElement('canvas');
const store = { get(k, d) { try { return JSON.parse(localStorage['toon.' + k]) ?? d; } catch { return d; } }, set(k, v) { try { localStorage['toon.' + k] = JSON.stringify(v); } catch {} } };
let look = store.get('look', 'springfield'), effects = store.get('effects', true), facing = 'user', engine, stream, source = null, still = false;
if (!STYLES.some(s => s[0] === look)) look = STYLES[0][0];
const faces = new Faces();
let worker, trackerReady = false, busy = false, gen = 0, sentGen = 0, analysed = false, downloads = null;
let painted = 0, shot = null, people = false, sent = -1, work = 800, times = [], dirty = true, thumbAt = 0, thumbN = 0, lastVideo = -1, crop = [0,0,1,1];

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
// Pictures drawn per second (the camera itself gives at most 30), time to find faces, and working size.
// Each style keeps its latest figure under its name so styles can be compared.
let speedOn = store.get('speed', true), drawn = 0, speedAt = 0, speedLook = '', trackMs = 0;
function speedState() { $('speed').setAttribute('aria-pressed', speedOn); if (!speedOn) $('speed').textContent = 'Speed'; for (const e of document.querySelectorAll('#styles small')) e.hidden = !speedOn || !e.textContent; }
$('speed').onclick = () => { speedOn = !speedOn; store.set('speed', speedOn); speedAt = 0; if (speedOn) $('speed').textContent = 'Measuring'; speedState(); };
function speedTick(now) {
  if (still) { $('speed').hidden = true; return; } $('speed').hidden = false;
  if (speedLook !== look || !speedAt || now - speedAt > 6000) { speedLook = look; speedAt = now; drawn = 0; return; }
  drawn++; const s = (now - speedAt) / 1000; if (s < 1.5) return;
  const fps = Math.round(drawn / s), seen = people || faces.list.length; speedAt = now; drawn = 0; if (!speedOn) return;
  $('speed').textContent = `${fps} fps` + (trackerReady && seen ? ` · faces ${Math.round(trackMs)} ms` : '') + ` · ${work}p`;
  const e = $('s-' + look).querySelector('small'); e.textContent = `${fps} fps`; e.hidden = false;
}
speedState();

/* ---------- messages ---------- */
let toastT; const toast = (t, ms = 2600) => { $('toast').textContent = t; $('toast').hidden = false; clearTimeout(toastT); toastT = setTimeout(() => $('toast').hidden = true, ms); };

/* ---------- face tracking ---------- */
function startTracker() {
  if (worker) return; worker = new Worker('tracker-worker.js');
  worker.onmessage = ({ data: m }) => {
    if (m.type === 'progress') { $('load').hidden = false; $('bar').style.width = m.value * 100 + '%'; }
    else if (m.type === 'ready') { trackerReady = true; dirty = true; $('load').hidden = true; }
    else if (m.type === 'failed') { $('load').hidden = true; $('fx').hidden = true; console.warn('tracker', m.message); toast('Face effects could not load. Styles still work.', 4000); }
    else if (m.type === 'result') { busy = false; if (m.ms) trackMs = m.ms; if (sentGen !== gen || !engine) { m.bitmap?.close(); return; } if (m.error) console.warn(m.error);
      faces.update(m.faces, mirrored(), view.width / view.height, still); if (m.mask) { engine.setMask(m.mask.data, m.mask.w, m.mask.h, m.mask.tone); people = m.people > .01; }
      shot?.close(); shot = still || !m.bitmap ? (m.bitmap?.close(), null) : m.bitmap; dirty = true; analysed = true; if (still) thumbN = thumbAt = 0; }
  };
  worker.onerror = e => { $('load').hidden = true; $('fx').hidden = true; console.warn('worker', e.message); };
  worker.postMessage({ type:'init' });
}
async function track() {
  if (!trackerReady || busy || !source || (still && analysed) || (!still && video.currentTime === sent)) return; busy = true; sent = video.currentTime; sentGen = gen;
  const [W, H] = dims(source), w = Math.round(crop[2]*W), h = Math.round(crop[3]*H), k = Math.min(1, (still ? 512 : work) / Math.max(w, h));
  try { const b = await createImageBitmap(source, Math.round(crop[0]*W), Math.round(crop[1]*H), w, h, { resizeWidth: Math.round(w*k), resizeHeight: Math.round(h*k) });
    worker.postMessage({ type:'frame', bitmap:b, still }, [b]); } catch { busy = false; }
}

/* ---------- camera and photo ---------- */
const mirrored = () => !still && facing === 'user';
const dims = s => [s.videoWidth || s.naturalWidth || s.width, s.videoHeight || s.naturalHeight || s.height];
function reset() { gen++; faces.list = []; engine?.clearMask(); analysed = false; dirty = true; lastVideo = sent = -1; people = false; shot?.close(); shot = null; thumbN = thumbAt = 0; }
function stopCamera() { stream?.getTracks().forEach(t => t.stop()); stream = null; video.srcObject = null; }
function show(name) { $('start').hidden = name !== 'start'; $('stage').hidden = name !== 'stage'; }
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
$('fx').onclick = () => { effects = !effects; store.set('effects', effects); fxState(); dirty = true; };
const fxState = () => { $('fx').setAttribute('aria-pressed', effects); $('fx').title = effects ? 'Cartoon eyes are on' : 'Cartoon eyes are off'; };
fxState();
document.addEventListener('visibilitychange', () => { if (!document.hidden && stream) video.play().catch(() => {}); });

/* ---------- drawing ---------- */
function layout() {
  const [sw, sh] = dims(source), box = $('frame'), dpr = Math.min(devicePixelRatio || 1, 2); let W, H;
  const bw = box.clientWidth, bh = box.clientHeight; if (!sw || !bw || !bh) return false;
  if (still) { const k = Math.min(1, 1600 / Math.max(sw, sh)); W = sw*k; H = sh*k; crop = [0,0,1,1]; }
  else { const k = Math.min(dpr, 1440 / Math.max(bw, bh)); W = bw*k; H = bh*k; const a = W/H, s = sw/sh; crop = s > a ? [(1-a/s)/2, 0, a/s, 1] : [0, (1-s/a)/2, 1, s/a]; }
  W = Math.round(W/2)*2; H = Math.round(H/2)*2;
  if (recorder) { W = view.width; H = view.height; }
  if (view.width !== W || view.height !== H) { view.width = W; view.height = H; view.classList.toggle('fit', still); gen++; analysed = false; }
  engine.resize(W, H, still ? 1100 : work); return true;
}
function render(now) {
  requestAnimationFrame(render);
  if (!source || !engine || document.hidden || !$('result').hidden) return;
  if (!still && video.readyState < 2) return;
  // With people in view, paint the analysed frame so eyes and skin sit exactly right; otherwise run at camera speed
  let frame = source, synced = false;
  if (!still) { if (!layout()) return; track();
    if (shot && (people || faces.list.length)) { frame = shot; synced = true; shot = null; }
    else if ((people || faces.list.length) && analysed && now - painted < 3000) return;
    else { if (video.currentTime === lastVideo) return; lastVideo = video.currentTime; } }
  const animated = look === 'steamboat' || look === 'fairytale' || look === 'pencil';
  if (still && !dirty && !animated && thumbN > STYLES.length) return;
  if (still) { if (!layout()) return; track(); }
  const t = now / 1000, warp = effects ? LOOKS[look].eye : 0;
  engine.setFeatures(faces.features(warp));
  engine.prepare(frame, look, { crop: synced ? [0,0,1,1] : crop, mirror:mirrored(), eyes:faces.warp(warp), still });
  if (now > thumbAt) { // refresh one little preview at a time
    const id = STYLES[thumbN++ % STYLES.length][0], c = $('s-' + id).firstChild, s = Math.min(view.width, view.height);
    engine.paint(id, t, true); c.getContext('2d').drawImage(glc, (view.width-s)/2, (view.height-s)/3, s, s, 0, 0, c.width, c.height); thumbAt = now + (thumbN < 7 ? 0 : 450);
  }
  engine.paint(look, t, true); g.drawImage(glc, 0, 0); if (effects) faces.draw(g, look, view.width, view.height);
  painted = now; dirty = false; if (synced) frame.close(); speedTick(now); if (!still) pace(now);
}
// Lower the working size on slower phones, raise it again when there is room
function pace(now) { times.push(now); if (times.length < 45) return; const d = times.map((v, i) => v - times[i-1]).slice(1).sort((a, b) => a - b)[22]; times = [];
  if (d > 48 && work > 480) work -= 80; else if (d < 36 && work < 960 && !pace.settled) work += 80; if (d > 48) pace.settled = true; }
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

/* Allowing the camera reloads the page once: carry on where the tap left off */
let resume; try { resume = sessionStorage.toonResume; delete sessionStorage.toonResume; } catch {}
if (resume) camera(true);
if (/debug/.test(location.hash)) window.toon = { photo, choose, faces, get engine() { return engine; }, get analysed() { return analysed; }, get work() { return work; } };
}
