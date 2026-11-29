export const FILTERS = [
  { id: 'none', name: 'Оригинал' },
  { id: 'vivid', name: 'Сочный' },
  { id: 'warm', name: 'Тёплый' },
  { id: 'cool', name: 'Холодный' },
  { id: 'film', name: 'Плёнка' },
  { id: 'vintage', name: 'Винтаж' },
  { id: 'bw', name: 'Ч/Б' },
  { id: 'noir', name: 'Нуар' },
];

const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
const con = (v, k, m = 128) => (v - m) * k + m;

// Each fn mutates pixel i of Uint8ClampedArray p (clamping is automatic).
const FN = {
  vivid(p, i) {
    const r = p[i], g = p[i + 1], b = p[i + 2], l = lum(r, g, b);
    p[i] = con(l + (r - l) * 1.35, 1.08);
    p[i + 1] = con(l + (g - l) * 1.35, 1.08);
    p[i + 2] = con(l + (b - l) * 1.35, 1.08);
  },
  warm(p, i) {
    p[i] = p[i] * 1.06 + 12;
    p[i + 1] = p[i + 1] * 1.01 + 4;
    p[i + 2] = p[i + 2] * 0.88;
  },
  cool(p, i) {
    p[i] = p[i] * 0.9;
    p[i + 1] = p[i + 1] * 1.0 + 3;
    p[i + 2] = p[i + 2] * 1.05 + 14;
  },
  film(p, i) {
    const r = p[i], g = p[i + 1], b = p[i + 2], l = lum(r, g, b);
    p[i] = 26 + (l + (r - l) * 0.78) * 0.84 + 4;
    p[i + 1] = 24 + (l + (g - l) * 0.78) * 0.84;
    p[i + 2] = 30 + (l + (b - l) * 0.78) * 0.8;
  },
  vintage(p, i) {
    const r = p[i], g = p[i + 1], b = p[i + 2];
    const sr = 0.393 * r + 0.769 * g + 0.189 * b;
    const sg = 0.349 * r + 0.686 * g + 0.168 * b;
    const sb = 0.272 * r + 0.534 * g + 0.131 * b;
    p[i] = 18 + (r * 0.4 + sr * 0.6) * 0.86;
    p[i + 1] = 16 + (g * 0.4 + sg * 0.6) * 0.86;
    p[i + 2] = 14 + (b * 0.4 + sb * 0.6) * 0.84;
  },
  bw(p, i) {
    const l = con(lum(p[i], p[i + 1], p[i + 2]), 1.06);
    p[i] = p[i + 1] = p[i + 2] = l;
  },
  noir(p, i) {
    const l = con(lum(p[i], p[i + 1], p[i + 2]), 1.55) - 8;
    p[i] = p[i + 1] = p[i + 2] = l;
  },
};

export function applyFilter(src, id) {
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(src, 0, 0);
  const fn = FN[id];
  if (!fn) return c;
  const d = x.getImageData(0, 0, c.width, c.height);
  const p = d.data;
  for (let i = 0; i < p.length; i += 4) fn(p, i);
  x.putImageData(d, 0, 0);
  return c;
}
