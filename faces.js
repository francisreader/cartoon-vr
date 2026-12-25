// Face-aware part: eye enlarging, eyes drawn per style, and the lips/eyes/mouth map.
'use strict';
const PTS = {
  eyes: [ { up:[33,246,161,160,159,158,157,173,133], lo:[155,154,153,145,144,163,7], a:33, b:133, top:159, bot:145, iris:468, rim:[469,471] },
          { up:[263,466,388,387,386,385,384,398,362], lo:[382,381,380,374,373,390,249], a:263, b:362, top:386, bot:374, iris:473, rim:[474,476] } ],
  lips: [61,185,40,39,37,0,267,269,270,409,291,375,321,405,314,17,84,181,91,146],
  mouth: [78,191,80,81,82,13,312,311,310,415,308,324,318,402,317,14,87,178,88,95],
};

class Faces {
  constructor() { this.list = []; this.map = document.createElement('canvas'); this.map.width = this.map.height = 256; this.past = []; this.g = this.map.getContext('2d'); }
  // Results are kept with the time of the picture they came from; at() blends the two around a moment
  reset() { this.list = []; this.past = []; }
  add(time, faces, mirror, aspect) {
    this.aspect = aspect; this.past = (this.past || []).filter(p => p.time < time).slice(-59); // long enough to cover the slower skin and hair result
    const prev = this.past.at(-1);
    this.past.push({ time, list: faces.map(f => {
      const a = new Float32Array(f); if (mirror) for (let i = 0; i < a.length; i += 2) a[i] = 1 - a[i];
      const old = prev && this.match(prev.list, a);
      if (old) { const d = Math.hypot(old[2] - a[2], old[3] - a[3]) / (Math.hypot(a[908] - a[468], a[909] - a[469]) || .2), k = Math.min(1, .45 + d * 12); // calm jitter when still
        for (let i = 0; i < a.length; i++) a[i] = old[i] + (a[i] - old[i]) * k; }
      return a; }) });
  }
  match(list, a) { // same person in another result: the nearest nose tip, never one a face's width or more away
    let best = null, d = Math.max(.12, Math.hypot(a[908] - a[468], a[909] - a[469])); for (const o of list) { const e = Math.hypot(o[2] - a[2], o[3] - a[3]); if (e < d) { d = e; best = o; } } return best; }
  at(time) {
    const p = this.past || []; if (!p.length) return []; let n = p.findIndex(q => q.time >= time);
    if (n === 0) return p[0].list; if (n < 0) { if (p.length < 2) return p[0].list; n = p.length - 1; } // newer than the last result: carry its movement on briefly
    const A = p[n-1], B = p[n], k = Math.min(1.8, (time - A.time) / (B.time - A.time));
    return B.list.map(b => { const a = this.match(A.list, b); return a ? b.map((v, i) => a[i] + (v - a[i]) * k) : b; });
  }
  // Turn, scale and shift that carries the picture now back to where the head was at `then`
  motion(now, then) {
    const a = now[0], b = a && this.match(then, a); if (!b) return null; const A = this.aspect, ids = [10, 152, 234, 454]; let ax = 0, ay = 0, bx = 0, by = 0;
    for (const i of ids) { ax += a[i*2]*A/4; ay += a[i*2+1]/4; bx += b[i*2]*A/4; by += b[i*2+1]/4; } let c = 0, s = 0, n = 0;
    for (const i of ids) { const x = a[i*2]*A-ax, y = a[i*2+1]-ay, u = b[i*2]*A-bx, v = b[i*2+1]-by; c += x*u+y*v; s += x*v-y*u; n += x*x+y*y; } if (!n) return null; c /= n; s /= n;
    return { turn: [c, -s/A, s*A, c], shift: [(bx - c*ax + s*ay)/A, by - s*ax - c*ay] };
  }
  eye(f, e) { // geometry in units of view height
    const A = this.aspect, X = i => f[i*2] * A, Y = i => f[i*2+1], w = Math.hypot(X(e.a) - X(e.b), Y(e.a) - Y(e.b));
    return { x:(X(e.a)+X(e.b))/2, y:(Y(e.a)+Y(e.b))/2, w, open: Math.hypot(X(e.top)-X(e.bot), Y(e.top)-Y(e.bot)) / (w || 1),
      ix:X(e.iris), iy:Y(e.iris), ir:Math.hypot(X(e.rim[0])-X(e.rim[1]), Y(e.rim[0])-Y(e.rim[1]))/2 };
  }
  warp(k) { const out = new Float32Array(24); if (k > 0) this.list.slice(0,3).forEach((f, n) => PTS.eyes.forEach((e, j) => { const q = this.eye(f, e); out.set([q.x/this.aspect, q.y, q.w*1.25, k], (n*2+j)*4); })); return out; }
  // where a point near an enlarged eye ends up
  push(q, k, x, y) { const R = q.w*1.25, dx = x-q.x, dy = y-q.y, r = Math.hypot(dx, dy); if (!k || r >= R) return [x, y];
    let d = r; for (let i = 0; i < 6; i++) { const s = 1 - Math.min(1, d/R)**2; d = r / (1 - k*s*s); } const m = r ? d/r : 1; return [q.x+dx*m, q.y+dy*m]; }
  ring(f, idx, q, k, W, H, g) { g.beginPath(); idx.forEach((i, n) => { let x = f[i*2]*this.aspect, y = f[i*2+1]; if (q) [x, y] = this.push(q, k, x, y); g[n ? 'lineTo' : 'moveTo'](x/this.aspect*W, y*H); }); }
  // red = lips, green = eyes, blue = open mouth
  features(k) { const g = this.g, S = 256; g.globalCompositeOperation = 'source-over'; g.fillStyle = '#000'; g.fillRect(0,0,S,S); g.filter = 'none';
    for (const f of this.list) { this.ring(f, PTS.lips, null, 0, S, S, g); g.fillStyle = '#f00'; g.fill(); this.ring(f, PTS.mouth, null, 0, S, S, g); g.fillStyle = '#00f'; g.fill();
      for (const e of PTS.eyes) { this.ring(f, [...e.up, ...e.lo], this.eye(f, e), k, S, S, g); g.fillStyle = '#0f0'; g.fill(); } }
    return this.map; }

