import { LAYOUTS, COUNTS, mosaic, scatter, rng } from './layouts.js';
import { FILTERS, applyFilter } from './filters.js';
import { BANDS, BASIC, HSL, emptyAdj, normAdj, isIdentity, applyAdjust, analyzeBands, gpuAvailable } from './adjust.js';
import { STATE_KEYS, newId, saveLocal, loadLocal, toProjectFile, fromProjectFile } from './session.js';

const FORMATS = {
  '1:1': { w: 1080, h: 1080, label: '1:1', sub: 'Пост' },
  '4:5': { w: 1080, h: 1350, label: '4:5', sub: 'Пост' },
  '3:4': { w: 1080, h: 1440, label: '3:4', sub: 'Пост' },
  '2:3': { w: 1080, h: 1620, label: '2:3', sub: 'Фото' },
  '9:16': { w: 1080, h: 1920, label: '9:16', sub: 'Сторис' },
  c2: { w: 2160, h: 1350, label: '2 × 4:5', sub: 'Карусель', slides: 2 },
  c3: { w: 3240, h: 1350, label: '3 × 4:5', sub: 'Карусель', slides: 3 },
};
const BGS = ['#ffffff', '#f3eee4', '#111111', '#27324d', '#f4d3cf', '#d6e4d0', '#ffd84d', '#ff6a3d', 'blur'];

const $ = (s) => document.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const canvas = $('#c');
const ctx = canvas.getContext('2d');
const stage = $('#stage');

const S = {
  photos: [], // {base, thumb, tiny, thumbUrl, cache}
  order: [], // cell -> photo index (-1 = empty)
  crops: [], // cell -> {z, ox, oy}
  mode: 'grid',
  layout: LAYOUTS.findIndex((l) => l.length === 4),
  mosaic: [],
  scrap: [],
  z: [],
  genCount: 6,
  seed: 7,
  format: '4:5',
  gap: 12, pad: 12, radius: 0, grain: 0,
  bg: '#ffffff',
  filter: 'none',
  filterAmt: 100,
  adjust: {}, // photo id -> per-photo color adjustments
  showOriginal: false,
  countFilter: 4,
  sel: -1,
  swapping: false,
  tab: 'layout',
};

const DEFAULTS = JSON.parse(JSON.stringify(S));

const fmt = () => FORMATS[S.format];
const aspect = () => fmt().w / fmt().h;

/* ---------- geometry ---------- */
function cellCount() {
  return S.mode === 'grid' ? LAYOUTS[S.layout].length : S.mode === 'mosaic' ? S.mosaic.length : S.scrap.length;
}

function computeCells() {
  const { w: EW, h: EH } = fmt();
  if (S.mode === 'scrap') {
    const side = S.gap * 1.3;
    const frame = side > 0 ? { side, bottom: side * 3.4 } : null;
    return S.scrap.map((c) => {
      const pw = c.s * EW;
      return { cx: c.cx * EW, cy: c.cy * EH, w: pw, h: pw, rot: c.rot, frame };
    });
  }
  const rects = S.mode === 'grid' ? LAYOUTS[S.layout] : S.mosaic;
  const p = S.pad, g = S.gap, uw = EW - 2 * p, uh = EH - 2 * p, e = 1e-6;
  return rects.map(([x, y, w, h]) => {
    let x0 = p + x * uw, x1 = p + (x + w) * uw, y0 = p + y * uh, y1 = p + (y + h) * uh;
    if (x > e) x0 += g / 2;
    if (x + w < 1 - e) x1 -= g / 2;
    if (y > e) y0 += g / 2;
    if (y + h < 1 - e) y1 -= g / 2;
    return { cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0), rot: 0, frame: null };
  });
}

const crop = (i) => (S.crops[i] ||= { z: 1, ox: 0, oy: 0 });

function normalizeOrder() {
  const n = S.photos.length, cells = cellCount();
  const seen = new Set();
  const o = S.order.map((v) => (v >= 0 && v < n && !seen.has(v) ? (seen.add(v), v) : -1));
  for (let p = 0; p < n; p++) if (!seen.has(p)) o.push(p);
  // pull hidden photos (beyond visible cells) into visible holes
  for (let i = 0; i < Math.min(cells, o.length); i++) {
    if (o[i] !== -1) continue;
    const j = o.findIndex((v, k) => k >= cells && v >= 0);
    if (j < 0) break;
    o[i] = o[j]; o[j] = -1;
  }
  while (o.length > cells && o[o.length - 1] === -1) o.pop();
  while (o.length < cells) o.push(-1);
  S.order = o;
  if (S.mode === 'scrap') {
    S.z = S.z.filter((i) => i < cells);
    for (let i = 0; i < cells; i++) if (!S.z.includes(i)) S.z.push(i);
  }
}

