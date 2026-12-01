// Per-photo Lightroom-style color adjustments, rendered on the GPU (WebGL).
// Basic: exposure, contrast, highlights, shadows, temperature, tint, vibrance, saturation.
// Color mixer: hue / saturation / luminance for 8 hue bands, blended smoothly between neighbours.

export const BANDS = [
  { id: 'red', name: 'Красный', hue: 0, color: '#e0443a' },
  { id: 'orange', name: 'Оранжевый', hue: 30, color: '#f0892f' },
  { id: 'yellow', name: 'Жёлтый', hue: 58, color: '#eccb2c' },
  { id: 'green', name: 'Зелёный', hue: 115, color: '#4cae45' },
  { id: 'aqua', name: 'Бирюзовый', hue: 180, color: '#35b8c4' },
  { id: 'blue', name: 'Синий', hue: 220, color: '#3a6fe0' },
  { id: 'purple', name: 'Фиолетовый', hue: 270, color: '#8a4ee0' },
  { id: 'magenta', name: 'Пурпурный', hue: 315, color: '#d743b4' },
];

export const BASIC = [
  { id: 'exp', name: 'Экспозиция' },
  { id: 'con', name: 'Контраст' },
  { id: 'hi', name: 'Светлые' },
  { id: 'sh', name: 'Тени' },
  { id: 'temp', name: 'Температура' },
  { id: 'tint', name: 'Оттенок' },
  { id: 'vib', name: 'Сочность' },
  { id: 'sat', name: 'Насыщенность' },
];

export const HSL = [
  { i: 0, id: 'h', name: 'Тон' },
  { i: 1, id: 's', name: 'Насыщенность' },
  { i: 2, id: 'l', name: 'Яркость' },
];

export function emptyAdj() {
  const a = { hsl: BANDS.map(() => [0, 0, 0]) };
  for (const b of BASIC) a[b.id] = 0;
  return a;
}

const num = (v) => (Number.isFinite(+v) ? Math.max(-100, Math.min(100, +v)) : 0);

export function normAdj(a) {
  const out = emptyAdj();
  if (!a || typeof a !== 'object') return out;
  for (const b of BASIC) out[b.id] = num(a[b.id]);
  BANDS.forEach((_, i) => { for (let k = 0; k < 3; k++) out.hsl[i][k] = num(a.hsl?.[i]?.[k]); });
  return out;
}

export const isIdentity = (a) => !a || (BASIC.every((b) => !a[b.id]) && a.hsl.every((t) => t.every((v) => !v)));

/* ---------- WebGL ---------- */
const VS = `attribute vec2 p; varying vec2 v;
void main(){ v = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`;

const FS = `precision highp float;
varying vec2 v;
uniform sampler2D t;
uniform float uExp, uCon, uHi, uSh, uTemp, uTint, uVib, uSat;
uniform float uC0[8], uC1[8];
uniform vec3 uB0[8], uB1[8];

vec3 rgb2hsv(vec3 c){
  vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 hsv2rgb(vec3 c){
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}
float luma(vec3 c){ return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

void main(){
  vec4 px = texture2D(t, v);
  vec3 c = px.rgb;

  // exposure + white balance in linear light
  vec3 l = pow(c, vec3(2.2));
  l *= exp2(uExp * 2.0);
  l *= vec3(1.0 + 0.22 * uTemp, 1.0 - 0.12 * uTint, 1.0 - 0.22 * uTemp);
  c = pow(max(l, 0.0), vec3(1.0 / 2.2));

  // tone: shadows / highlights on luminance, hue-preserving
  float Y = clamp(luma(c), 0.0, 1.0);
  float ws = 6.75 * Y * (1.0 - Y) * (1.0 - Y);
  float wh = 6.75 * Y * Y * (1.0 - Y);
  float Y2 = Y + uSh * 0.32 * ws + uHi * 0.32 * wh;
  c *= Y > 1e-4 ? Y2 / Y : 1.0;

  // contrast around mid grey
  c = (c - 0.5) * (1.0 + 0.6 * uCon) + 0.5;
  c = clamp(c, 0.0, 1.0);

  // color mixer by hue band
  vec3 h = rgb2hsv(c);
  float H = h.x * 360.0;
  vec3 adj = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    float hh = H < uC0[i] ? H + 360.0 : H;
    if (hh >= uC0[i] && hh < uC1[i]) {
      float k = smoothstep(0.0, 1.0, (hh - uC0[i]) / (uC1[i] - uC0[i]));
      adj = mix(uB0[i], uB1[i], k);
    }
  }
  float wsat = smoothstep(0.02, 0.22, h.y);
  h.x = fract(h.x + adj.x * wsat * (30.0 / 360.0) + 1.0);
  h.y *= 1.0 + adj.y * wsat;
  h.z *= 1.0 + adj.z * 0.45 * wsat;

  // global vibrance / saturation
  h.y += uVib * h.y * (1.0 - h.y) * 1.2;
  h.y *= 1.0 + uSat;
  h.y = clamp(h.y, 0.0, 1.0);

  gl_FragColor = vec4(clamp(hsv2rgb(h), 0.0, 1.0), px.a);
}`;

