// Session persistence: autosave to IndexedDB + portable .collage project files.
// Photos are stored as JPEG blobs of the working copy (≤2048px), keyed by photo id.

const DB_NAME = 'insta-collage';
const DB_VER = 1;
const FILE_APP = 'insta-collage';
const FILE_VER = 1;

// Fields of the app state that make up a session (UI-only fields like sel/swapping are skipped).
export const STATE_KEYS = [
  'order', 'crops', 'mode', 'layout', 'mosaic', 'scrap', 'z', 'genCount', 'seed',
  'format', 'gap', 'pad', 'radius', 'grain', 'bg', 'filter', 'filterAmt', 'countFilter', 'tab', 'adjust',
];

export const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function photoBlob(ph) {
  return (ph.blob ||= new Promise((res, rej) =>
    ph.base.toBlob((b) => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', 0.92)));
}

export function snapshot(S) {
  const state = {};
  for (const k of STATE_KEYS) state[k] = S[k];
  return { state: JSON.parse(JSON.stringify(state)), photoIds: S.photos.map((p) => p.id) };
}

/* ---------- IndexedDB ---------- */
let dbp = null;
function db() {
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('photos');
      r.result.createObjectStore('meta');
    };
    r.onsuccess = () => {
      const d = r.result;
      d.onversionchange = () => { d.close(); dbp = null; };
      res(d);
    };
    r.onerror = () => { dbp = null; rej(r.error); };
  }));
}
const done = (t) => new Promise((res, rej) => { t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); });
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function saveLocal(S) {
  const snap = snapshot(S);
  // encode outside the transaction: IDB transactions auto-commit across awaits
  const blobs = await Promise.all(S.photos.map(photoBlob));
  const d = await db();
  const known = new Set(await req(d.transaction('photos').objectStore('photos').getAllKeys()));
  const t = d.transaction(['photos', 'meta'], 'readwrite');
  const ps = t.objectStore('photos');
  const keep = new Set(snap.photoIds);
  S.photos.forEach((p, i) => { if (!known.has(p.id)) ps.put(blobs[i], p.id); });
  for (const k of known) if (!keep.has(k)) ps.delete(k);
  t.objectStore('meta').put({ ...snap, savedAt: Date.now() }, 'session');
  await done(t);
}

export async function loadLocal() {
  const d = await db();
  const t = d.transaction(['photos', 'meta']);
  const meta = await req(t.objectStore('meta').get('session'));
  if (!meta || !meta.photoIds?.length) return null;
  const ps = t.objectStore('photos');
  const blobs = await Promise.all(meta.photoIds.map((id) => req(ps.get(id))));
  if (blobs.some((b) => !b)) return null;
  return { state: meta.state, photos: meta.photoIds.map((id, i) => ({ id, blob: blobs[i] })) };
}

/* ---------- project file ---------- */
const toDataUrl = (blob) => new Promise((res, rej) => {
  const r = new FileReader();
  r.onload = () => res(r.result);
  r.onerror = () => rej(r.error);
  r.readAsDataURL(blob);
});

export async function toProjectFile(S) {
  const snap = snapshot(S);
  const blobs = await Promise.all(S.photos.map(photoBlob));
  const photos = await Promise.all(blobs.map(async (b, i) => ({ id: snap.photoIds[i], data: await toDataUrl(b) })));
  const json = JSON.stringify({ app: FILE_APP, v: FILE_VER, savedAt: new Date().toISOString(), state: snap.state, photos });
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  return new File([json], `collage-${stamp}.collage`, { type: 'application/json' });
}

export async function fromProjectFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('format'); }
  if (data?.app !== FILE_APP || !Array.isArray(data.photos) || typeof data.state !== 'object') throw new Error('format');
  if (data.v > FILE_VER) throw new Error('version');
  const photos = await Promise.all(data.photos.map(async (p) => {
    if (typeof p?.data !== 'string' || !p.data.startsWith('data:image/')) throw new Error('format');
    return { id: String(p.id || newId()), blob: await (await fetch(p.data)).blob() };
  }));
  return { state: data.state, photos };
}