/* ---------- drawing ---------- */
function rr(c, x, y, w, h, r) {
  r = Math.max(0, Math.min(r, w / 2, h / 2));
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

// base -> per-photo adjustments (GPU) -> global filter
function getAdjusted(ph) {
  const a = S.adjust[ph.id];
  if (!a || isIdentity(a)) {
    if (ph.adjKey) { ph.adjKey = ''; ph.cache = {}; }
    return ph.base;
  }
  const key = JSON.stringify(a);
  if (ph.adjKey !== key) {
    ph.adj = applyAdjust(ph.base, a, ph.adj); ph.adjKey = key; ph.cache = {};
    mips.delete(ph.adj); // canvas is reused and redrawn in place
  }
  return ph.adj;
}

function getImg(ph) {
  const src = getAdjusted(ph);
  if (S.filter === 'none') return src;
  return (ph.cache[S.filter] ||= applyFilter(src, S.filter));
}

// Halve repeatedly so each drawImage step scales by ≥0.5. A single big downscale in
// Safari/WebKit samples bilinearly without mipmaps and gives jagged, mushy results.
function stepDown(src, tw, th) {
  let cur = src, w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
  while (w / 2 >= tw && h / 2 >= th) {
    w = Math.max(1, Math.round(w / 2)); h = Math.max(1, Math.round(h / 2));
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const x = c.getContext('2d');
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(cur, 0, 0, w, h);
    cur = c;
  }
  return cur;
}

// mip chains per source image; images mutated in place (ph.adj) are invalidated via mips.delete
const mips = new WeakMap();
function mipFor(img, need) {
  if (need >= 0.5) return img;
  let chain = mips.get(img);
  if (!chain) mips.set(img, (chain = [img]));
  let lvl = chain[0];
  for (let i = 1; ; i++) {
    if (!chain[i]) {
      const p = chain[i - 1];
      if (p.width < 4 || p.height < 4) return p;
      chain[i] = stepDown(p, p.width / 2, p.height / 2);
    }
    if (chain[i].width < img.width * need) return lvl;
    lvl = chain[i];
  }
}

function drawCover(c, img, x, y, w, h, cr) {
  const iw = img.width, ih = img.height;
  const s = Math.max(w / iw, h / ih) * cr.z;
  const dw = iw * s, dh = ih * s;
  const t = c.getTransform();
  const src = mipFor(img, s * Math.hypot(t.a, t.b));
  c.drawImage(src, x - (dw - w) * (0.5 + cr.ox), y - (dh - h) * (0.5 + cr.oy), dw, dh);
}

let noiseTile = null;
const patterns = new WeakMap();
function grainPattern(c) {
  if (!noiseTile) {
    noiseTile = document.createElement('canvas');
    noiseTile.width = noiseTile.height = 192;
    const x = noiseTile.getContext('2d');
    const d = x.createImageData(192, 192);
    const r = rng(42);
    for (let i = 0; i < d.data.length; i += 4) {
      const v = (r() * 255) | 0;
      d.data[i] = d.data[i + 1] = d.data[i + 2] = v; d.data[i + 3] = 255;
    }
    x.putImageData(d, 0, 0);
  }
  if (!patterns.has(c)) patterns.set(c, c.createPattern(noiseTile, 'repeat'));
  return patterns.get(c);
}

function drawBackground(c, EW, EH) {
  if (S.bg === 'blur') {
    c.fillStyle = '#222'; c.fillRect(0, 0, EW, EH);
    const pi = S.order.find((v) => v >= 0);
    const ph = S.photos[pi];
    if (ph) {
      c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
      drawCover(c, ph.tiny, 0, 0, EW, EH, { z: 1.15, ox: 0, oy: 0 });
      c.fillStyle = 'rgba(0,0,0,.12)'; c.fillRect(0, 0, EW, EH);
    }
  } else {
    c.fillStyle = S.bg; c.fillRect(0, 0, EW, EH);
  }
}

function drawCell(c, cell, i, preview, k) {
  const pi = S.order[i];
  const ph = pi >= 0 ? S.photos[pi] : null;
  const { w, h } = cell;
  c.save();
  c.translate(cell.cx, cell.cy);
  if (cell.rot) c.rotate(cell.rot);
  let r = S.radius;
  if (S.mode === 'scrap') {
    c.save();
    c.shadowColor = 'rgba(0,0,0,.3)';
    c.shadowBlur = 30 * k; c.shadowOffsetY = 10 * k;
    c.fillStyle = cell.frame ? '#fbfaf6' : '#888';
    if (cell.frame) {
      const f = cell.frame;
      rr(c, -w / 2 - f.side, -h / 2 - f.side, w + 2 * f.side, h + f.side + f.bottom, r * 0.6);
      r = Math.max(0, r * 0.6 - f.side);
    } else rr(c, -w / 2, -h / 2, w, h, r);
    c.fill();
    c.restore();
  }
  rr(c, -w / 2, -h / 2, w, h, r);
  c.clip();
  if (ph) {
    const amt = S.showOriginal ? 0 : S.filter === 'none' ? 1 : S.filterAmt / 100;
    if (amt < 1) drawCover(c, S.showOriginal ? ph.base : getAdjusted(ph), -w / 2, -h / 2, w, h, crop(i));
    if (amt > 0) {
      c.globalAlpha = amt;
      drawCover(c, getImg(ph), -w / 2, -h / 2, w, h, crop(i));
      c.globalAlpha = 1;
    }
  } else {
    c.fillStyle = preview ? 'rgba(128,128,140,.35)' : 'rgba(128,128,128,.18)';
    c.fillRect(-w / 2, -h / 2, w, h);
    if (preview) {
      const s = Math.min(w, h) * 0.12;
      c.strokeStyle = 'rgba(255,255,255,.75)'; c.lineWidth = Math.max(2 / k, s * 0.12); c.lineCap = 'round';
      c.beginPath(); c.moveTo(-s, 0); c.lineTo(s, 0); c.moveTo(0, -s); c.lineTo(0, s); c.stroke();
    }
  }
  c.restore();
}

function render(c, W, H, preview) {
  const { w: EW, h: EH, slides } = fmt();
  const k = W / EW;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.clearRect(0, 0, W, H);
  c.setTransform(k, 0, 0, k, 0, 0);
  c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high';
  drawBackground(c, EW, EH);
  const cells = computeCells();
  const idxs = S.mode === 'scrap' ? S.z : cells.map((_, i) => i);
  for (const i of idxs) if (cells[i]) drawCell(c, cells[i], i, preview, k);

  if (S.grain > 0) {
    c.save();
    c.globalAlpha = (S.grain / 100) * 0.45;
    c.globalCompositeOperation = 'overlay';
    c.fillStyle = grainPattern(c);
    c.fillRect(0, 0, EW, EH);
    c.restore();
  }

  if (!preview) return;
  if (slides) {
    c.save();
    c.setLineDash([14 / k, 10 / k]);
    c.lineWidth = 2 / k;
    for (let s = 1; s < slides; s++) {
      const x = (EW / slides) * s;
      c.strokeStyle = 'rgba(0,0,0,.5)'; c.beginPath(); c.moveTo(x + 1 / k, 0); c.lineTo(x + 1 / k, EH); c.stroke();
      c.strokeStyle = 'rgba(255,255,255,.9)'; c.beginPath(); c.moveTo(x, 0); c.lineTo(x, EH); c.stroke();
    }
    c.restore();
  }
  const sc = cells[S.sel];
  if (sc) {
    c.save();
    c.translate(sc.cx, sc.cy);
    if (sc.rot) c.rotate(sc.rot);
    c.strokeStyle = S.swapping ? '#ffffff' : '#3b8fe8';
    c.lineWidth = 3 / k;
    if (S.swapping) c.setLineDash([10 / k, 7 / k]);
    rr(c, -sc.w / 2 + 1.5 / k, -sc.h / 2 + 1.5 / k, sc.w - 3 / k, sc.h - 3 / k, S.mode === 'scrap' && sc.frame ? 0 : S.radius);
    c.stroke();
    c.restore();
  }
}

let raf = 0;
function draw() {
  scheduleSave();
  if (raf) return;
  raf = requestAnimationFrame(() => { raf = 0; render(ctx, canvas.width, canvas.height, true); });
}

function fit() {
  const r = stage.getBoundingClientRect();
  const pad = r.width < 500 ? 14 : 28;
  const { w, h } = fmt();
  const s = Math.min((r.width - pad * 2) / w, (r.height - pad * 2) / h);
  const cw = Math.max(10, Math.floor(w * s)), ch = Math.max(10, Math.floor(h * s));
  canvas.style.width = cw + 'px';
  canvas.style.height = ch + 'px';
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  canvas.width = Math.round(cw * dpr);
  canvas.height = Math.round(ch * dpr);
  render(ctx, canvas.width, canvas.height, true);
}
new ResizeObserver(fit).observe(stage);

/* ---------- photos ---------- */
// working-copy size: enough for a full-bleed cell in the 2× export, small enough for iPhone memory
const MAX_SIDE = 2560;
function makePhoto(src, id = newId()) {
  const sw = src.naturalWidth || src.width, sh = src.naturalHeight || src.height;
  // each size is made from the previous one, stepping down by halves
  const mk = (from, max) => {
    const s = Math.min(1, max / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * s)); c.height = Math.max(1, Math.round(sh * s));
    const x = c.getContext('2d');
    x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.drawImage(stepDown(from, c.width, c.height), 0, 0, c.width, c.height);
    return c;
  };
  const base = mk(src, MAX_SIDE);
  const thumb = mk(base, 200);
  return { id, base, thumb, tiny: mk(thumb, 28), thumbUrl: thumb.toDataURL('image/jpeg', 0.85), cache: {} };
}

