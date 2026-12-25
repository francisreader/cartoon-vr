// Cartoon renderer (WebGL2). Every camera frame goes through:
//   capture (crop, mirror) into a short history of frames, so the picture shown can be
//   matched to the moment a face was found in it -> eye enlarge -> temporal denoise -> edge directions
//   -> colour flattening along those directions -> ink lines -> one style shader
'use strict';

const VS = `#version 300 es
in vec2 p; out vec2 uv; uniform float uFlipY;
void main(){ uv=p*.5+.5; gl_Position=vec4(p.x,p.y*uFlipY,0.,1.); }`;

const HEAD = `#version 300 es
precision highp float; precision highp int;
in vec2 uv; out vec4 o; uniform vec2 px;
float lum(vec3 c){ return dot(c,vec3(.299,.587,.114)); }
`;

// Structure tensor -> direction that runs along the nearest edge
const FLOW = `
uniform sampler2D uFlow;
vec2 tangent(vec2 u){
  vec3 g=texture(uFlow,u).xyz; float E=g.x,G=g.y,F=g.z*2.-1.;
  float l=.5*(E+G+sqrt((E-G)*(E-G)+4.*F*F));
  vec2 v=vec2(l-E,-F);
  return dot(v,v)>1e-9?normalize(v):vec2(0.,1.);
}`;

