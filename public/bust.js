// Dithered marble bust: WebGL2 renderer for the hero.
(() => {
'use strict';

const GLB_URL = 'https://d8j0ntlcm91z4.cloudfront.net/user_38xzZboKViGWJOttwIXH07lWA1P/hf_20261204_135525_c20cff30-6c51-4d42-8dc5-0e7286a89660.glb';
const AW = 1440, AH = 1000;
const BOX = { cx: 765, top: 36, h: 1460 };
const DEG = Math.PI / 180;

const board = document.getElementById('board');
const canvas = document.getElementById('gl');
const root = document.documentElement;
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const coarse = matchMedia('(pointer: coarse)').matches;

let boardRect = { left: 0, top: 0, width: AW, height: AH };
let K = 1;

function layout() {
  const vw = innerWidth, vh = innerHeight;
  const portrait = vw / vh < 0.9;
  document.body.classList.toggle('portrait', portrait);
  let top;
  if (portrait) {
    K = Math.min(vw / 520, (vh - 446) / 1000);
    K = Math.max(K, 0.05);
    top = vh - 236 - 1000 * K;
  } else {
    K = Math.min(vh / 1000, vw / 1100);
    top = vh - 1000 * K;
  }
  const w = AW * K;
  board.style.top = top + 'px';
  board.style.transform = `translate(${-w / 2}px,0) scale(${K})`;
  boardRect = { left: (vw - w) / 2, top, width: w, height: AH * K };
  root.style.setProperty('--u', Math.min(vw / 1440, vh / 1000) + 'px');
}

/* ---------- WebGL ---------- */
const gl = canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: false });
if (!gl) { layout(); addEventListener('resize', layout); return; }

const hasFloat = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
const MAXTEX = Math.min(gl.getParameter(gl.MAX_TEXTURE_SIZE), 4096);
const MSAA = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));

const FS_VERT = `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; gl_Position = vec4(aPos,0.,1.); }`;

const HEAD = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
float sstep(float a,float b,float x){ float t=clamp((x-a)/(b-a),0.,1.); return t*t*(3.-2.*t); }
`;

const MESH_VERT = `#version 300 es
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNor;
uniform mat3 uModel, uNormalMat;
uniform vec2 uCenter, uSize;
uniform float uD;
uniform vec3 uStretch;
out vec3 vNormal, vViewPos, vLocal;
void main(){
  vec3 wp = uModel*aPos;
  float w = (uD - wp.z)/uD;
  gl_Position = vec4((uCenter*w + wp.xy)*2.0/uSize - w, -wp.z/uD, w);
  vNormal = normalize(uNormalMat*aNor);
  vViewPos = wp;
  vLocal = aPos*uStretch;
}`;

const MESH_FRAG = HEAD + `
in vec3 vNormal, vViewPos, vLocal;
uniform mat3 uRot;
uniform float uD, uFlow, uTime, uHover, uRadius;
uniform vec2 uPointer;
out vec4 o;

const vec3 TINT = vec3(0.86,0.87,0.90);
const float SCALE=1.9, SHARP=0.25, BRIGHT=1.25, DEPTH=0.8, CONTRAST=0.8, ROUGH=0.01, CURSOR=0.8;