function loadImg(file) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file);
    const im = new Image();
    im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(url), 1000); };
    im.onerror = () => { URL.revokeObjectURL(url); rej(new Error('decode')); };
    im.src = url;
  });
}

let pendingCell = -1, pendingReplace = -1;

async function addFiles(files) {
  files = [...files];
  if (!files.length) return;
  toast('Загружаю…', 0);
  const added = [];
  for (const f of files) {
    try {
      const im = await loadImg(f);
      S.photos.push(makePhoto(im));
      added.push(S.photos.length - 1);
    } catch { /* skip unreadable */ }
  }
  toast(added.length ? '' : 'Не получилось открыть фото');
  placeNew(added);
}

function placeNew(added) {
  if (!added.length) return;
  const viaCell = pendingCell >= 0;
  const wasEmpty = S.photos.length === added.length;
  const n = S.photos.length;

  if (!viaCell) {
    if (S.mode === 'grid' && (wasEmpty || n > cellCount())) {
      const li = LAYOUTS.findIndex((l) => l.length === n);
      const fallback = LAYOUTS.findIndex((l) => l.length >= n);
      const pick = li >= 0 ? li : fallback;
      if (pick >= 0 && pick !== S.layout) { S.layout = pick; S.crops = []; }
      S.countFilter = LAYOUTS[S.layout].length;
    } else if (S.mode !== 'grid' && (wasEmpty || n > cellCount())) {
      S.genCount = clamp(n, 1, 16);
      regen(false);
    }
  }
  // fill: requested cell first, then other holes
  const holes = [];
  if (viaCell) holes.push(pendingCell);
  for (let i = 0; i < cellCount(); i++) if ((S.order[i] ?? -1) < 0 && i !== pendingCell) holes.push(i);
  const o = S.order.slice();
  for (const p of added) {
    const h = holes.shift();
    if (h !== undefined) o[h] = p; else o.push(p);
  }
  S.order = o;
  pendingCell = -1;
  normalizeOrder();
  ui(); draw();
}

function demo() {
  const specs = [
    [1200, 1500, 18], [1100, 1400, 200], [1400, 1000, 275], [1000, 1300, 150], [1300, 1300, 38], [1000, 1500, 330],
  ];
  specs.forEach(([w, h, hue], n) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const x = c.getContext('2d');
    const r = rng(n * 97 + 3);
    const g = x.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, `hsl(${hue} 70% 72%)`);
    g.addColorStop(1, `hsl(${hue + 35} 65% 45%)`);
    x.fillStyle = g; x.fillRect(0, 0, w, h);
    x.fillStyle = `hsl(${hue + 20} 90% 92% / .9)`;
    x.beginPath(); x.arc(w * (0.25 + r() * 0.5), h * (0.25 + r() * 0.15), Math.min(w, h) * 0.13, 0, Math.PI * 2); x.fill();
    for (let layer = 0; layer < 3; layer++) {
      x.fillStyle = `hsl(${hue + 40 + layer * 12} 45% ${38 - layer * 11}%)`;
      x.beginPath();
      const base = h * (0.55 + layer * 0.13);
      x.moveTo(0, h);
      x.lineTo(0, base);
      for (let px = 0; px <= w; px += w / 8) x.lineTo(px, base - r() * h * 0.18);
      x.lineTo(w, h);
      x.fill();
    }
    S.photos.push(makePhoto(c));
  });
  placeNew(S.photos.map((_, i) => i).slice(-specs.length));
}

function removePhoto(pi) {
  delete S.adjust[S.photos[pi].id];
  S.photos.splice(pi, 1);
  S.order = S.order.map((v) => (v === pi ? -1 : v > pi ? v - 1 : v));
  normalizeOrder();
}

/* ---------- modes / generators ---------- */
function regen(newSeed = true) {
  if (newSeed) S.seed = (Math.random() * 1e9) | 0;
  const n = S.genCount;
  if (S.mode === 'mosaic') S.mosaic = mosaic(n, aspect(), S.seed);
  if (S.mode === 'scrap') { S.scrap = scatter(n, aspect(), S.seed); S.z = S.scrap.map((_, i) => i); }
  S.crops = [];
  S.sel = -1;
  normalizeOrder();
}