const SHADERS = {
capture: HEAD + `
uniform sampler2D uSrc; uniform vec4 uCrop; uniform float uMirror;
void main(){ vec2 u=uv; if(uMirror>.5) u.x=1.-u.x; o=vec4(texture(uSrc,uCrop.xy+u*uCrop.zw).rgb,1.); }`,
warp: HEAD + `
uniform sampler2D uSrc; uniform float uAspect; uniform vec4 uEye[6];
void main(){
  vec2 u=uv;
  for(int i=0;i<6;i++){ vec4 e=uEye[i]; if(e.w<=0.) continue;
    vec2 d=(u-e.xy)*vec2(uAspect,1.); float r=length(d)/e.z;
    if(r<1.){ float q=1.-r*r; u=e.xy+(u-e.xy)*(1.-e.w*q*q); } }
  o=vec4(texture(uSrc,u).rgb,1.);
}`,
temporal: HEAD + `
uniform sampler2D uCur,uPrev; uniform float uKeep;
void main(){ vec3 c=texture(uCur,uv).rgb,p=texture(uPrev,uv).rgb;
  float d=length(c-p); o=vec4(mix(c,p,uKeep*(1.-smoothstep(.04,.14,d))),1.); }`,
tensor: HEAD + `
uniform sampler2D uImg;
vec3 t(float x,float y){ return texture(uImg,uv+vec2(x,y)*px).rgb; }
void main(){
  vec3 a=t(-1.,-1.),b=t(0.,-1.),c=t(1.,-1.),d=t(-1.,0.),f=t(1.,0.),g=t(-1.,1.),h=t(0.,1.),i=t(1.,1.);
  vec3 u=(c+2.*f+i-a-2.*d-g)/4., v=(g+2.*h+i-a-2.*b-c)/4.;
  o=vec4(dot(u,u)/3.,dot(v,v)/3.,dot(u,v)/3.*.5+.5,1.); }`,
blur: HEAD + `
uniform sampler2D uImg; uniform vec2 uDir; uniform float uSigma;
void main(){ vec4 s=texture(uImg,uv); float w=1.; int n=int(ceil(uSigma*2.));
  for(int i=1;i<=n;i++){ float k=exp(-float(i*i)/(2.*uSigma*uSigma)); vec2 d=uDir*px*float(i);
    s+=k*(texture(uImg,uv+d)+texture(uImg,uv-d)); w+=2.*k; } o=s/w; }`,
bilateral: HEAD + FLOW + `
uniform sampler2D uImg; uniform float uAlong,uSd,uSr;
void main(){ vec2 t=tangent(uv); vec2 d=(uAlong>.5?t:vec2(t.y,-t.x))*px;
  vec3 c=texture(uImg,uv).rgb,s=c; float w=1.; int n=int(ceil(uSd*2.));
  for(int i=1;i<=n;i++) for(int j=-1;j<=1;j+=2){
    vec3 q=texture(uImg,uv+d*float(i*j)).rgb; vec3 e=q-c;
    float k=exp(-float(i*i)/(2.*uSd*uSd)-dot(e,e)/(2.*uSr*uSr)); s+=k*q; w+=k; }
  o=vec4(s/w,1.); }`,
// Two blurs across the edge; their difference is the ink
dog: HEAD + FLOW + `
uniform sampler2D uImg; uniform float uSe;
void main(){ vec2 t=tangent(uv),d=vec2(t.y,-t.x)*px; float L=lum(texture(uImg,uv).rgb);
  float a=L,b=L,wa=1.,wb=1.,sb=uSe*1.6; int n=int(ceil(sb*2.));
  for(int i=1;i<=n;i++){ float x=float(i),ka=exp(-x*x/(2.*uSe*uSe)),kb=exp(-x*x/(2.*sb*sb));
    float l=lum(texture(uImg,uv+d*x).rgb)+lum(texture(uImg,uv-d*x).rgb);
    a+=ka*l; b+=kb*l; wa+=2.*ka; wb+=2.*kb; }
  a/=wa; b/=wb; float ink=max(b-a,0.)/(.22+b);
  o=vec4(clamp(ink*8.,0.,1.),a,b,1.); }`,
// Smear the ink along the edge so broken bits join into strokes
stroke: HEAD + FLOW + `
uniform sampler2D uImg;
void main(){ float s=texture(uImg,uv).r,w=1.;
  for(int j=-1;j<=1;j+=2){ vec2 u=uv,l=tangent(uv)*float(j);
    for(int i=1;i<=5;i++){ vec2 t=tangent(u); if(dot(t,l)<0.) t=-t; u+=t*px; l=t;
      float k=exp(-float(i*i)/16.); s+=k*texture(uImg,u).r; w+=k; } }
  o=vec4(s/w,texture(uImg,uv).gb,1.); }`,
// Turn texture into flat patches: take the calmest of four neighbouring corners (Kuwahara)
patch: HEAD + `
uniform sampler2D uImg;
void main(){ vec3 m[4],q[4]; for(int i=0;i<4;i++){ m[i]=vec3(0.); q[i]=vec3(0.); }
  for(int y=-3;y<=3;y++) for(int x=-3;x<=3;x++){ vec3 c=texture(uImg,uv+vec2(x,y)*px).rgb,d=c*c;
    if(x<=0&&y<=0){ m[0]+=c; q[0]+=d; } if(x>=0&&y<=0){ m[1]+=c; q[1]+=d; }
    if(x<=0&&y>=0){ m[2]+=c; q[2]+=d; } if(x>=0&&y>=0){ m[3]+=c; q[3]+=d; } }
  vec3 s=vec3(0.); float w=0.; for(int i=0;i<4;i++){ vec3 a=m[i]/16.,v=abs(q[i]/16.-a*a); float k=1./(1e-5+pow(dot(v,vec3(1.))*60.,3.)); s+=a*k; w+=k; }
  o=vec4(s/w,1.); }`,
// Bring the half-size patches back to full size, cutting them along the real edges
fit: HEAD + `
uniform sampler2D uImg,uLow; uniform vec2 uStep;
void main(){ vec3 c=texture(uImg,uv).rgb,s=vec3(0.); float w=1e-5;
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){ vec3 q=texture(uLow,uv+vec2(x,y)*uStep).rgb,e=q-c; float k=exp(-dot(e,e)/.012)+1e-4; s+=k*q; w+=k; }
  o=vec4(s/w,1.); }`,
// Snap the coarse person mask to real colour edges
mask: HEAD + `
uniform sampler2D uImg,uMask; uniform float uMirror,uHave; uniform vec4 uTurn; uniform vec2 uMove; // follow the head since the mask was made
void main(){ if(uHave<.5){ o=vec4(0.); return; }
  vec3 c=texture(uImg,uv).rgb; vec4 s=vec4(0.); float w=0.;
  for(int y=-2;y<=2;y++) for(int x=-2;x<=2;x++){ if(((x+y)&1)!=0) continue;
    vec2 u=uv+vec2(x,y)*px*3.; vec3 e=texture(uImg,u).rgb-c; vec2 m=vec2(dot(uTurn.xy,u),dot(uTurn.zw,u))+uMove; if(uMirror>.5) m.x=1.-m.x;
    float k=exp(-dot(e,e)/.012-float(x*x+y*y)/6.); s+=k*texture(uMask,m); w+=k; }
  o=s/w; }`,
};

