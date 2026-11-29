// Layouts are lists of rects [x, y, w, h] in normalized 0..1 units.
const grid = (c, r) => {
  const a = [];
  for (let y = 0; y < r; y++) for (let x = 0; x < c; x++) a.push([x / c, y / r, 1 / c, 1 / r]);
  return a;
};
const t = 1 / 3;

export const LAYOUTS = [
  // 1
  [[0, 0, 1, 1]],
  // 2
  grid(2, 1),
  grid(1, 2),
  [[0, 0, 0.62, 1], [0.62, 0, 0.38, 1]],
  [[0, 0, 1, 0.62], [0, 0.62, 1, 0.38]],
  // 3
  grid(3, 1),
  grid(1, 3),
  [[0, 0, 0.6, 1], [0.6, 0, 0.4, 0.5], [0.6, 0.5, 0.4, 0.5]],
  [[0, 0, 0.4, 0.5], [0, 0.5, 0.4, 0.5], [0.4, 0, 0.6, 1]],
  [[0, 0, 1, 0.6], [0, 0.6, 0.5, 0.4], [0.5, 0.6, 0.5, 0.4]],
  [[0, 0, 0.5, 0.4], [0.5, 0, 0.5, 0.4], [0, 0.4, 1, 0.6]],
  // 4
  grid(2, 2),
  [[0, 0, 0.65, 1], [0.65, 0, 0.35, t], [0.65, t, 0.35, t], [0.65, 2 * t, 0.35, t]],
  [[0, 0, 1, 0.65], [0, 0.65, t, 0.35], [t, 0.65, t, 0.35], [2 * t, 0.65, t, 0.35]],
  [[0, 0, 0.62, 0.5], [0.62, 0, 0.38, 0.5], [0, 0.5, 0.38, 0.5], [0.38, 0.5, 0.62, 0.5]],
  [[0, 0, 0.5, 0.62], [0.5, 0, 0.5, 0.38], [0, 0.62, 0.5, 0.38], [0.5, 0.38, 0.5, 0.62]],
  grid(1, 4),
  grid(4, 1),
  // 5
  [[0, 0, 0.5, 1], [0.5, 0, 0.25, 0.5], [0.75, 0, 0.25, 0.5], [0.5, 0.5, 0.25, 0.5], [0.75, 0.5, 0.25, 0.5]],
  [[0, 0, 0.5, 0.5], [0.5, 0, 0.5, 0.5], [0, 0.5, t, 0.5], [t, 0.5, t, 0.5], [2 * t, 0.5, t, 0.5]],
  [[0, 0, t, 0.5], [t, 0, t, 0.5], [2 * t, 0, t, 0.5], [0, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5]],
  [[0, 0, 0.65, 0.35], [0.65, 0, 0.35, 0.65], [0.35, 0.65, 0.65, 0.35], [0, 0.35, 0.35, 0.65], [0.35, 0.35, 0.3, 0.3]],
  [[0, 0, 1, 0.55], [0, 0.55, 0.25, 0.45], [0.25, 0.55, 0.25, 0.45], [0.5, 0.55, 0.25, 0.45], [0.75, 0.55, 0.25, 0.45]],
  // 6
  grid(2, 3),
  grid(3, 2),
  [[0, 0, 2 * t, 2 * t], [2 * t, 0, t, t], [2 * t, t, t, t], [0, 2 * t, t, t], [t, 2 * t, t, t], [2 * t, 2 * t, t, t]],
  [[0, 0, 0.5, 0.6], [0.5, 0, 0.5, 0.6], [0, 0.6, 0.25, 0.4], [0.25, 0.6, 0.25, 0.4], [0.5, 0.6, 0.25, 0.4], [0.75, 0.6, 0.25, 0.4]],
  // 7
  [[0, 0, 0.3, t], [0, t, 0.3, t], [0, 2 * t, 0.3, t], [0.3, 0, 0.4, 1], [0.7, 0, 0.3, t], [0.7, t, 0.3, t], [0.7, 2 * t, 0.3, t]],
  [[0, 0, 1, 0.5], [0, 0.5, t, 0.25], [t, 0.5, t, 0.25], [2 * t, 0.5, t, 0.25], [0, 0.75, t, 0.25], [t, 0.75, t, 0.25], [2 * t, 0.75, t, 0.25]],
  // 8
  grid(2, 4),
  grid(4, 2),
  [[0, 0, 2 * t, t], [2 * t, 0, t, t], [0, t, t, t], [t, t, t, t], [2 * t, t, t, t], [0, 2 * t, t, t], [t, 2 * t, t, t], [2 * t, 2 * t, t, t]],
  // 9
  grid(3, 3),
  [
    [0, 0, t, 0.5], [0, 0.5, t, 0.5],
    [t, 0, t, t], [t, t, t, t], [t, 2 * t, t, t],
    [2 * t, 0, t, 0.25], [2 * t, 0.25, t, 0.25], [2 * t, 0.5, t, 0.25], [2 * t, 0.75, t, 0.25],
  ],
  // 12
  grid(3, 4),
  grid(4, 3),
];

export const COUNTS = [...new Set(LAYOUTS.map((l) => l.length))].sort((a, b) => a - b);

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Random recursive split ("mosaic"). aspect = width / height of the canvas.
export function mosaic(n, aspect, seed) {
  const rnd = rng(seed);
  const rects = [[0, 0, 1, 1]];
  while (rects.length < n) {
    rects.sort((a, b) => b[2] * b[3] - a[2] * a[3]);
    const pick = rects.length > 2 && rnd() < 0.35 ? 1 : 0;
    const [x, y, w, h] = rects.splice(pick, 1)[0];
    const r = 0.36 + rnd() * 0.28;
    const ratio = (w * aspect) / h;
    const splitX = ratio > 1.25 ? true : ratio < 0.8 ? false : rnd() < 0.5;
    if (splitX) rects.push([x, y, w * r, h], [x + w * r, y, w * (1 - r), h]);
    else rects.push([x, y, w, h * r], [x, y + h * r, w, h * (1 - r)]);
  }
  return rects.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

// Scattered polaroid cards. Returns [{cx, cy, s, rot}] — cx/cy normalized, s = photo width as fraction of canvas width.
export function scatter(n, aspect, seed) {
  const rnd = rng(seed);
  const cols = Math.max(1, Math.round(Math.sqrt(n * aspect)));
  const rows = Math.ceil(n / cols);
  const cellW = 1 / cols, cellH = 1 / rows;
  // card px size limited by both dimensions (in units of canvas width)
  const s = Math.min(cellW, cellH / aspect) * (n === 1 ? 0.62 : 0.78);
  const cards = [];
  for (let i = 0; i < n; i++) {
    const c = i % cols, r = Math.floor(i / cols);
    const inRow = r === rows - 1 ? n - cols * (rows - 1) : cols;
    const off = (cols - inRow) / 2;
    cards.push({
      cx: (c + off + 0.5) * cellW + (rnd() - 0.5) * cellW * 0.25,
      cy: (r + 0.5) * cellH + (rnd() - 0.5) * cellH * 0.2 - 0.015,
      s: s * (0.92 + rnd() * 0.16),
      rot: ((rnd() - 0.5) * 22 * Math.PI) / 180,
    });
  }
  return cards;
}