function setMode(m) {
  if (S.mode === m) return;
  S.mode = m;
  S.sel = -1; S.swapping = false; S.crops = [];
  if (m !== 'grid') {
    S.genCount = clamp(S.photos.length || 6, 1, 16);
    regen(false);
  }
  normalizeOrder();
  ui(); draw();
}

/* ---------- interaction ---------- */
function toExport(e) {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) * fmt().w) / r.width, y: ((e.clientY - r.top) * fmt().h) / r.height };
}

function hitTest(p) {
  const cells = computeCells();
  const idxs = S.mode === 'scrap' ? [...S.z].reverse() : cells.map((_, i) => i);
  for (const i of idxs) {
    const c = cells[i];
    if (!c) continue;
    let dx = p.x - c.cx, dy = p.y - c.cy;
    if (c.rot) {
      const co = Math.cos(-c.rot), si = Math.sin(-c.rot);
      [dx, dy] = [dx * co - dy * si, dx * si + dy * co];
    }
    const f = c.frame || { side: 0, bottom: 0 };
    if (dx >= -c.w / 2 - f.side && dx <= c.w / 2 + f.side && dy >= -c.h / 2 - f.side && dy <= c.h / 2 + f.bottom) return i;
  }
  return -1;
}

function panCell(i, dx, dy) {
  const cell = computeCells()[i];
  const pi = S.order[i];
  if (!cell || pi < 0) return;
  const img = getImg(S.photos[pi]);
  const cr = crop(i);
  const s = Math.max(cell.w / img.width, cell.h / img.height) * cr.z;
  const ovx = img.width * s - cell.w, ovy = img.height * s - cell.h;
  if (ovx > 0.5) cr.ox = clamp(cr.ox - dx / ovx, -0.5, 0.5);
  if (ovy > 0.5) cr.oy = clamp(cr.oy - dy / ovy, -0.5, 0.5);
}

function bringFront(i) {
  if (S.mode !== 'scrap') return;
  S.z = S.z.filter((v) => v !== i).concat(i);
}

const ptrs = new Map();
let gest = null;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const ang = (a, b) => Math.atan2(b.y - a.y, b.x - a.x);
const mid = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

canvas.addEventListener('pointerdown', (e) => {
  canvas.setPointerCapture(e.pointerId);
  const p = toExport(e);
  ptrs.set(e.pointerId, p);
  if (ptrs.size === 1) {
    const hit = hitTest(p);
    gest = { type: 'one', start: p, last: p, hit, moved: false, wasSel: hit >= 0 && hit === S.sel };
    if (hit >= 0 && !S.swapping && S.order[hit] >= 0) {
      bringFront(hit);
      if (S.sel !== hit) { S.sel = hit; ui(); }
      draw();
    }
  } else if (ptrs.size === 2) {
    const [a, b] = [...ptrs.values()];
    const i = gest && gest.hit >= 0 ? gest.hit : S.sel;
    if (i < 0 || S.order[i] < 0) { gest = { type: 'none' }; return; }
    const card = S.scrap[i];
    gest = {
      type: 'pinch', i, d0: dist(a, b), a0: ang(a, b), m0: mid(a, b),
      z0: crop(i).z, s0: card?.s, r0: card?.rot, c0: card ? { cx: card.cx, cy: card.cy } : null,
    };
  }
});

canvas.addEventListener('pointermove', (e) => {
  if (!ptrs.has(e.pointerId) || !gest) return;
  const p = toExport(e);
  ptrs.set(e.pointerId, p);
  if (gest.type === 'one') {
    const dx = p.x - gest.last.x, dy = p.y - gest.last.y;
    if (!gest.moved && dist(p, gest.start) > fmt().w * 0.012) gest.moved = true;
    gest.last = p;
    if (!gest.moved || gest.hit < 0 || S.swapping || S.order[gest.hit] < 0) return;
    if (S.mode === 'scrap') {
      const c = S.scrap[gest.hit];
      c.cx += dx / fmt().w; c.cy += dy / fmt().h;
    } else panCell(gest.hit, dx, dy);
    draw();
  } else if (gest.type === 'pinch' && ptrs.size >= 2) {
    const [a, b] = [...ptrs.values()];
    const ratio = dist(a, b) / gest.d0;
    if (S.mode === 'scrap') {
      const c = S.scrap[gest.i];
      const m = mid(a, b);
      c.s = clamp(gest.s0 * ratio, 0.06, 1.3);
      c.rot = gest.r0 + (ang(a, b) - gest.a0);
      c.cx = gest.c0.cx + (m.x - gest.m0.x) / fmt().w;
      c.cy = gest.c0.cy + (m.y - gest.m0.y) / fmt().h;
    } else {
      crop(gest.i).z = clamp(gest.z0 * ratio, 1, 4);
      panCell(gest.i, 0, 0);
      syncZoom();
    }
    draw();
  }
});

function endPointer(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (gest?.type === 'one' && !gest.moved && e.type === 'pointerup') onTap(gest.hit, gest.wasSel);
  if (ptrs.size === 1 && gest?.type === 'pinch') {
    const p = [...ptrs.values()][0];
    gest = { type: 'one', start: p, last: p, hit: gest.i, moved: true };
  } else if (ptrs.size === 0) gest = null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const i = hitTest(toExport(e));
  if (i < 0 || S.order[i] < 0) return;
  S.sel = i;
  if (S.mode === 'scrap') S.scrap[i].s = clamp(S.scrap[i].s * Math.exp(-e.deltaY * 0.0015), 0.06, 1.3);
  else { crop(i).z = clamp(crop(i).z * Math.exp(-e.deltaY * 0.0015), 1, 4); panCell(i, 0, 0); }
  ui(); draw();
}, { passive: false });

function deselect() {
  if (S.sel < 0 && !S.swapping) return;
  S.sel = -1;
  if (S.swapping) { S.swapping = false; toast(''); }
  ui(); draw();
}

function onTap(hit, wasSel = false) {
  if (S.swapping) {
    if (hit >= 0 && hit !== S.sel) {
      const a = S.sel, b = hit;
      [S.order[a], S.order[b]] = [S.order[b], S.order[a]];
      [S.crops[a], S.crops[b]] = [S.crops[b], S.crops[a]];
      S.sel = S.order[b] >= 0 ? b : -1;
    }
    S.swapping = false;
    toast('');
    ui(); draw();
    return;
  }
  // tap on empty space or on the already selected photo clears the selection
  if (hit < 0 || (wasSel && S.order[hit] >= 0)) { deselect(); return; }
  if (S.order[hit] < 0) {
    pendingCell = hit;
    $('#fileMany').click();
    return;
  }
  S.sel = hit;
  setTab('photo');
  ui(); draw();
}