const STYLE_HEAD = HEAD + `
uniform sampler2D uFlat,uScene,uInk,uSoft,uMask,uFeat; uniform float uTime,uAspect,uMirror,uFace; uniform vec2 uRes;
uniform vec3 uSkin,uHair,uCloth; uniform vec2 uLevels;
vec3 hsv(vec3 c){ vec4 K=vec4(0.,-1./3.,2./3.,-1.); vec4 p=mix(vec4(c.bg,K.wz),vec4(c.gb,K.xy),step(c.b,c.g));
  vec4 q=mix(vec4(p.xyw,c.r),vec4(c.r,p.yzx),step(p.x,c.r)); float d=q.x-min(q.w,q.y);
  return vec3(abs(q.z+(q.w-q.y)/(6.*d+1e-6)),d/(q.x+1e-6),q.x); }
vec3 rgb(vec3 c){ vec3 p=abs(fract(c.xxx+vec3(1.,2./3.,1./3.))*6.-3.); return c.z*mix(vec3(1.),clamp(p-1.,0.,1.),c.y); }
float hash(vec2 p){ vec3 q=fract(vec3(p.xyx)*.1031); q+=dot(q,q.yzx+33.33); return fract((q.x+q.y)*q.z); }
float noise(vec2 p){ vec2 i=floor(p),f=fract(p); f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y); }
// Flat tone steps with a slightly soft rim, so bands do not shimmer
float steps(float x,float n,float sharp){ float q=floor(x*n+.5)/n; return clamp(q+tanh(sharp*(x-q))/(2.*n),0.,1.); }
float ink(vec2 u,float lo,float hi){ return smoothstep(lo,hi,texture(uInk,u).r); }
vec4 maskAt(vec2 u){ return smoothstep(.35,.65,texture(uMask,u)); }
float outline(vec2 u,float w){ vec2 d=px*w; vec4 a=abs(maskAt(u+vec2(d.x,0.))-maskAt(u-vec2(d.x,0.)))+abs(maskAt(u+vec2(0.,d.y))-maskAt(u-vec2(0.,d.y)));
  return smoothstep(.35,.95,max(max(a.x,a.y),max(a.z,a.w))); }
// lips, eyes, open mouth
vec3 feat(vec2 u){ return texture(uFeat,u).rgb*uFace; }
// Stretch dim or hazy views to the full range, so indoor scenes get clear lights and darks
vec3 autoLevel(vec3 c){ return clamp((c-uLevels.x)/(uLevels.y-uLevels.x),0.,1.); }
vec3 sceneAt(vec2 u){ return autoLevel(texture(uScene,u).rgb); }
// Bold outline wherever two flat patches meet; w = pen width in working pixels
float contour(vec2 u,float w,float lo,float hi){ vec2 d=px*w;
  vec3 a=sceneAt(u+vec2(d.x,0.))-sceneAt(u-vec2(d.x,0.)),b=sceneAt(u+vec2(0.,d.y))-sceneAt(u-vec2(0.,d.y));
  return smoothstep(lo,hi,sqrt(dot(a,a)+dot(b,b))); }
// A hand-held pen is never perfectly straight
vec2 wobble(vec2 u,float a){ vec2 p=u*vec2(uAspect,1.)*22.; return u+(vec2(noise(p),noise(p+31.7))-.5)*px*a; }
// Paint box: greys take a colour from four steps dark to light, real colours become pure and flat.
// This is what turns plain walls, floors and furniture into a drawn set.
vec3 paint(vec3 c,vec3 a,vec3 b,vec3 d,vec3 e,float n,float sat,float snap,float lift){
  vec3 h=hsv(c); float L=steps(pow(lum(c),lift),n,9.); 
  vec3 grey=L<.36?mix(a,b,smoothstep(.10,.36,L)):L<.70?mix(b,d,smoothstep(.36,.70,L)):mix(d,e,smoothstep(.70,.95,L));
  float v=steps(pow(h.z,lift),n,9.); h.x=mix(h.x,floor(h.x*12.+.5)/12.,snap); h.y=clamp(max(h.y*sat,.42),0.,.92); h.z=clamp(v*1.02+.08,.14,1.);
  return mix(grey,rgb(h),smoothstep(.16,.34,hsv(c).y)*smoothstep(.04,.14,c.r+c.g+c.b)); }
`;