float lmHeight(vec3 q, float t, float s){
  vec3 w = q;
  w += 0.75*sin(w.zxy*0.93 + vec3(1.7,9.2,4.1) + t*vec3(0.71,0.53,0.89));
  w += 0.30*sin(w.yzx*1.71 + vec3(6.3,2.8,7.5) - t*vec3(0.47,0.83,0.61));
  w += 0.14*sin(w.zxy*2.87 + vec3(3.9,5.1,0.6) + t*vec3(0.37,0.29,0.53));
  float g = sin(w.x)*cos(w.y) + sin(w.y)*cos(w.z) + sin(w.z)*cos(w.x);
  float r = sin(1.3*w.x + 0.6*w.z)*cos(1.2*w.y - 0.4*w.x);
  float k = mix(0.6, 0.08, s);
  float swell = sin(0.55*q.x + 0.31*t)*sin(0.62*q.y - 1.3)*sin(0.5*q.z + 0.7 + 0.23*t);
  return g*0.4 + swell*0.45 - s*sqrt(r*r + k*k)*0.5;
}
float lmBand(float x, float at, float width){
  float d = (x - at)/(width*mix(1.35, 0.7, SHARP));
  float d2 = d*d;
  return exp(-d2*d2*0.6 - d2*0.4);
}
float lmStudio(vec3 R){
  float y = R.y, az = atan(R.x, R.z);
  float around = 0.68 + 0.32*cos(az + 0.3);
  float m = 0.07 + 0.35*sstep(0.,1.,y) - 0.04*sstep(-0.1,-0.9,y);
  m += around*(1.3*lmBand(y,.86,.16) + .85*lmBand(y,.44,.07) + 1.5*lmBand(y,.17,.05) + .95*lmBand(y,-.3,.06) + .35*lmBand(y,-.62,.12));
  m += (1.6*lmBand(az,-.8,.14) + 1.1*lmBand(az,1.15,.1))*sstep(-.4,0.,y)*sstep(.95,.6,y);
  m += 0.7*lmBand(abs(az),2.8,.25)*lmBand(y,.1,.2);
  float card = (0.25 + 0.95*sstep(-.35,.55,y))*lmBand(y,.12,.42);
  m += card*(lmBand(az,-.36,.2) + 0.8*lmBand(az,.46,.17));
  m *= 1. - 0.85*lmBand(y,-0.03,0.04);
  return m;
}
vec3 softEnv(vec3 d){
  float y = d.y;
  float n = sstep(.25,.75,y)*1.4;
  float r = 0.2 + 0.06*(1. - abs(y));
  float i = sstep(0.,-.4,y)*0.05;
  vec3 c = vec3(r+n+i, r+n+i, 1.02*r+n+i);
  c += 0.45*sstep(cos(.9), cos(.35), dot(d, normalize(vec3(-1.,.25,.3))));
  c += 0.35*sstep(cos(.9), cos(.35), dot(d, normalize(vec3(1.,.25,-.3))));
  return c;
}
vec2 envBRDF(float NoV, float rough){
  vec4 c0 = vec4(-1., -0.0275, -0.572, 0.022);
  vec4 c1 = vec4(1., 0.0425, 1.04, -0.04);
  vec4 r = rough*c0 + c1;
  float a004 = min(r.x*r.x, exp2(-9.28*NoV))*r.x + r.y;
  return vec2(-1.04, 1.04)*a004 + r.zw;
}
vec3 aces(vec3 x){ return clamp((x*(2.51*x + 0.03))/(x*(2.43*x + 0.59) + 0.14), 0., 1.); }
vec3 toSRGB(vec3 c){ return mix(c*12.92, 1.055*pow(c, vec3(1./2.4)) - 0.055, step(0.0031308, c)); }