/* ---------- UI ---------- */
let toastTimer = 0;
function toast(msg, ms = 1800) {
  const t = $('#toast');
  clearTimeout(toastTimer);
  if (!msg) { t.classList.remove('on'); return; }
  t.textContent = msg;
  t.classList.add('on');
  if (ms) toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

function setTab(tab) {
  S.tab = tab;
  if (tab === 'adjust' && !selPhoto()) {
    const first = S.order.findIndex((v, i) => v >= 0 && i < cellCount());
    if (first >= 0) { S.sel = first; S.swapping = false; buildPhotoPane(); buildAdjustPane(); draw(); }
  }
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === tab));
  document.querySelectorAll('.pane').forEach((p) => p.classList.toggle('on', p.dataset.pane === tab));
  if (tab === 'filter') buildFilters();
}

function layoutThumb(rects, active) {
  const b = el('button', 'lthumb' + (active ? ' on' : ''));
  const H = 58;
  const W = Math.round(Math.min(120, H * aspect()));
  b.style.width = W + 'px'; b.style.height = H + 'px';
  for (const [x, y, w, h] of rects) {
    const i = el('i');
    i.style.cssText = `left:${x * 100}%;top:${y * 100}%;width:${w * 100}%;height:${h * 100}%`;
    b.append(i);
  }
  return b;
}

