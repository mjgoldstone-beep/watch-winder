// Everything the user saves lives here, on their own device (IndexedDB).
// Only the settings (including the Claude key) use localStorage.

let dbp;
function db() {
  dbp ??= new Promise((ok, no) => {
    const r = indexedDB.open('winder', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('watches', { keyPath: 'id' });
      r.result.createObjectStore('photos');
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { dbp = undefined; no(r.error); };
  });
  return dbp;
}

// Told about every change, so the backup can follow.
let changed = () => {};
export const onChange = (fn) => { changed = fn; };

async function tx(stores, mode, fn) {
  const d = await db();
  return new Promise((ok, no) => {
    const t = d.transaction(stores, mode);
    const req = fn(t);
    t.oncomplete = () => { ok(req?.result); if (mode === 'readwrite') changed(); };
    t.onerror = t.onabort = () => no(t.error ?? new Error('Could not save'));
  });
}

export const allWatches = () => tx('watches', 'readonly', (t) => t.objectStore('watches').getAll());
export const getWatch = (id) => tx('watches', 'readonly', (t) => t.objectStore('watches').get(id));
export const putWatch = (w) => tx('watches', 'readwrite', (t) => { t.objectStore('watches').put(w); });
export const getPhoto = (id) => tx('photos', 'readonly', (t) => t.objectStore('photos').get(id));

// Read, change and save in one transaction, so a price lookup that finishes
// while the user is editing can never overwrite what they typed.
export function patchWatch(id, change) {
  return tx('watches', 'readwrite', (t) => {
    const s = t.objectStore('watches');
    const r = s.get(id);
    r.onsuccess = () => { if (r.result) { change(r.result); s.put(r.result); } };
  });
}

export async function addPhotos(blobs) {
  const ids = blobs.map(() => crypto.randomUUID());
  await tx('photos', 'readwrite', (t) => { blobs.forEach((b, i) => t.objectStore('photos').put(b, ids[i])); });
  return ids;
}
export const deletePhoto = (id) => tx('photos', 'readwrite', (t) => { t.objectStore('photos').delete(id); });
export const deleteWatch = (w) => tx(['watches', 'photos'], 'readwrite', (t) => {
  t.objectStore('watches').delete(w.id);
  w.photoIds.forEach((p) => t.objectStore('photos').delete(p));
});

const toBase64 = (blob) => new Promise((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1));
  r.onerror = () => no(r.error);
  r.readAsDataURL(blob);
});
export { toBase64 };

// ---------- collections ----------
// The first collection always exists, and holds any watch that doesn't name
// another one, including everything saved before collections were added.
export const FIRST = 'mine';
export const collections = () => settings().collections;
export const collectionOf = (w, list = collections()) => (list.some((c) => c.id === w.collection) ? w.collection : FIRST);

// Adds collections from a backup without renaming the ones already here.
export function mergeCollections(here, incoming) {
  const valid = (Array.isArray(incoming) ? incoming : []).filter((c) => typeof c?.id === 'string' && c.id !== 'all' && typeof c.name === 'string' && c.name.trim());
  const out = [...here];
  for (const c of valid) if (!out.some((x) => x.id === c.id)) out.push({ id: c.id, name: c.name.trim() });
  return out;
}

export async function exportBackup() {
  const watches = await allWatches();
  const photos = {};
  for (const w of watches) for (const id of w.photoIds) {
    const b = await getPhoto(id);
    if (b) photos[id] = await toBase64(b);
  }
  return new Blob([JSON.stringify({ app: 'watch-winder', version: 1, savedAt: new Date().toISOString(), collections: collections(), watches, photos })], { type: 'application/json' });
}

export async function importBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { throw new Error('That file isn’t a Winder backup.'); }
  const valid = data?.app === 'watch-winder' && data.version === 1 && Array.isArray(data.watches) && data.photos && typeof data.photos === 'object'
    && data.watches.every((w) => typeof w?.id === 'string' && Array.isArray(w.photoIds));
  if (!valid) throw new Error('That file isn’t a Winder backup.');
  const blobs = Object.entries(data.photos).map(([id, b64]) => [id, new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/jpeg' })]);
  await addAll({ watches: data.watches, photos: blobs, collections: data.collections });
  return data.watches.length;
}

export async function addAll({ watches, photos, collections: more }) {
  await tx(['watches', 'photos'], 'readwrite', (t) => {
    photos.forEach(([id, b]) => t.objectStore('photos').put(b, id));
    watches.forEach((w) => t.objectStore('watches').put(w));
  });
  saveSettings({ collections: mergeCollections(collections(), more) });
}

// `github` holds the token, so like the key it is never part of a backup.
const DEFAULTS = { github: null, key: '', winding: true, sort: 'recent', spent: 0, collections: [{ id: 'mine', name: 'My watches' }], current: 'mine' };
export function settings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('winder') || '{}') }; } catch { return { ...DEFAULTS }; }
}
export function saveSettings(patch) {
  localStorage.setItem('winder', JSON.stringify({ ...settings(), ...patch }));
  if (patch.collections) changed();
}