// One entry per style: smoothing settings for the shared passes, then its look.
const LOOKS = {
springfield: { flat:1, sr:.13, se:1.25, eye:0, code:`
void main(){
  vec3 c=autoLevel(texture(uFlat,uv).rgb); vec4 m=maskAt(uv); vec3 f=feat(uv); vec2 w=wobble(uv,2.5);
  vec3 col=paint(sceneAt(w),vec3(.17,.12,.30),vec3(.42,.33,.62),vec3(.55,.76,.86),vec3(.99,.95,.80),4.,1.6,.45,.75);
  float L=lum(c);
  // people: one flat colour each for skin, hair and clothes, plus one shadow tone
  float sl=L/max(lum(uSkin),.08);
  vec3 skin=mix(vec3(.90,.66,.06),vec3(1.,.85,.13),smoothstep(.60,.68,sl));
  skin=mix(skin,vec3(.78,.46,.16),f.r*.75);
  vec3 mouth=mix(vec3(.45,.07,.08),vec3(1.),smoothstep(.75,.95,sl)); skin=mix(skin,mouth,smoothstep(.4,.6,f.b));
  col=mix(col,skin,m.x);
  vec3 hh=hsv(uHair); hh.y=clamp(hh.y*1.5+.08,0.,.8); hh.z=clamp(hh.z*1.35+.06,.16,.95);
  vec3 hair=rgb(hh); hair*=mix(.78,1.,smoothstep(.75,.85,L/max(lum(uHair),.04)));
  col=mix(col,hair,m.y);
  float line=max(max(ink(w,.20,.36),contour(w,1.5,.20,.34)*(1.-m.x)*(1.-m.y)),outline(uv,1.6)); line*=mix(1.,.8,m.x);
  o=vec4(mix(col,vec3(.07,.05,.06),line),1.);
}`},
anime: { flat:1, sr:.11, se:1.0, eye:.34, code:`
void main(){
  vec3 c=autoLevel(texture(uFlat,uv).rgb); vec3 soft=texture(uSoft,uv).rgb; vec4 m=maskAt(uv); vec3 f=feat(uv);
  vec2 w=wobble(uv,1.2); vec3 sc=sceneAt(w); float v=lum(sc);
  vec3 col=paint(sc,vec3(.13,.15,.36),vec3(.36,.45,.72),vec3(.68,.83,.96),vec3(1.,.98,.92),3.,1.55,.25,.8);
  // one hard, cool shadow and clean warm light: the painted-background look
  col=mix(col*vec3(.70,.78,1.12)+vec3(.02,.03,.09),col*vec3(1.06,1.03,.97)+.03,smoothstep(.33,.38,v));
  float L=lum(c),sl=L/max(lum(uSkin),.08);
  vec3 sb=mix(uSkin/max(max(uSkin.r,uSkin.g),.1),vec3(1.,.86,.77),.62); float depth=clamp(lum(uSkin)*1.7,.55,1.);
  vec3 skin=mix(sb*vec3(.90,.70,.72),sb*1.04,smoothstep(.66,.72,sl))*mix(.72,1.,depth);
  skin=mix(skin,vec3(.93,.48,.50),f.r*.55); skin=mix(skin,mix(vec3(.55,.14,.18),vec3(1.),smoothstep(.8,.95,sl)),smoothstep(.4,.6,f.b));
  col=mix(col,skin,m.x*.92);
  vec3 hh=hsv(uHair); hh.y=clamp(hh.y*1.5+.12,0.,.8); hh.z=clamp(hh.z*1.25+.12,.2,.95); vec3 hb=rgb(hh);
  float hl=L/max(lum(uHair),.04);
  vec3 hair=mix(hb*vec3(.60,.58,.78),hb,smoothstep(.72,.80,hl)); hair=mix(hair,min(hb*1.5+.16,1.),smoothstep(1.55,1.65,hl));
  col=mix(col,hair,m.y);
  float line=max(max(ink(w,.20,.44),contour(w,1.,.20,.40)*.85*(1.-m.x)*(1.-m.y)),outline(uv,1.1)*.8);
  col=mix(col,col*vec3(.22,.17,.30),line);
  col+=pow(max(soft-.55,0.),vec3(1.3))*.75*(1.-m.x*.7);
  o=vec4(min(col,1.),1.);
}`},
fairytale: { flat:1, sr:.10, se:1.15, eye:.26, code:`
void main(){
  vec3 c=autoLevel(texture(uFlat,uv).rgb); vec3 soft=texture(uSoft,uv).rgb; vec4 m=maskAt(uv); vec3 f=feat(uv);
  vec2 w=wobble(uv,4.); vec3 sc=sceneAt(w); vec2 bp=uv*vec2(uAspect,1.);
  // gouache: broad soft strokes laid over warm flat shapes
  float brush=noise(vec2(bp.x*26.+bp.y*9.,bp.y*70.))*.6+noise(bp*190.)*.4; sc=clamp(sc*(.90+.20*brush),0.,1.);
  vec3 col=paint(sc,vec3(.20,.10,.28),vec3(.52,.32,.50),vec3(.93,.70,.55),vec3(1.,.95,.78),5.,1.5,.15,.8);
  col=mix(col,col*vec3(1.08,.98,.86),.7);
  float L=lum(c),sl=L/max(lum(uSkin),.08);
  vec3 sb=mix(uSkin/max(uSkin.r,.12),vec3(1.,.80,.66),.45)*clamp(.55+lum(uSkin)*.95,.6,1.);
  vec3 skin=sb*mix(vec3(.74,.58,.56),vec3(1.06,1.03,1.),smoothstep(.45,1.1,sl));
  skin=mix(skin,vec3(.80,.24,.28),f.r*.6); skin=mix(skin,mix(vec3(.42,.08,.12),vec3(1.,.99,.96),smoothstep(.75,.95,sl)),smoothstep(.4,.6,f.b));
  col=mix(col,skin,m.x*.85);
  vec3 hh=hsv(uHair); hh.y=clamp(hh.y*1.6+.1,0.,.85); hh.z=clamp(hh.z*1.3+.05,.14,.95); vec3 hb=rgb(hh); float hl=L/max(lum(uHair),.04);
  vec3 hair=hb*mix(.55,1.,smoothstep(.55,1.05,hl)); hair+=hb*.55*smoothstep(1.3,1.9,hl);
  col=mix(col,hair,m.y*.88);
  // painted, coloured outlines rather than black
  float line=max(max(ink(w,.20,.50)*.85,contour(w,1.2,.18,.42)*.8*(1.-m.x)*(1.-m.y)),outline(uv,1.2)*.65); col=mix(col,col*vec3(.32,.19,.22),line);
  vec3 glow=pow(soft,vec3(1.5))*vec3(1.05,.92,.72); col=1.-(1.-col)*(1.-glow*.34);
  float d=length((uv-vec2(.5,.42))*vec2(uAspect,1.)); col*=mix(vec3(1.05,1.02,.95),vec3(.66,.60,.86),smoothstep(.25,.85,d));
  o=vec4(clamp(col,0.,1.),1.);
}`},
steamboat: { flat:1, sr:.14, se:1.5, eye:0, code:`
void main(){
  float T=floor(uTime*18.); vec2 j=(vec2(hash(vec2(T,1.)),hash(vec2(T,2.)))-.5)*vec2(.0022,.0034); vec2 u=uv+j;
  vec3 c=autoLevel(texture(uFlat,u).rgb); vec3 soft=texture(uSoft,u).rgb; vec4 m=maskAt(u); vec3 f=feat(u);
  float L=pow(lum(c),.85),loc=lum(autoLevel(soft)); vec2 w=wobble(u,2.5); float S=pow(lum(sceneAt(w)),.8);
  float bg=mix(.10,.95,steps(clamp(S+(S-loc)*.5,0.,1.),3.,9.));
  float g=bg; float sl=lum(c)/max(lum(uSkin),.08);
  float skin=mix(.80,.97,smoothstep(.50,.62,sl)); skin=mix(skin,.32,f.r*.8); skin=mix(skin,mix(.05,.97,smoothstep(.75,.95,sl)),smoothstep(.4,.6,f.b));
  g=mix(g,skin,m.x);
  float hl=lum(c)/max(lum(uHair),.04); float hair=mix(.06,.10+lum(uHair)*.5,smoothstep(.9,1.1,hl)); hair=mix(hair,.62,smoothstep(1.9,2.1,hl)); g=mix(g,hair,m.y);
  float cl=mix(.10,.92,steps(L,3.,8.)); g=mix(g,cl,m.z);
  float line=max(max(ink(w,.18,.34),contour(w,1.8,.16,.30)*(1.-m.x)*(1.-m.y)),outline(u,2.)); g=mix(g,.04,line);
  // 1928 film: grain, flicker, scratches, dust, iris
  float n=hash(gl_FragCoord.xy*.7+T*17.); g+=(n-.5)*.11; g+=(noise(uv*vec2(uAspect,1.)*5.+T)-.5)*.05;
  g*=.95+.07*hash(vec2(T,7.));
  for(int i=0;i<2;i++){ float k=float(i),x=hash(vec2(floor(T/5.)+k*31.,4.)); if(hash(vec2(floor(T/5.),k+8.))>.55)
    g+=.20*smoothstep(1.6/uRes.x,0.,abs(uv.x-x-.0015*sin(uv.y*9.+T)))*noise(vec2(uv.y*20.,T)); }
  for(int i=0;i<3;i++){ vec2 s=vec2(hash(vec2(T,20.+float(i))),hash(vec2(T,40.+float(i)))); vec2 e=(uv-s)*vec2(uAspect,1.);
    g=mix(g,.08,smoothstep(.0045,.002,length(e)+.0025*noise(uv*300.))*step(.55,hash(vec2(T,60.+float(i))))); }
  vec2 v=(uv-.5)*vec2(.92,.86); g*=1.-smoothstep(.36,.66,length(v))*.72;
  o=vec4(clamp(g,0.,1.)*vec3(1.,.985,.95),1.);
}`},
comic: { flat:1, sr:.13, se:1.35, eye:0, code:`
float dots(vec2 p,float a,float amt){ mat2 r=mat2(cos(a),-sin(a),sin(a),cos(a)); vec2 q=fract(r*p)-.5; float rad=sqrt(clamp(amt,0.,1.))*.72; return smoothstep(rad+.07,rad-.07,length(q)); }
void main(){
  vec3 c=autoLevel(texture(uFlat,uv).rgb); vec4 m=maskAt(uv); vec3 f=feat(uv); float L=pow(lum(c),.8);
  vec2 w=wobble(uv,2.); vec3 sc=sceneAt(w); L=mix(pow(lum(sc),.8),L,max(m.x,m.y));
  vec3 h=hsv(sc); h.x=floor(h.x*12.+.5)/12.; h.y=clamp(h.y*2.+.1,0.,1.); h.z=mix(.62,1.,smoothstep(.26,.32,L)); vec3 grey=L<.5?vec3(.45,.62,.92):L<.78?vec3(.72,.86,1.):vec3(1.,.98,.86); vec3 col=mix(grey,rgb(h),smoothstep(.18,.30,hsv(sc).y));
  col=min(col+vec3(.02,.02,0.),1.); float sl=lum(c)/max(lum(uSkin),.08);
  vec3 skin=mix(vec3(1.,.80,.62)*clamp(.5+lum(uSkin),.55,1.),vec3(.86,.16,.18),f.r*.85); skin=mix(skin,mix(vec3(.3,.02,.05),vec3(1.),smoothstep(.75,.95,sl)),smoothstep(.4,.6,f.b));
  col=mix(col,skin,m.x);
  float cell=uRes.y/150.; vec2 p=gl_FragCoord.xy/cell;
  float shade=1.-mix(L,clamp(sl*.72,0.,1.),m.x); float d=dots(p,.5,clamp((shade-.28)*1.25,0.,.8));
  col=mix(col,col*mix(vec3(.34,.42,.80),vec3(.93,.42,.36),m.x),d);
  float black=1.-smoothstep(.13,.19,L); black*=1.-m.x*.8;
  float line=max(max(max(ink(w,.18,.32),contour(w,1.6,.20,.32)*(1.-m.x)*(1.-m.y)),outline(uv,1.8)),black);
  col=mix(col,vec3(.05,.04,.08),line); col*=.97+.05*noise(gl_FragCoord.xy*.35)*vec3(1.,.98,.9);
  o=vec4(col,1.);
}`},
pencil: { flat:1, sr:.10, se:.95, eye:0, code:`
float hatch(vec2 p,float a,float w){ vec2 d=vec2(cos(a),sin(a)); float x=dot(p,d)+1.4*noise(p*.05); float s=abs(fract(x/w)-.5)*2.; return smoothstep(.35,.8,s)*(.55+.45*noise(vec2(dot(p,vec2(-d.y,d.x))*.06,x*.4))); }
void main(){
  float T=floor(uTime*6.); vec2 wob=(vec2(noise(uv*28.+T*3.),noise(uv*28.+40.+T*3.))-.5)*px*2.4; vec2 u=uv+wob;
  vec3 c=mix(sceneAt(u),autoLevel(texture(uFlat,u).rgb),texture(uMask,u).a); float L=pow(lum(c),.8); float k=uRes.y/900.; vec2 p=gl_FragCoord.xy/k;
  float grain=noise(p*.9)*.6+noise(p*2.1)*.4;
  float t=0.; t+=hatch(p,.78,8.)*smoothstep(.80,.45,L)*.55; t+=hatch(p,-.62,9.)*smoothstep(.46,.24,L)*.6; t+=hatch(p,1.45,7.)*smoothstep(.26,.1,L)*.7;
  float line=max(max(ink(u,.10,.28),contour(u,1.1,.12,.34)*.85),outline(u,1.)*.6); float g=1.-clamp(max(t,line)*(.72+.5*grain),0.,.93);
  vec3 h=hsv(c); vec3 tint=rgb(vec3(h.x,clamp(h.y*.8,0.,.6),1.)); vec3 paper=vec3(.975,.965,.935)*(.965+.05*grain);
  vec3 wash=mix(vec3(1.),tint,.55*smoothstep(.25,.7,grain+.25)*smoothstep(1.,.55,L*.8));
  o=vec4(paper*wash*mix(vec3(.17,.17,.21),vec3(1.),g),1.);
}`},
};