function buildLayoutPane() {
  document.querySelectorAll('#modeSeg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === S.mode));
  $('#gridOpts').style.display = S.mode === 'grid' ? '' : 'none';
  $('#genOpts').style.display = S.mode === 'grid' ? 'none' : '';
  $('#cellCount').textContent = S.genCount;

  if (S.mode !== 'grid') return;
  const chips = $('#countChips');
  chips.innerHTML = '';
  for (const c of ['all', ...COUNTS]) {
    const b = el('button', S.countFilter === c ? 'on' : '', c === 'all' ? 'Все' : c);
    b.onclick = () => { S.countFilter = c; buildLayoutPane(); };
    chips.append(b);
  }
  const list = $('#layoutList');
  list.innerHTML = '';
  LAYOUTS.forEach((rects, li) => {
    if (S.countFilter !== 'all' && rects.length !== S.countFilter) return;
    const b = layoutThumb(rects, li === S.layout);
    b.onclick = () => {
      S.layout = li; S.crops = []; S.sel = -1; S.swapping = false;
      normalizeOrder(); ui(); draw();
    };
    list.append(b);
  });
  list.querySelector('.on')?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
}

function buildFormatPane() {
  const list = $('#formatList');
  list.innerHTML = '';
  for (const [id, f] of Object.entries(FORMATS)) {
    const b = el('button', 'fcard' + (S.format === id ? ' on' : ''));
    const sh = el('div', 'shape');
    const s = f.slides ? 66 / f.w : Math.min(46 / f.w, 46 / f.h);
    sh.style.width = Math.round(f.w * s) + 'px';
    sh.style.height = Math.round(f.h * s) + 'px';
    b.append(sh, el('b', '', f.label), el('small', '', f.sub));
    b.onclick = () => {
      if (S.format === id) return;
      S.format = id;
      if (S.mode !== 'grid') regen(false);
      ui(); fit();
    };
    list.append(b);
  }
  const f = fmt();
  $('#formatNote').textContent = f.slides
    ? `Бесшовная карусель: сохранится ${f.slides} кадра 4:5, листаются как одна панорама.`
    : `${f.w * EXPORT_SCALE}×${f.h * EXPORT_SCALE} px — Instagram сам аккуратно уменьшит до ${f.w}×${f.h}.`;
}

function buildStylePane() {
  for (const id of ['gap', 'pad', 'radius', 'grain']) {
    $('#' + id).value = S[id];
    $('#' + id + 'V').textContent = S[id];
  }
  $('#pad').closest('.slider').style.display = S.mode === 'scrap' ? 'none' : '';
  $('#gap').previousElementSibling.textContent = S.mode === 'scrap' ? 'Рамка' : 'Отступ';
  const list = $('#bgList');
  list.innerHTML = '';
  for (const c of BGS) {
    const b = el('button', 'sw' + (S.bg === c ? ' on' : ''));
    if (c === 'blur') {
      b.textContent = '◐';
      b.title = 'Размытое фото';
      b.style.background = 'linear-gradient(135deg,#7b6cf6,#f39fb5,#ffd27a)';
      b.style.color = '#fff';
    } else b.style.background = c;
    b.onclick = () => { S.bg = c; buildStylePane(); draw(); };
    list.append(b);
  }
  const custom = el('label', 'sw' + (!BGS.includes(S.bg) ? ' on' : ''));
  custom.style.background = !BGS.includes(S.bg) ? S.bg : 'conic-gradient(red,yellow,lime,cyan,blue,magenta,red)';
  const inp = el('input');
  inp.type = 'color';
  inp.value = S.bg.startsWith('#') ? S.bg : '#ffffff';
  inp.oninput = () => { S.bg = inp.value; custom.style.background = inp.value; draw(); };
  inp.onchange = () => buildStylePane();
  custom.append(inp);
  list.append(custom);
}

let sampleThumb = null;
function buildFilters() {
  const list = $('#filterList');
  list.innerHTML = '';
  const pi = S.order.find((v) => v >= 0);
  let src = pi != null && pi >= 0 ? S.photos[pi].thumb : null;
  if (!src) {
    if (!sampleThumb) {
      sampleThumb = document.createElement('canvas');
      sampleThumb.width = 140; sampleThumb.height = 176;
      const x = sampleThumb.getContext('2d');
      const g = x.createLinearGradient(0, 0, 140, 176);
      g.addColorStop(0, '#f6b26b'); g.addColorStop(0.5, '#e06c75'); g.addColorStop(1, '#4a6fa5');
      x.fillStyle = g; x.fillRect(0, 0, 140, 176);
    }
    src = sampleThumb;
  }
  for (const f of FILTERS) {
    const b = el('button', 'filt' + (S.filter === f.id ? ' on' : ''));
    const c = applyFilter(src, f.id);
    b.append(c, document.createTextNode(f.name));
    b.onclick = () => setFilter(f.id);
    list.append(b);
  }
  syncFilterAmt();
}

function syncFilterAmt() {
  $('#filterAmt').value = S.filterAmt;
  $('#filterAmtV').textContent = S.filterAmt;
  $('#filterAmt').closest('.slider').classList.toggle('off', S.filter === 'none');
}

function setFilter(id) {
  if (S.filter === id) return;
  S.filter = id;
  document.querySelectorAll('.filt').forEach((b, i) => b.classList.toggle('on', FILTERS[i].id === id));
  syncFilterAmt();
  for (const ph of S.photos) for (const k in ph.cache) if (k !== id) delete ph.cache[k];
  if (id !== 'none' && S.photos.length) {
    toast('Применяю фильтр…', 0);
    setTimeout(() => { S.photos.forEach(getImg); toast(''); draw(); }, 30);
  } else draw();
}

function syncZoom() {
  if (S.sel < 0) return;
  const z = S.mode === 'scrap' ? S.scrap[S.sel]?.s / 0.3 : crop(S.sel).z;
  $('#zoom').value = Math.round(clamp(z, 1, 4) * 100);
  $('#zoomV').textContent = Math.round(z * 100) + '%';
}

function buildPhotoPane() {
  const has = S.sel >= 0 && S.order[S.sel] >= 0;
  $('#photoSel').style.display = has ? '' : 'none';
  $('#photoAll').style.display = has ? 'none' : '';
  $('#zoom').closest('.slider').style.display = S.mode === 'scrap' ? 'none' : '';
  if (has) { syncZoom(); return; }
  const list = $('#photoList');
  list.innerHTML = '';
  S.photos.forEach((ph, pi) => {
    const img = el('img', 'pthumb');
    img.src = ph.thumbUrl;
    const cell = S.order.indexOf(pi);
    if (cell < 0 || cell >= cellCount()) img.style.opacity = 0.35;
    img.onclick = () => { if (cell >= 0 && cell < cellCount()) { S.sel = cell; ui(); draw(); } };
    list.append(img);
  });
  const add = el('button', 'padd', '+');
  add.onclick = () => $('#fileMany').click();
  list.append(add);
}

function ui() {
  $('#empty').classList.toggle('hidden', S.photos.length > 0);
  buildLayoutPane();
  buildFormatPane();
  buildStylePane();
  buildPhotoPane();
  if (S.tab === 'filter') buildFilters();
  buildAdjustPane();
}

/* ---------- color adjustments (per photo) ---------- */
const selPhoto = () => (S.sel >= 0 && S.order[S.sel] >= 0 ? S.photos[S.order[S.sel]] : null);
let adjSec = 'basic', adjBand = 0, adjFor = null;
const signed = (v) => (v > 0 ? '+' + v : String(v));

function adjOf(ph) { return (S.adjust[ph.id] ||= emptyAdj()); }

function sliderRow(id, name) {
  const lab = el('label', 'slider bi');
  const inp = el('input');
  inp.type = 'range'; inp.min = -100; inp.max = 100; inp.step = 1; inp.id = 'adj-' + id;
  lab.append(el('span', '', name), inp, el('b', '', '0'));
  lab.querySelector('span').title = 'Двойное нажатие — сброс';
  return lab;
}

function buildAdjustUI() {
  const basic = $('#adjBasic');
  for (const b of BASIC) {
    const row = sliderRow(b.id, b.name);
    const inp = row.querySelector('input');
    const set = (v) => {
      const ph = selPhoto(); if (!ph) return;
      adjOf(ph)[b.id] = v; inp.value = v; row.querySelector('b').textContent = signed(v); draw();
    };
    inp.addEventListener('input', () => set(+inp.value));
    row.addEventListener('dblclick', (e) => { e.preventDefault(); set(0); });
    basic.append(row);
  }
  const hsl = $('#adjHslSliders');
  for (const k of HSL) {
    const row = sliderRow(k.id, k.name);
    const inp = row.querySelector('input');
    const set = (v) => {
      const ph = selPhoto(); if (!ph) return;
      adjOf(ph).hsl[adjBand][k.i] = v; inp.value = v; row.querySelector('b').textContent = signed(v);
      markBands(); draw();
    };
    inp.addEventListener('input', () => set(+inp.value));
    row.addEventListener('dblclick', (e) => { e.preventDefault(); set(0); });
    hsl.append(row);
  }
  document.querySelectorAll('#adjSeg button').forEach((b) => (b.onclick = () => { adjSec = b.dataset.sec; buildAdjustPane(); }));
  const cmp = $('#adjCompare');
  const on = (v) => () => { if (S.showOriginal !== v) { S.showOriginal = v; cmp.classList.toggle('down', v); draw(); } };
  cmp.addEventListener('pointerdown', on(true));
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) cmp.addEventListener(ev, on(false));
  cmp.addEventListener('contextmenu', (e) => e.preventDefault());
  $('#adjAll').onclick = () => {
    const ph = selPhoto(); if (!ph) return;
    const a = JSON.stringify(adjOf(ph));
    for (const p of S.photos) S.adjust[p.id] = JSON.parse(a);
    toast('Применено ко всем фото'); draw();
  };
  $('#adjReset').onclick = () => {
    const ph = selPhoto(); if (!ph) return;
    if (adjSec === 'hsl') adjOf(ph).hsl = BANDS.map(() => [0, 0, 0]);
    else { const h = adjOf(ph).hsl; S.adjust[ph.id] = { ...emptyAdj(), hsl: h }; }
    buildAdjustPane(); draw();
  };
}

function markBands() {
  const ph = selPhoto(); if (!ph) return;
  const a = S.adjust[ph.id];
  document.querySelectorAll('#bandList .band').forEach((b, i) => b.classList.toggle('edited', !!a && a.hsl[i].some((v) => v)));
}