void main(){
  vec3 V = normalize(vec3(0.,0.,uD) - vViewPos);
  vec3 N = normalize(vNormal);
  float fwN = length(fwidth(N));
  vec3 face = cross(dFdx(vViewPos), dFdy(vViewPos));
  if (dot(N,face)*dot(V,face) < 0.) N = -N;

  float t = uFlow;
  float freq = 2.6/SCALE;
  vec3 q = vLocal*freq;
  float e = 0.015;
  float h0 = lmHeight(q,t,SHARP);
  vec3 g = (vec3(lmHeight(q+vec3(e,0.,0.),t,SHARP), lmHeight(q+vec3(0.,e,0.),t,SHARP), lmHeight(q+vec3(0.,0.,e),t,SHARP)) - h0)*(freq/e);
  g = uRot*g;
  g -= N*dot(g,N);
  float form = mix(0.3, 1., 1. - sstep(0.02, 0.12, fwN));
  float fine = 1. - sstep(0.1, 0.4, length(fwidth(q)));
  float st = DEPTH*0.9*form*fine*mix(0.55, 1., sstep(0., 0.4, dot(N,V)));
  N = normalize(N - g*st);

  if (uHover > 0.001) {
    vec2 ptr = (uPointer - vViewPos.xy)/uRadius;
    float r = length(ptr);
    vec2 away = r > 1e-4 ? -ptr/r : vec2(0.);
    float ring = cos(17.*r - 9.*uTime)*exp(-2.6*r)*(1. - exp(-26.*r))
               + 0.45*cos(29.*r - 13.*uTime + 1.3)*exp(-4.5*r)*(1. - exp(-40.*r));
    float dent = 2.2*r*exp(-7.*r*r);
    N = normalize(N + vec3(away*(0.55*ring + 0.8*dent)*CURSOR*uHover, 0.));
  }

  vec3 tint = pow(TINT, vec3(2.2));
  float rough = ROUGH + 0.75*0.02;
  float NoV = dot(N,V);
  if (NoV < 0.04) { N = normalize(N + V*(0.04 - NoV)); NoV = max(dot(N,V), 0.); }
  vec3 R = reflect(-V, N);
  vec3 F0 = tint*BRIGHT;
  vec3 hue = mix(vec3(1.02,1.,.97), vec3(.94,.98,1.06), sstep(-.3,.6,R.y));
  float studio = lmStudio(R);
  vec3 envScale = mix(vec3(1.), studio*hue, CONTRAST);
  vec3 emitted = tint*hue*max(studio - 0.6, 0.)*0.3*CONTRAST*BRIGHT;
  vec2 ab = envBRDF(NoV, rough);
  vec3 col = softEnv(R)*(F0*ab.x + ab.y)*envScale + emitted;
  o = vec4(toSRGB(aces(col)), 1.);
}`;

const DITHER_FRAG = HEAD + `
in vec2 vUv; out vec4 o;
uniform sampler2D uTex; uniform vec2 uRes;
const vec3 BG = vec3(13.,11.,11.)/255.;
const vec3 INK = vec3(235.,199.,201.)/255.;
void main(){
  vec2 asp = vec2(uRes.x/uRes.y, 1.);
  const float CS = 0.002;
  vec2 cell = floor(vUv*asp/CS);
  vec2 cuv = (cell + 0.5)*CS/asp;
  vec2 d = 0.25*CS/asp;
  vec4 c = 0.25*(texture(uTex, cuv + d) + texture(uTex, cuv - d) + texture(uTex, cuv + vec2(d.x,-d.y)) + texture(uTex, cuv + vec2(-d.x,d.y)));
  vec3 rgb = c.a > 0. ? c.rgb/c.a : vec3(0.);
  ivec2 ic = ivec2(cell);
  int v = 0;
  for (int i = 0; i < 3; i++) {
    int bx = (ic.x >> i) & 1, by = (ic.y >> i) & 1;
    v |= (2*(bx ^ by) + by) << (2*(2 - i));
  }
  float th = (float(v) + 0.5)/64.;
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float bit = clamp(floor(luma + th), 0., 1.);
  o = vec4(mix(BG, INK, bit)*c.a, c.a);
}`;

const BURST_FRAG = HEAD + `
in vec2 vUv; out vec4 o;
uniform sampler2D uPrev;
uniform vec2 uA, uB;
uniform float uDt, uHover, uAspect;
const float RAD = 0.16;
vec2 gh(vec2 p){
  p += 5.0*vec2(17.13, 31.71);
  float a = fract(sin(dot(p, vec2(127.1, 311.7)))*43758.5453)*6.2831853;
  return vec2(cos(a), sin(a));
}
float gnoise(vec2 p){
  vec2 i = floor(p), f = p - i;
  vec2 u = f*f*(3. - 2.*f);
  return mix(mix(dot(gh(i), f), dot(gh(i+vec2(1.,0.)), f-vec2(1.,0.)), u.x),
             mix(dot(gh(i+vec2(0.,1.)), f-vec2(0.,1.)), dot(gh(i+vec2(1.,1.)), f-vec2(1.,1.)), u.x), u.y)*1.41;
}
float fall(float d){ float k = d/RAD; if (k >= 1.) return 0.; float m = 1. - k*k; return m*m; }
void main(){
  vec4 s = texture(uPrev, vUv);
  vec2 x = s.xy*0.3, v = s.zw;
  vec2 asp = vec2(uAspect, 1.);
  vec2 q = vUv*asp, a = uA*asp, b = uB*asp;
  vec2 ab = b - a; float L = length(ab);
  float h = L > 1e-6 ? clamp(dot(q - a, ab)/(L*L), 0., 1.) : 0.;
  vec2 off = q - (a + ab*h); float d = length(off);
  float f = fall(d);
  vec2 away = off/max(d, 0.08*RAD);
  vec2 along = L > 1e-6 ? ab/L : vec2(0.);
  float speed = min(L/uDt, 1.);
  vec2 k = (0.55*away + 1.0*along)*speed*min(L/RAD, 1.)*f*uHover;
  float w = 5./1.6;
  k *= 0.55*2.2*w*RAD;
  k += vec2(cos(radians(15.)), sin(radians(15.)))*length(k)*0.6*0.35;
  vec2 dm = q - b; float dl = length(dm);
  vec2 hold = dl > 1e-5 ? dm/dl*0.06*RAD*0.55*fall(dl)*uHover : vec2(0.);
  float ang = clamp(gnoise(q/0.12)*2.2, -1., 1.)*0.55*7.*uDt;
  float ca = cos(ang), sa = sin(ang);
  mat2 turn = mat2(ca, sa, -sa, ca);
  vec2 y = x - hold; float e = exp(-w*uDt);
  v += k;
  vec2 c = v + w*y;
  y = (y + c*uDt)*e;
  v = turn*((v - w*c*uDt)*e);
  x = y + hold;
  float lim = min(0.75*RAD, 0.3), xl = length(x);
  if (xl > lim) { vec2 n = x/xl; x = n*lim; v -= n*max(dot(v,n), 0.); }
  o = vec4(x/0.3, v);
}`;

const LAG_FRAG = HEAD + `
in vec2 vUv; out vec4 o;
uniform sampler2D uBurst, uPrev; uniform float uDt;
void main(){
  vec2 b = texture(uBurst, vUv).xy;
  vec2 l = texture(uPrev, vUv).zw;
  o = vec4(b, mix(b, l, exp(-uDt/0.16)));
}`;

const DIS_FRAG = HEAD + `
in vec2 vUv; out vec4 o;
uniform sampler2D uImg, uLag;
uniform vec2 uRes, uFRes;
const float CELL = 0.0015, RAD = 0.16, FADE = 0.35;
const vec3 GLOW = vec3(255.,226.,184.)/255.;
const float AMT[4] = float[4](.84, 1.14, .94, 1.24);
const float TRN[4] = float[4](.26, -.18, -.34, .10);
const float LAGM[4] = float[4](0., .5, .2, .1);
vec2 asp;
vec4 fieldAt(vec2 s){
  vec2 t = (s/asp + 0.5)*uFRes - 0.5;
  vec2 i = floor(t), f = t - i;
  ivec2 p = ivec2(i), mx = ivec2(uFRes) - 1;
  vec4 a = texelFetch(uLag, clamp(p, ivec2(0), mx), 0);
  vec4 b = texelFetch(uLag, clamp(p + ivec2(1,0), ivec2(0), mx), 0);
  vec4 c = texelFetch(uLag, clamp(p + ivec2(0,1), ivec2(0), mx), 0);
  vec4 d = texelFetch(uLag, clamp(p + ivec2(1,1), ivec2(0), mx), 0);
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y)*0.3;
}
vec2 dmean(vec4 f){ return mix(f.xy, f.zw, 0.2)*1.04; }
vec2 dkind(vec4 f, int k){
  vec2 d = mix(f.xy, f.zw, LAGM[k])*AMT[k];
  float c = cos(TRN[k]), s = sin(TRN[k]);
  return mat2(c, s, -s, c)*d;
}
float fmag(vec4 f){ return max(length(f.xy), length(f.zw)); }
uint hash(ivec2 id){
  uint h = (uint(id.x)*0x8da6b343u) ^ (uint(id.y)*0xd8163841u);
  h ^= h >> 16; h *= 0x7feb352du; h ^= h >> 15;
  return h;
}
void main(){
  asp = vec2(uRes.x/uRes.y, 1.);
  float px = 1./uRes.y;
  vec2 s = (vUv - 0.5)*asp;
  vec4 img = texture(uImg, vUv);
  vec4 f0 = fieldAt(s);
  if (fmag(f0) < 0.02*px) { o = img; return; }

  vec2 hh = asp/uFRes;
  vec2 d0 = dmean(f0);
  vec2 dx = (dmean(fieldAt(s + vec2(hh.x, 0.))) - d0)/hh.x;
  vec2 dy = (dmean(fieldAt(s + vec2(0., hh.y))) - d0)/hh.y;
  mat2 J = mat2(1. + dx.x, dx.y, dy.x, 1. + dy.y);
  mat2 Ji = abs(determinant(J)) > 0.25 ? inverse(J) : mat2(1.);
  vec2 c = s - d0;
  for (int n = 0; n < 2; n++) c -= Ji*(c + dmean(fieldAt(c)) - s);

  vec4 acc = vec4(0.);
  vec4 fc = fieldAt(c);
  for (int k = 0; k < 4; k++) {
    vec2 ck = c - Ji*(c + dkind(fc, k) - s);
    ivec2 base = ivec2(floor(ck/CELL - 0.5));
    for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
      ivec2 id = base + ivec2(i, j);
      uint h = hash(id);
      if (int(h % 4u) != k) continue;
      vec2 r = (vec2(id) + 0.5)*CELL;
      vec2 ruv = r/asp + 0.5;
      if (ruv.x < 0. || ruv.y < 0. || ruv.x >= 1. || ruv.y >= 1.) continue;
      vec4 fr = fieldAt(r);
      vec2 mv = dkind(fr, k); float ml = length(mv);
      float shown = sstep(0.5*CELL, 4.*CELL, fmag(fr));
      if (shown <= 0.) continue;
      float far = sstep(0., 0.75*RAD, ml);
      float spread = sstep(0., 2.*CELL, ml);
      float byte = float((h >> 8) & 255u)/255.;
      float jit = float((h >> 16) & 255u)/255.;
      float hs = 0.5*CELL*(1. - 0.28*shown*jit)*(1. + 0.3*spread)*(1. - 0.5*FADE*far);
      vec2 pos = r + mv;
      vec2 lo = max(pos - hs, s - 0.5*px), hi = min(pos + hs, s + 0.5*px);
      vec2 ov = max(hi - lo, 0.)/px;
      float cov = ov.x*ov.y;
      if (cov <= 0.) continue;
      vec4 pc = texelFetch(uImg, ivec2(ruv*uRes), 0);
      vec3 rgb = pc.rgb*(1. + 0.22*shown*(byte - 0.5));
      rgb += GLOW*0.12*sstep(0., 0.03, ml)*dot(pc.rgb, vec3(0.2126, 0.7152, 0.0722));
      float a = (1. - FADE*far*0.85)*shown*cov;
      acc += (1. - acc.a)*vec4(rgb*a, pc.a*a);
    }
  }
  vec2 own = (floor(s/CELL) + 0.5)*CELL;
  float left = sstep(0.5*CELL, 4.*CELL, fmag(fieldAt(own)));
  acc += (1. - acc.a)*img*(1. - left);
  o = acc;
}`;

const OUT_FRAG = HEAD + `
in vec2 vUv; out vec4 o;
uniform sampler2D uTex;
void main(){ o = texture(uTex, vUv); }`;

function program(vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.error(gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, ''); u[name] = gl.getUniformLocation(p, name); }
  return { p, u };
}

const pMesh = program(MESH_VERT, MESH_FRAG);
const pDither = program(FS_VERT, DITHER_FRAG);
const pOut = program(FS_VERT, OUT_FRAG);
const pBurst = hasFloat ? program(FS_VERT, BURST_FRAG) : null;
const pLag = hasFloat ? program(FS_VERT, LAG_FRAG) : null;
const pDis = hasFloat ? program(FS_VERT, DIS_FRAG) : null;

const triVao = gl.createVertexArray();
gl.bindVertexArray(triVao);
gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
gl.enableVertexAttribArray(0);
gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
gl.bindVertexArray(null);

/* ---------- render targets ---------- */
let W = 0, H = 0, FW = 0, FH = 0;
let msFbo = null, msColor = null, msDepth = null;
let tModel = null, tDither = null, tDis = null;
let burst = null, lag = null;

function makeTarget(w, h, float) {
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
  else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  const filt = float ? gl.NEAREST : gl.LINEAR;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filt);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filt);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  return { tex, fbo };
}
function freeTarget(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } }

function allocate() {
  const dpr = Math.min(devicePixelRatio || 1, 2, coarse ? 1.5 : 2);
  let w = Math.round(AW * K * dpr), h = Math.round(AH * K * dpr);
  const longest = Math.max(w, h);
  if (longest > MAXTEX) { const s = MAXTEX / longest; w = Math.round(w * s); h = Math.round(h * s); }
  w = Math.max(w, 2); h = Math.max(h, 2);
  if (w === W && h === H) return;
  W = w; H = h;
  canvas.width = W; canvas.height = H;

  if (msFbo) { gl.deleteFramebuffer(msFbo); gl.deleteRenderbuffer(msColor); gl.deleteRenderbuffer(msDepth); }
  msFbo = gl.createFramebuffer();
  msColor = gl.createRenderbuffer();
  msDepth = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, msColor);
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, MSAA, gl.RGBA8, W, H);
  gl.bindRenderbuffer(gl.RENDERBUFFER, msDepth);
  gl.renderbufferStorageMultisample(gl.RENDERBUFFER, MSAA, gl.DEPTH_COMPONENT24, W, H);
  gl.bindFramebuffer(gl.FRAMEBUFFER, msFbo);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, msColor);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, msDepth);

  freeTarget(tModel); freeTarget(tDither); freeTarget(tDis);
  tModel = makeTarget(W, H, false);
  tDither = makeTarget(W, H, false);
  tDis = makeTarget(W, H, false);

  if (hasFloat) {
    let fw = W * 0.4, fh = H * 0.4;
    const fl = Math.max(fw, fh);
    if (fl > 512) { fw *= 512 / fl; fh *= 512 / fl; }
    FW = Math.max(2, Math.round(fw)); FH = Math.max(2, Math.round(fh));
    if (burst) { burst.forEach(freeTarget); lag.forEach(freeTarget); }
    burst = [makeTarget(FW, FH, true), makeTarget(FW, FH, true)];
    lag = [makeTarget(FW, FH, true), makeTarget(FW, FH, true)];
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}

/* ---------- mesh ---------- */
let mesh = null;

async function loadMesh() {
  const res = await fetch(GLB_URL, { mode: 'cors' });
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const jsonLen = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jsonLen)));
  const binStart = 20 + jsonLen + 8;
  const prim = json.meshes[0].primitives[0];

  function read(index) {
    const a = json.accessors[index], bv = json.bufferViews[a.bufferView];
    const n = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
    const ct = a.componentType;
    const size = ct === 5126 || ct === 5125 ? 4 : ct === 5123 || ct === 5122 ? 2 : 1;
    const stride = bv.byteStride || size * n;
    const base = binStart + (bv.byteOffset || 0) + (a.byteOffset || 0);
    const out = ct === 5126 ? new Float32Array(a.count * n) : new Uint32Array(a.count * n);
    for (let i = 0; i < a.count; i++) for (let j = 0; j < n; j++) {
      const o = base + i * stride + j * size;
      out[i * n + j] = ct === 5126 ? dv.getFloat32(o, true) : ct === 5125 ? dv.getUint32(o, true) : ct === 5123 ? dv.getUint16(o, true) : dv.getUint8(o);
    }
    return out;
  }

  const pos = read(prim.attributes.POSITION);
  const nor = read(prim.attributes.NORMAL);
  const count = pos.length / 3;
  let idx;
  if (prim.indices != null) idx = read(prim.indices);
  else { idx = new Uint32Array(count); for (let i = 0; i < count; i++) idx[i] = i; }

  // re-orient to face +z, then bounding box
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) {
    pos[i * 3] = -pos[i * 3]; pos[i * 3 + 2] = -pos[i * 3 + 2];
    nor[i * 3] = -nor[i * 3]; nor[i * 3 + 2] = -nor[i * 3 + 2];
    for (let j = 0; j < 3; j++) { const v = pos[i * 3 + j]; if (v < mn[j]) mn[j] = v; if (v > mx[j]) mx[j] = v; }
  }
  const cx = (mn[0] + mx[0]) / 2, cy = (mn[1] + mx[1]) / 2, cz = (mn[2] + mx[2]) / 2;
  const hw = (mx[0] - mn[0]) / 2, hh = (mx[1] - mn[1]) / 2, m = Math.min(hw, hh);

  const data = new Float32Array(count * 6);
  for (let i = 0; i < count; i++) {
    data[i * 6] = (pos[i * 3] - cx) / hw;
    data[i * 6 + 1] = (pos[i * 3 + 1] - cy) / hh;
    data[i * 6 + 2] = (pos[i * 3 + 2] - cz) / m;
    let nx = nor[i * 3] * hw, ny = nor[i * 3 + 1] * hh, nz = nor[i * 3 + 2] * m;
    const l = Math.hypot(nx, ny, nz) || 1;
    data[i * 6 + 3] = nx / l; data[i * 6 + 4] = ny / l; data[i * 6 + 5] = nz / l;
  }

  // fitBox factor
  const hx = hw / m, hy = hh / m;
  const D = 4 * Math.hypot(hx, hy, 1);
  const R = mul3(ry(30 * DEG), rx(-20 * DEG));
  const step = Math.max(1, Math.ceil(count / 4096));
  let maxX = 0, maxY = 0;
  for (let i = 0; i < count; i += step) {
    const x = data[i * 6] * hx, y = data[i * 6 + 1] * hy, z = data[i * 6 + 2];
    const X = R[0] * x + R[3] * y + R[6] * z, Y = R[1] * x + R[4] * y + R[7] * z, Z = R[2] * x + R[5] * y + R[8] * z;
    const s = D / (D - Z);
    maxX = Math.max(maxX, Math.abs(X * s)); maxY = Math.max(maxY, Math.abs(Y * s));
  }
  const fit = Math.min(1, hx / maxX, hy / maxY);

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 24, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 24, 12);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  const u32 = count > 65535;
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, u32 ? idx : new Uint16Array(idx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);

  mesh = { vao, n: idx.length, type: u32 ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT, aspect: hw / hh, fit };
}

/* mat3 helpers, column-major */
function rx(a) { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, s, 0, -s, c]; }
function ry(a) { const c = Math.cos(a), s = Math.sin(a); return [c, 0, -s, 0, 1, 0, s, 0, c]; }
function mul3(A, B) {
  const o = new Array(9);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) o[c * 3 + r] = A[r] * B[c * 3] + A[3 + r] * B[c * 3 + 1] + A[6 + r] * B[c * 3 + 2];
  return o;
}

/* ---------- pointer ---------- */
const ptr = { x: 0, y: 0, active: false };
const mouse = [0.5, 0.5];      // raw UV
const smooth = [0.5, 0.5];     // eased UV for the look
let hoverS = 0;
let stepPrev = null;           // last stepped raw UV
function onMove(e) { ptr.x = e.clientX; ptr.y = e.clientY; ptr.active = true; }
function off() { ptr.active = false; }
addEventListener('pointermove', onMove, { passive: true });
addEventListener('pointerdown', onMove, { passive: true });
addEventListener('pointerup', e => { if (e.pointerType === 'touch') off(); }, { passive: true });
addEventListener('pointercancel', off, { passive: true });
addEventListener('blur', off, { passive: true });
addEventListener('pointerout', e => { if (!e.relatedTarget) off(); }, { passive: true });

function updateMouse() {
  mouse[0] = Math.min(1, Math.max(0, (ptr.x - boardRect.left) / boardRect.width));
  mouse[1] = Math.min(1, Math.max(0, 1 - (ptr.y - boardRect.top) / boardRect.height));
}

/* ---------- frame ---------- */
let time = 0, acc = 0, bi = 0, li = 0;
const STEP = 1 / 60;

function fullscreen(prog, target, w, h) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, target);
  gl.viewport(0, 0, w, h);
  gl.useProgram(prog.p);
}
function bindTex(unit, tex, loc) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(loc, unit); }

function render(dt, fx) {
  if (!mesh) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, W, H);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return;
  }
  const px = W / AW;
  const bw = BOX.h * mesh.aspect;
  const c = bw / 2 * px, l = BOX.h / 2 * px, u = Math.min(bw, BOX.h) / 2 * px, d = mesh.fit;
  const radius = Math.hypot(c, l, u) * d, D = 4 * radius;
  const cx = BOX.cx * px, cy = H - (BOX.top + BOX.h / 2) * px;
  const spin = 100 * DEG; // fixed three-quarter pose, no turn
  const rot = mul3(mul3(ry(16.26 * DEG), rx(-12.45 * DEG)), ry(spin));
  const sc = [c, l, u];
  const model = rot.map((v, i) => v * sc[(i / 3) | 0] * d);
  const nmat = rot.map((v, i) => v * u / sc[(i / 3) | 0]);

  // 1. 3D pass (MSAA) -> model texture
  gl.bindFramebuffer(gl.FRAMEBUFFER, msFbo);
  gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 0); gl.clearDepth(1);
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE);
  gl.useProgram(pMesh.p);
  let U = pMesh.u;
  gl.uniformMatrix3fv(U.uModel, false, model);
  gl.uniformMatrix3fv(U.uNormalMat, false, nmat);
  gl.uniformMatrix3fv(U.uRot, false, rot);
  gl.uniform2f(U.uCenter, cx, cy);
  gl.uniform2f(U.uSize, W, H);
  gl.uniform1f(U.uD, D);
  gl.uniform3f(U.uStretch, c / u, l / u, 1);
  gl.uniform1f(U.uFlow, time * 0.55);
  gl.uniform1f(U.uTime, time);
  gl.uniform1f(U.uHover, fx ? hoverS : 0);
  gl.uniform1f(U.uRadius, radius);
  gl.uniform2f(U.uPointer, smooth[0] * W - cx, smooth[1] * H - cy);
  gl.bindVertexArray(mesh.vao);
  gl.drawElements(gl.TRIANGLES, mesh.n, mesh.type, 0);
  gl.disable(gl.DEPTH_TEST);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, msFbo);
  gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, tModel.fbo);
  gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);

  gl.bindVertexArray(triVao);

  // 2. dither
  fullscreen(pDither, tDither.fbo, W, H);
  bindTex(0, tModel.tex, pDither.u.uTex);
  gl.uniform2f(pDither.u.uRes, W, H);
  gl.drawArrays(gl.TRIANGLES, 0, 3);

  let final = tDither.tex;

  if (fx && hasFloat) {
    // 3. simulation
    const total = acc + dt, whole = Math.floor(total / STEP);
    const steps = Math.min(whole, 4);
    acc = Math.max(0, total - whole * STEP);
    const active = ptr.active;
    const from = active && stepPrev ? stepPrev : mouse;
    for (let i = 0; i < steps; i++) {
      const t0 = i / steps, t1 = (i + 1) / steps;
      fullscreen(pBurst, burst[1 - bi].fbo, FW, FH);
      U = pBurst.u;
      bindTex(0, burst[bi].tex, U.uPrev);
      gl.uniform2f(U.uA, from[0] + (mouse[0] - from[0]) * t0, from[1] + (mouse[1] - from[1]) * t0);
      gl.uniform2f(U.uB, from[0] + (mouse[0] - from[0]) * t1, from[1] + (mouse[1] - from[1]) * t1);
      gl.uniform1f(U.uDt, STEP);
      gl.uniform1f(U.uHover, active ? 1 : 0);
      gl.uniform1f(U.uAspect, W / H);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      bi = 1 - bi;

      fullscreen(pLag, lag[1 - li].fbo, FW, FH);
      U = pLag.u;
      bindTex(0, burst[bi].tex, U.uBurst);
      bindTex(1, lag[li].tex, U.uPrev);
      gl.uniform1f(U.uDt, STEP);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      li = 1 - li;
    }
    if (!active) stepPrev = null;
    else if (steps > 0) stepPrev = [mouse[0], mouse[1]];

    // 4. disintegrate display
    fullscreen(pDis, tDis.fbo, W, H);
    U = pDis.u;
    bindTex(0, tDither.tex, U.uImg);
    bindTex(1, lag[li].tex, U.uLag);
    gl.uniform2f(U.uRes, W, H);
    gl.uniform2f(U.uFRes, FW, FH);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    final = tDis.tex;
  }

  // 5. output over cocoa
  fullscreen(pOut, null, W, H);
  bindTex(0, final, pOut.u.uTex);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindVertexArray(null);
}

function resize() {
  layout();
  allocate();
  if (reduced || !mesh) render(0, false);
}

let last = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(Math.max((now - last) / 1000, 0), 0.1);
  last = now;
  time += dt;
  if (ptr.active) updateMouse();
  const km = 1 - Math.exp(-dt / 0.12), kh = 1 - Math.exp(-dt / 0.25);
  smooth[0] += (mouse[0] - smooth[0]) * km;
  smooth[1] += (mouse[1] - smooth[1]) * km;
  hoverS += ((ptr.active ? 1 : 0) - hoverS) * kh;
  render(dt, true);
}

addEventListener('resize', resize);
resize();
loadMesh().then(() => {
  if (reduced) { time = 0; render(0, false); }
  else { last = performance.now(); requestAnimationFrame(frame); }
}).catch(err => console.error('Velour: mesh failed to load', err));
})();