let G = null;
function gl() {
  if (G !== null) return G;
  G = false;
  try {
    const cv = document.createElement('canvas');
    const g = cv.getContext('webgl', { premultipliedAlpha: false, preserveDrawingBuffer: true, antialias: false });
    if (!g) return G;
    const sh = (type, src) => {
      const s = g.createShader(type);
      g.shaderSource(s, src); g.compileShader(s);
      if (!g.getShaderParameter(s, g.COMPILE_STATUS)) throw new Error(g.getShaderInfoLog(s));
      return s;
    };
    const pr = g.createProgram();
    g.attachShader(pr, sh(g.VERTEX_SHADER, VS));
    g.attachShader(pr, sh(g.FRAGMENT_SHADER, FS));
    g.linkProgram(pr);
    if (!g.getProgramParameter(pr, g.LINK_STATUS)) throw new Error(g.getProgramInfoLog(pr));
    g.useProgram(pr);
    const buf = g.createBuffer();
    g.bindBuffer(g.ARRAY_BUFFER, buf);
    g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), g.STATIC_DRAW);
    const loc = g.getAttribLocation(pr, 'p');
    g.enableVertexAttribArray(loc);
    g.vertexAttribPointer(loc, 2, g.FLOAT, false, 0, 0);
    const tex = g.createTexture();
    g.bindTexture(g.TEXTURE_2D, tex);
    for (const [k, val] of [[g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR], [g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE]]) g.texParameteri(g.TEXTURE_2D, k, val);
    g.pixelStorei(g.UNPACK_FLIP_Y_WEBGL, true);
    const u = (n) => g.getUniformLocation(pr, n);
    const C0 = BANDS.map((b) => b.hue);
    const C1 = BANDS.map((b, i) => (i < BANDS.length - 1 ? BANDS[i + 1].hue : 360 + BANDS[0].hue));
    g.uniform1fv(u('uC0'), C0);
    g.uniform1fv(u('uC1'), C1);
    G = { g, cv, u, lastSrc: null };
  } catch (e) {
    console.warn('WebGL adjustments unavailable', e);
    G = false;
  }
  return G;
}

export const gpuAvailable = () => !!gl();

// Renders src with adjustments into `out` (2D canvas, reused when given) and returns it.
export function applyAdjust(src, adj, out) {
  const ctx = gl();
  out ||= document.createElement('canvas');
  if (out.width !== src.width || out.height !== src.height) { out.width = src.width; out.height = src.height; }
  const o = out.getContext('2d');
  if (!ctx) { o.drawImage(src, 0, 0); return out; }
  const { g, cv, u } = ctx;
  const a = normAdj(adj);
  if (cv.width !== src.width || cv.height !== src.height) { cv.width = src.width; cv.height = src.height; }
  g.viewport(0, 0, cv.width, cv.height);
  if (ctx.lastSrc !== src) { g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, src); ctx.lastSrc = src; }
  for (const b of BASIC) g.uniform1f(u('u' + b.id[0].toUpperCase() + b.id.slice(1)), a[b.id] / 100);
  const B0 = [], B1 = [];
  a.hsl.forEach((t, i) => {
    const n = a.hsl[(i + 1) % a.hsl.length];
    B0.push(t[0] / 100, t[1] / 100, t[2] / 100);
    B1.push(n[0] / 100, n[1] / 100, n[2] / 100);
  });
  g.uniform3fv(u('uB0'), B0);
  g.uniform3fv(u('uB1'), B1);
  g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  o.clearRect(0, 0, out.width, out.height);
  o.drawImage(cv, 0, 0);
  return out;
}

// Forget the uploaded texture (call when a source canvas is mutated in place).
export function forgetSource() { if (G) G.lastSrc = null; }

/* ---------- color clusters of a photo ---------- */
// Share of the photo's colorful pixels per hue band and their average color.
export function analyzeBands(img) {
  const c = document.createElement('canvas');
  const s = Math.min(1, 96 / Math.max(img.width, img.height));
  c.width = Math.max(1, Math.round(img.width * s)); c.height = Math.max(1, Math.round(img.height * s));
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(img, 0, 0, c.width, c.height);
  const p = x.getImageData(0, 0, c.width, c.height).data;
  const acc = BANDS.map(() => ({ w: 0, r: 0, g: 0, b: 0 }));
  const n = p.length / 4;
  const hues = BANDS.map((b) => b.hue).concat(360 + BANDS[0].hue);
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i] / 255, g = p[i + 1] / 255, b = p[i + 2] / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
    const sat = mx ? d / mx : 0;
    if (sat < 0.12 || mx < 0.1) continue;
    let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h = (h * 60 + 360) % 360;
    let j = hues.length - 2;
    for (let k = 0; k < hues.length - 1; k++) if (h >= hues[k] && h < hues[k + 1]) { j = k; break; }
    const t = (h - hues[j]) / (hues[j + 1] - hues[j]);
    const wt = sat;
    for (const [bi, f] of [[j, 1 - t], [(j + 1) % BANDS.length, t]]) {
      const a = acc[bi], w = wt * f;
      a.w += w; a.r += p[i] * w; a.g += p[i + 1] * w; a.b += p[i + 2] * w;
    }
  }
  return acc.map((a) => ({
    share: a.w / n,
    color: a.w ? `rgb(${Math.round(a.r / a.w)},${Math.round(a.g / a.w)},${Math.round(a.b / a.w)})` : null,
  }));
}