function buildAdjustPane() {
  const ph = selPhoto();
  const gpu = gpuAvailable();
  $('#adjHint').textContent = !gpu ? 'Цветокоррекция не поддерживается в этом браузере.' : 'Коснись фото на коллаже, чтобы настроить его цвет.';
  $('#adjHint').style.display = ph && gpu ? 'none' : '';
  $('#adjBody').style.display = ph && gpu ? '' : 'none';
  if (!ph || !gpu) return;
  ph.bands ||= analyzeBands(ph.thumb);
  if (adjFor !== ph.id) {
    adjFor = ph.id;
    // start on the photo's dominant color cluster
    adjBand = ph.bands.reduce((m, b, i, arr) => (b.share > arr[m].share ? i : m), 0);
  }
  const a = S.adjust[ph.id] || emptyAdj();
  document.querySelectorAll('#adjSeg button').forEach((b) => b.classList.toggle('on', b.dataset.sec === adjSec));
  $('#adjBasic').style.display = adjSec === 'basic' ? '' : 'none';
  $('#adjHsl').style.display = adjSec === 'hsl' ? '' : 'none';
  for (const b of BASIC) {
    const inp = $('#adj-' + b.id);
    inp.value = a[b.id]; inp.nextElementSibling.textContent = signed(a[b.id]);
  }
  const list = $('#bandList');
  list.innerHTML = '';
  BANDS.forEach((band, i) => {
    const info = ph.bands[i];
    const btn = el('button', 'band' + (i === adjBand ? ' on' : '') + (info.share < 0.01 ? ' faint' : ''));
    btn.title = band.name;
    btn.style.setProperty('--dot', info.share >= 0.01 && info.color ? info.color : band.color);
    btn.style.setProperty('--ref', band.color);
    btn.onclick = () => { adjBand = i; buildAdjustPane(); };
    list.append(btn);
  });
  markBands();
  const info = ph.bands[adjBand];
  const pct = Math.round(info.share * 100);
  $('#bandName').textContent = BANDS[adjBand].name;
  $('#bandShare').textContent = info.share < 0.01 ? 'почти нет в фото' : `${pct < 1 ? '<1' : pct}% фото`;
  for (const k of HSL) {
    const inp = $('#adj-' + k.id), v = a.hsl[adjBand][k.i];
    inp.value = v; inp.nextElementSibling.textContent = signed(v);
  }
  // hue slider shows where the band's hue goes
  const h0 = BANDS[adjBand].hue;
  $('#adj-h').style.setProperty('--track', `linear-gradient(90deg, hsl(${h0 - 30} 75% 55%), hsl(${h0} 75% 55%), hsl(${h0 + 30} 75% 55%))`);
  $('#adj-s').style.setProperty('--track', `linear-gradient(90deg, hsl(${h0} 0% 60%), hsl(${h0} 85% 55%))`);
  $('#adj-l').style.setProperty('--track', `linear-gradient(90deg, hsl(${h0} 70% 20%), hsl(${h0} 70% 50%), hsl(${h0} 70% 85%))`);
}

/* ---------- export ---------- */
const EXPORT_SCALE = 2;
let exported = [];
async function doExport() {
  if (!S.photos.length) { toast('Сначала добавь фото'); return; }
  toast('Собираю…', 0);
  await new Promise((r) => setTimeout(r, 20));
  const { w: fw, h: fh, slides = 1 } = fmt();
  // 2× the Instagram size (Instagram downsizes cleanly itself); stay under iOS's ~16.7 MP canvas cap
  const scale = Math.min(EXPORT_SCALE, Math.sqrt(16e6 / (fw * fh)));
  const sw = Math.round((fw / slides) * scale);
  const w = sw * slides, h = Math.round(fh * scale);
  const full = document.createElement('canvas');
  full.width = w; full.height = h;
  render(full.getContext('2d'), w, h, false);
  const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');
  exported = [];
  for (let i = 0; i < slides; i++) {
    let cv = full;
    if (slides > 1) {
      cv = document.createElement('canvas');
      cv.width = sw; cv.height = h;
      cv.getContext('2d').drawImage(full, i * sw, 0, sw, h, 0, 0, sw, h);
    }
    const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.95));
    exported.push(new File([blob], `collage-${stamp}${slides > 1 ? '-' + (i + 1) : ''}.jpg`, { type: 'image/jpeg' }));
  }
  toast('');
  const prev = $('#previews');
  prev.querySelectorAll('img').forEach((i) => URL.revokeObjectURL(i.src));
  prev.innerHTML = '';
  prev.classList.toggle('multi', slides > 1);
  for (const f of exported) {
    const img = el('img');
    img.src = URL.createObjectURL(f);
    prev.append(img);
  }
  const canShare = !!(navigator.canShare && navigator.canShare({ files: exported }));
  $('#shareBtn').style.display = canShare ? '' : 'none';
  $('#sheetTitle').textContent = slides > 1 ? `Готово · ${slides} кадра` : 'Готово';
  $('#sheetHint').textContent = canShare
    ? '«Поделиться» → «Сохранить изображение» или сразу в Instagram. Можно и зажать картинку.'
    : slides > 1 ? 'Скачаются отдельные кадры — загрузи их в Instagram одной каруселью по порядку.' : 'Картинку можно также зажать или кликнуть правой кнопкой.';
  $('#sheet').classList.remove('hidden');
}

function download(files = exported) {
  files.forEach((f, i) => setTimeout(() => {
    const a = el('a');
    a.href = URL.createObjectURL(f);
    a.download = f.name;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, i * 350));
}

/* ---------- wiring ---------- */
$('#fileMany').addEventListener('change', (e) => { const f = e.target.files; addFiles(f).finally(() => (e.target.value = '')); });
$('#fileOne').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || pendingReplace < 0) return;
  try {
    const ph = makePhoto(await loadImg(f));
    const pi = S.order[pendingReplace];
    if (pi >= 0) S.photos[pi] = ph;
    S.crops[pendingReplace] = null;
  } catch { toast('Не получилось открыть фото'); }
  pendingReplace = -1;
  ui(); draw();
});
$('#addBtn').onclick = $('#pickBtn').onclick = () => { pendingCell = -1; $('#fileMany').click(); };
$('#demoBtn').onclick = demo;
$('#exportBtn').onclick = doExport;
$('#sheetClose').onclick = () => $('#sheet').classList.add('hidden');
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') $('#sheet').classList.add('hidden'); });
$('#shareBtn').onclick = () => navigator.share({ files: exported }).catch(() => {});
$('#dlBtn').onclick = () => download();