  // drifting pixie dust
  sparkle(g, W, H, t) { const h = (a, b) => { const v = Math.sin(a*127.1+b*311.7)*43758.5453; return v-Math.floor(v); }; g.save(); g.globalCompositeOperation = 'lighter'; g.fillStyle = '#ffeda6';
    for (let n = 0; n < 14; n++) { const y = h(n, 9)-t*(.012+.02*h(n, 5)), x = (h(n, 3)+.03*Math.sin(t*.6+n))*W, Y = (y-Math.floor(y))*H, r = H*.013*(.35+.65*(.5+.5*Math.sin(t*2.3+n*2.1)));
      g.globalAlpha = .85; g.beginPath(); for (let i = 0; i < 8; i++) { const q = i*Math.PI/4, d = i%2 ? r*.16 : r; g.lineTo(x+Math.cos(q)*d, Y+Math.sin(q)*d); } g.fill(); g.globalAlpha = .18; g.beginPath(); g.arc(x, Y, r*.6, 0, 7); g.fill(); } g.restore(); }
  draw(g, look, W, H) {
    const fn = this['draw_' + look]; if (!fn) return;
    for (const f of this.list) { g.save(); g.scale(H, H); g.lineJoin = g.lineCap = 'round'; const es = PTS.eyes.map(e => ({ ...this.eye(f, e), e }));
      es.sort((a, b) => a.w - b.w); // nearer eye last, on top
      const dx = es[1].x - es[0].x, dy = es[1].y - es[0].y; const s = dx < 0 ? -1 : 1;
      fn.call(this, g, f, es, { iod: Math.hypot(dx, dy), tilt: Math.atan2(dy*s, dx*s), size: Math.hypot((f[152*2]-f[20])*this.aspect, f[152*2+1]-f[21]) }); g.restore(); }
  }
  draw_springfield(g, f, es, { iod, tilt }) {
    const R = Math.min(iod*.47, Math.max(es[0].w, es[1].w)*.86), lw = R*.085;
    for (const q of es) { const sq = Math.max(.72, Math.min(1, q.w / (es[1].w || 1)));
      g.save(); g.translate(q.x, q.y); g.rotate(tilt); g.scale(sq, 1); g.beginPath(); g.arc(0, 0, R, 0, 7);
      const shut = q.open < .13; g.fillStyle = shut ? '#ffd921' : '#fff'; g.fill();
      if (!shut) { g.save(); g.clip(); const c = Math.cos(-tilt), s = Math.sin(-tilt), gx = q.ix-q.x, gy = q.iy-q.y;
        const px = Math.max(-.6, Math.min(.6, (gx*c-gy*s)/q.w*2.6))*R, py = Math.max(-.45, Math.min(.45, (gx*s+gy*c)/q.w*2.2))*R;
        g.fillStyle = '#120d10'; g.beginPath(); g.arc(px, py, R*.17, 0, 7); g.fill();
        if (q.open < .24) { g.fillStyle = '#ffd921'; g.fillRect(-R*1.1, -R*1.1, R*2.2, R*.85); g.strokeStyle = '#120d10'; g.lineWidth = lw; g.beginPath(); g.moveTo(-R, -R*.25); g.lineTo(R, -R*.25); g.stroke(); }
        g.restore(); }
      else { g.beginPath(); g.moveTo(-R*.95, R*.1); g.quadraticCurveTo(0, R*.3, R*.95, R*.1); }
      g.strokeStyle = '#120d10'; g.lineWidth = lw; g.stroke(); g.beginPath(); g.arc(0, 0, R, 0, 7); g.stroke(); g.restore(); }
  }
  lids(g, f, q, k) { this.ring(f, [...q.e.up, ...q.e.lo], q, k, this.aspect, 1, g); g.closePath(); }
  upper(g, f, q, k) { this.ring(f, q.e.up, q, k, this.aspect, 1, g); }
  irisEye(g, f, q, k, o) {
    if (q.open > .11) { g.save(); this.lids(g, f, q, k); g.clip(); g.fillStyle = o.white; g.fillRect(q.x-q.w*2, q.y-q.w*2, q.w*4, q.w*4);
      const [ix, iy] = this.push(q, k, q.ix, q.iy), r = Math.max(q.ir, q.w*.2)*o.r, ry = r*o.tall;
      const gr = g.createLinearGradient(0, iy-ry, 0, iy+ry); o.iris.forEach((c, i) => gr.addColorStop(i/(o.iris.length-1), c));
      g.beginPath(); g.ellipse(ix, iy, r, ry, 0, 0, 7); g.fillStyle = gr; g.fill(); g.strokeStyle = o.rim; g.lineWidth = r*.16; g.stroke();
      g.beginPath(); g.ellipse(ix, iy, r*.42, ry*.46, 0, 0, 7); g.fillStyle = o.rim; g.fill();
      g.fillStyle = o.shade; g.beginPath(); this.upper(g, f, q, k); g.lineWidth = r*.7; g.strokeStyle = o.shade; g.stroke();
      g.fillStyle = '#fff'; g.beginPath(); g.ellipse(ix-r*.36, iy-ry*.36, r*.32, ry*.28, -.4, 0, 7); g.fill(); g.beginPath(); g.arc(ix+r*.38, iy+ry*.42, r*.15, 0, 7); g.fill(); g.restore(); }
    // lash line, thick towards the outer corner, with a wing
    const p = q.e.up.map(i => this.push(q, k, f[i*2]*this.aspect, f[i*2+1])), n = p.length; g.fillStyle = o.lash; g.beginPath();
    const T = q.w*o.lashW, out = [p[0][0]+(p[0][0]-p[2][0])*o.wing, p[0][1]+(p[0][1]-p[2][1])*o.wing*.2-T*.7];
    g.moveTo(...out); for (let i = 1; i < n; i++) g.lineTo(p[i][0], p[i][1]-T*(1.15-.9*i/n)); for (let i = n-1; i >= 0; i--) g.lineTo(p[i][0], p[i][1]+T*.12); g.closePath(); g.fill();
  }
  blush(g, f, es, color, r) { for (const i of [50, 280]) { const x = f[i*2]*this.aspect, y = f[i*2+1], R = es[1].w*r, gr = g.createRadialGradient(x, y, 0, x, y, R); gr.addColorStop(0, color); gr.addColorStop(1, 'rgba(255,90,110,0)'); g.fillStyle = gr; g.fillRect(x-R, y-R, R*2, R*2); } }
  draw_anime(g, f, es) { this.blush(g, f, es, 'rgba(255,95,115,.38)', .75);
    for (const q of es) this.irisEye(g, f, q, .34, { white:'#fdfcff', r:1.42, tall:1.28, iris:['#1b2a6b','#3f7fe0','#a6ecff'], rim:'#141433', shade:'rgba(60,50,110,.22)', lash:'#1d1424', lashW:.13, wing:.7 }); }
  draw_fairytale(g, f, es) { this.blush(g, f, es, 'rgba(255,80,90,.34)', .95);
    for (const q of es) this.irisEye(g, f, q, .26, { white:'#fffdf7', r:1.22, tall:1.06, iris:['#3a1c0c','#8a4a1c','#e09a4a'], rim:'#24100a', shade:'rgba(90,50,60,.22)', lash:'#2c1712', lashW:.095, wing:.55 }); }
  draw_steamboat(g, f, es, { iod, tilt, size }) {
    const w = Math.max(es[0].w, es[1].w), rx = Math.min(iod*.36, w*.62), ry = rx*1.55;
    for (const q of es) { g.save(); g.translate(q.x, q.y-ry*.12); g.rotate(tilt); g.lineWidth = rx*.12; g.strokeStyle = '#0c0c0b';
      if (q.open < .13) { g.beginPath(); g.moveTo(-rx, 0); g.quadraticCurveTo(0, ry*.4, rx, 0); g.lineWidth = rx*.2; g.stroke(); g.restore(); continue; }
      g.beginPath(); g.ellipse(0, 0, rx, ry, 0, 0, 7); g.fillStyle = '#f6f4ec'; g.fill(); g.stroke(); g.clip();
      const gx = Math.max(-.4, Math.min(.4, (q.ix-q.x)/q.w*2))*rx, gy = ry*.22 + Math.max(-.3, Math.min(.3, (q.iy-q.y)/q.w*2))*ry;
      g.translate(gx, gy); g.scale(1, 1.4); g.fillStyle = '#0c0c0b'; g.beginPath(); g.moveTo(0, 0); g.arc(0, 0, rx*.56, -.35, -1.15, false); g.closePath(); g.fill(); g.restore(); }
    // button nose
    const nx = f[2]*this.aspect, ny = f[3], r = size*.062; g.save(); g.translate(nx, ny); g.rotate(tilt); g.fillStyle = '#0c0c0b'; g.beginPath(); g.ellipse(0, 0, r*1.3, r, 0, 0, 7); g.fill();
    g.fillStyle = '#f6f4ec'; g.beginPath(); g.ellipse(-r*.4, -r*.38, r*.3, r*.18, -.4, 0, 7); g.fill(); g.restore();
  }
}