class CartoonEngine {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = this.gl = canvas.getContext('webgl2', { alpha:false, antialias:false, depth:false, powerPreference:'high-performance' });
    if (!gl) throw new Error('webgl2');
    this.half = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1,3,-1,-1,3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    this.programs = {};
    for (const k in SHADERS) this.programs[k] = this.build(SHADERS[k]);
    this.src = this.texture(); this.maskTex = this.texture(); this.featTex = this.texture();
    for (const t of [this.maskTex, this.featTex]) { gl.bindTexture(gl.TEXTURE_2D, t); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); }
    this.haveMask = false; this.fresh = true; this.w = this.h = 0;
    this.tone = { skin:[.75,.56,.45], hair:[.2,.15,.12], cloth:[.4,.4,.45] }; this.levels = [.03, .94];
  }
  build(fs) {
    const gl = this.gl, p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.bindAttribLocation(p, 0, 'p'); gl.linkProgram(p);
    const u = {}, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0;
    for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name.replace('[0]', '')] = { loc: gl.getUniformLocation(p, a.name), type: a.type }; }
    return { p, u };
  }
  texture() {
    const gl = this.gl, t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }
  target(w, h, half) {
    const gl = this.gl, tex = this.texture(), fb = gl.createFramebuffer();
    if (half) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb, w, h };
  }
  // work size (longest side in px) and output size
  resize(outW, outH, work) {
    const k = Math.min(1, work / Math.max(outW, outH)), w = Math.max(2, Math.round(outW * k)), h = Math.max(2, Math.round(outH * k));
    if (this.canvas.width !== outW || this.canvas.height !== outH) { this.canvas.width = outW; this.canvas.height = outH; }
    if (w === this.w && h === this.h) return;
    const gl = this.gl;
    if (this.t) for (const t of Object.values(this.t)) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    this.w = w; this.h = h; const q = [w >> 3 || 1, h >> 3 || 1], z = [w >> 1, h >> 1];
    this.t = { raw:this.target(w,h), now:this.target(w,h), old:this.target(w,h), f1:this.target(...z,this.half), f2:this.target(...z,this.half),
      a:this.target(w,h), b:this.target(w,h), ink1:this.target(w,h), ink:this.target(w,h), mask:this.target(...z), p1:this.target(...z), p2:this.target(...z), scene:this.target(w,h), s1:this.target(...q), soft:this.target(...q) };
    for (let i = 0; i < 8; i++) this.t['frame' + i] = this.target(w, h);
    this.frames = []; this.next = 0; this.fresh = true;
  }
  pass(prog, out, tex, uni = {}) {
    const gl = this.gl, { p, u } = prog; gl.useProgram(p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, out ? out.fb : null);
    gl.viewport(0, 0, out ? out.w : this.canvas.width, out ? out.h : this.canvas.height);
    let i = 0;
    for (const k in tex) if (u[k]) { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex[k].tex || tex[k]); gl.uniform1i(u[k].loc, i++); }
    const all = { px: [1 / this.w, 1 / this.h], uTurn: [1,0,0,1], uMove: [0,0], uFlipY: out ? 1 : -1, ...uni };
    for (const k in all) { const a = u[k]; if (!a) continue; const v = all[k];
      if (a.type === gl.FLOAT) gl.uniform1f(a.loc, v); else if (a.type === gl.FLOAT_VEC2) gl.uniform2fv(a.loc, v);
      else if (a.type === gl.FLOAT_VEC3) gl.uniform3fv(a.loc, v); else gl.uniform4fv(a.loc, v); }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  setMask(data, w, h, tone) {
    const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.maskTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, data); this.haveMask = true;
    for (const k in tone) if (tone[k]) this.tone[k] = this.tone[k].map((v, i) => v + (tone[k][i] - v) * (this.toned ? .15 : 1));
    this.toned = true;
  }
  // darkest and brightest parts of the view, followed slowly so the picture does not flicker
  setLevels(lo, hi, now) { lo = Math.min(lo, .25); hi = Math.max(hi, lo + .4); const k = now ? 1 : .12; this.levels = [this.levels[0] + (lo - this.levels[0]) * k, this.levels[1] + (hi - this.levels[1]) * k]; }
  clearMask() { this.haveMask = false; this.toned = false; this.fresh = true; }
  setFeatures(canvas) { const gl = this.gl; gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.featTex); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas); }
  // Keep the newest picture, stamped with its time. crop = [x,y,w,h] of the source in 0..1
  capture(source, crop, mirror, time) {
    const gl = this.gl, i = this.next; this.next = (i + 1) % 8;
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.src); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    this.pass(this.programs.capture, this.t['frame' + i], { uSrc: this.src }, { uCrop: crop, uMirror: mirror ? 1 : 0 });
    this.frames = this.frames.filter(f => f.i !== i); this.frames.push({ i, time });
  }
  // newest stored frame that is not newer than `time`
  pick(time) { let best = this.frames[0]; for (const f of this.frames) if (f.time <= time) best = f; return best; }
  // Shared passes. eyes = Float32Array(24) or null; move = {turn, shift} of the mask; mark = optional timing hook
  prepare(frame, look, { mirror, eyes, move, still, mark = () => {} }) {
    const P = this.programs, t = this.t, L = LOOKS[look], sc = Math.max(this.w, this.h) / 960; let raw = t['frame' + frame.i];
    if (eyes) { this.pass(P.warp, t.raw, { uSrc: raw }, { uAspect: this.w / this.h, uEye: eyes }); raw = t.raw; }
    [t.now, t.old] = [t.old, t.now];
    this.pass(P.temporal, t.now, { uCur: raw, uPrev: t.old }, { uKeep: this.fresh || still ? 0 : .6 }); this.fresh = false;
    const hp = [1 / t.f1.w, 1 / t.f1.h];
    this.pass(P.tensor, t.f2, { uImg: t.now });
    this.pass(P.blur, t.f1, { uImg: t.f2 }, { px: hp, uDir: [1,0], uSigma: 1.3 });
    this.pass(P.blur, t.f2, { uImg: t.f1 }, { px: hp, uDir: [0,1], uSigma: 1.3 }); mark('edges');
    const F = t.f2, sd = Math.max(1.5, 3.4 * sc); let img = t.now;
    for (let i = 0; i < L.flat; i++) {
      this.pass(P.bilateral, t.a, { uImg: img, uFlow: F }, { uAlong: 0, uSd: sd, uSr: L.sr });
      this.pass(P.bilateral, t.b, { uImg: t.a, uFlow: F }, { uAlong: 1, uSd: sd, uSr: L.sr }); img = t.b;
      if (i === 0) { mark('flatten'); this.pass(P.dog, t.ink1, { uImg: t.b, uFlow: F }, { uSe: Math.max(.8, L.se * (.45 + .55 * sc)) }); this.pass(P.stroke, t.ink, { uImg: t.ink1, uFlow: F }); mark('lines'); }
    }
    mark('flatten');
    // flat patches for everything that is not a face
    this.pass(P.patch, t.p1, { uImg: t.b }, { px: hp }); this.pass(P.patch, t.p2, { uImg: t.p1 }, { px: hp });
    this.pass(P.fit, t.scene, { uImg: t.b, uLow: t.p2 }, { uStep: hp }); mark('patches');
    this.pass(P.mask, t.mask, { uImg: t.now, uMask: this.maskTex }, { uMirror: mirror ? 1 : 0, uHave: this.haveMask ? 1 : 0, uTurn: move?.turn || [1,0,0,1], uMove: move?.shift || [0,0] });
    const sp = [1 / t.s1.w, 1 / t.s1.h];
    this.pass(P.blur, t.s1, { uImg: t.b }, { px: sp, uDir: [1,0], uSigma: 3 });
    this.pass(P.blur, t.soft, { uImg: t.s1 }, { px: sp, uDir: [0,1], uSigma: 3 }); mark('mask');
  }
  // wait for the graphics chip; used only by the debug report
  finish() { const gl = this.gl; gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); }
  paint(look, time, face) {
    const t = this.t, T = this.tone, prog = this.programs['look_' + look] ||= this.build(STYLE_HEAD + LOOKS[look].code);
    this.pass(prog, null, { uFlat: t.b, uScene: t.scene, uInk: t.ink, uSoft: t.soft, uMask: t.mask, uFeat: this.featTex },
      { uTime: time % 1000, uAspect: this.w / this.h, uFace: face ? 1 : 0, uRes: [this.canvas.width, this.canvas.height], uSkin: T.skin, uHair: T.hair, uCloth: T.cloth, uLevels: this.levels });
  }
}