document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => setTab(b.dataset.tab)));
document.querySelectorAll('#modeSeg button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
$('#regenBtn').onclick = () => { regen(true); ui(); draw(); };
$('#cellMinus').onclick = () => { S.genCount = clamp(S.genCount - 1, 1, 16); regen(false); ui(); draw(); };
$('#cellPlus').onclick = () => { S.genCount = clamp(S.genCount + 1, 1, 16); regen(false); ui(); draw(); };

for (const id of ['gap', 'pad', 'radius', 'grain']) {
  $('#' + id).addEventListener('input', (e) => {
    S[id] = +e.target.value;
    $('#' + id + 'V').textContent = S[id];
    draw();
  });
}
$('#filterAmt').addEventListener('input', (e) => {
  S.filterAmt = +e.target.value;
  $('#filterAmtV').textContent = S.filterAmt;
  draw();
});
$('#zoom').addEventListener('input', (e) => {
  if (S.sel < 0) return;
  crop(S.sel).z = +e.target.value / 100;
  panCell(S.sel, 0, 0);
  $('#zoomV').textContent = e.target.value + '%';
  draw();
});
// tap on the stage around the collage, Esc or the button also clear the selection
stage.addEventListener('click', (e) => { if (e.target === stage) deselect(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#sheet').classList.contains('hidden')) deselect(); });
$('#deselectBtn').onclick = deselect;
$('#replaceBtn').onclick = () => { pendingReplace = S.sel; $('#fileOne').click(); };
$('#swapBtn').onclick = () => { S.swapping = true; toast('Коснись ячейки, с которой поменять', 0); draw(); };
$('#resetBtn').onclick = () => {
  if (S.sel < 0) return;
  S.crops[S.sel] = null;
  if (S.mode === 'scrap') { const fresh = scatter(S.genCount, aspect(), S.seed)[S.sel]; if (fresh) S.scrap[S.sel] = fresh; }
  ui(); draw();
};
$('#removeBtn').onclick = () => {
  const pi = S.order[S.sel];
  if (pi >= 0) removePhoto(pi);
  S.sel = -1; S.swapping = false;
  ui(); draw();
};
$('#shuffleBtn').onclick = () => {
  const r = Math.random;
  const o = S.order;
  for (let i = o.length - 1; i > 0; i--) { const j = (r() * (i + 1)) | 0; [o[i], o[j]] = [o[j], o[i]]; }
  S.crops = []; S.sel = -1;
  normalizeOrder(); ui(); draw();
};
$('#clearBtn').onclick = () => {
  S.photos = []; S.order = []; S.crops = []; S.adjust = {}; S.sel = -1; S.swapping = false;
  normalizeOrder(); ui(); draw();
};

/* ---------- session: autosave + project files ---------- */
let saveTimer = 0, saveChain = Promise.resolve(), restored = false;
function scheduleSave() {
  if (!restored) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 800);
}
function flushSave() {
  clearTimeout(saveTimer); saveTimer = 0;
  saveChain = saveChain.then(() => saveLocal(S)).catch((e) => console.warn('autosave failed', e));
  return saveChain;
}
addEventListener('pagehide', () => { if (saveTimer) flushSave(); });
document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) flushSave(); });

function sanitize(st) {
  const out = {};
  for (const k of STATE_KEYS) {
    const v = st?.[k], d = DEFAULTS[k];
    if (k === 'countFilter') { out[k] = v; continue; }
    out[k] = v === undefined || v === null || typeof v !== typeof d || Array.isArray(v) !== Array.isArray(d) ? JSON.parse(JSON.stringify(d)) : v;
  }
  if (!['grid', 'mosaic', 'scrap'].includes(out.mode)) out.mode = DEFAULTS.mode;
  if (!Number.isInteger(out.layout) || !LAYOUTS[out.layout]) out.layout = DEFAULTS.layout;
  if (!FORMATS[out.format]) out.format = DEFAULTS.format;
  if (!FILTERS.some((f) => f.id === out.filter)) out.filter = 'none';
  if (!['layout', 'format', 'style', 'filter', 'adjust', 'photo'].includes(out.tab)) out.tab = 'layout';
  const adj = {};
  for (const [id, a] of Object.entries(out.adjust)) adj[id] = normAdj(a);
  out.adjust = adj;
  if (out.countFilter !== 'all' && !COUNTS.includes(out.countFilter)) out.countFilter = out.mode === 'grid' ? LAYOUTS[out.layout].length : 'all';
  return out;
}

async function applySession(sess) {
  const photos = [];
  for (const p of sess.photos) {
    const ph = makePhoto(await loadImg(p.blob), p.id);
    ph.blob = Promise.resolve(p.blob);
    photos.push(ph);
  }
  Object.assign(S, sanitize(sess.state), { photos, sel: -1, swapping: false });
  if (S.mode === 'mosaic' && !S.mosaic.length) regen(false);
  if (S.mode === 'scrap' && !S.scrap.length) regen(false);
  normalizeOrder();
  ui();
  setTab(S.tab);
  fit();
}

$('#saveProjectBtn').onclick = async () => {
  if (!S.photos.length) { toast('Сначала добавь фото'); return; }
  toast('Сохраняю проект…', 0);
  try {
    download([await toProjectFile(S)]);
    toast('Проект сохранён');
  } catch { toast('Не получилось сохранить проект'); }
};
$('#openProjectBtn').onclick = $('#openProjectBtn2').onclick = () => $('#fileProject').click();
$('#fileProject').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (S.photos.length && !confirm('Открыть проект? Текущий коллаж будет заменён.')) return;
  toast('Открываю проект…', 0);
  try {
    await applySession(await fromProjectFile(f));
    toast('');
    flushSave();
  } catch (err) {
    toast(err.message === 'version' ? 'Проект из более новой версии приложения' : 'Не получилось открыть проект');
  }
});

buildAdjustUI();
normalizeOrder();
ui();
setTab('layout');
fit();
loadLocal()
  .then((sess) => (sess && !S.photos.length ? applySession(sess) : null))
  .catch((e) => console.warn('restore failed', e))
  .finally(() => { restored = true; if (S.photos.length) scheduleSave(); });
