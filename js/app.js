import { DEFS, ICONS, bezel, movement, setHands } from './art.js';
import * as store from './store.js';
import { preparePhoto } from './photos.js';
import { cleanPicture, draw, fromPoints, limit, needsFixing, normAngle, openImage, plain, refine, VERSION } from './framing.js';
import { SORTS, day, localToday, money, newValue, ownedFor, range, resaleValue, serviceDue, title } from './format.js';

const APP_VERSION = '9';
const $ = (s, r = document) => r.querySelector(s);
const app = $('#app');
const sheet = $('#sheet');
const chatBox = $('#chat');
$('#defs').innerHTML = DEFS;

// Builds elements. Text always goes in as text, never as HTML, so nothing that
// comes back from the web can run as code. Only our own drawings use `art`.
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'art') el.innerHTML = v;
    else if (k in el && k !== 'list' && typeof v !== 'string') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(3).filter((x) => x !== null && x !== undefined && x !== false && x !== ''));
  return el;
}
const svgBtn = (name, label, onclick) => h('button', { class: 'round', type: 'button', 'aria-label': label, art: ICONS[name], onclick });

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  // Re-showing it as a popover keeps it above any open sheet.
  if (t.matches(':popover-open')) t.hidePopover();
  t.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.hidePopover(), 4200);
}
const guard = (fn) => async (...a) => { try { return await fn(...a); } catch (e) { console.error(e); toast(e?.message || 'Something went wrong. Try again.'); } };

// Finished pictures are cached for the life of the page, one per framing.
const urls = new Map();
const framed = (f) => (f && Number.isFinite(f.r) ? f : null);
function photoUrl(id, framing) {
  const f = framed(framing);
  const k = id + (f ? JSON.stringify(f) : '');
  if (!urls.has(k)) {
    urls.set(k, (async () => {
      const b = await store.getPhoto(id);
      return b ? URL.createObjectURL(f ? await cleanPicture(b, f) : b) : null;
    })().catch((e) => { urls.delete(k); throw e; }));
  }
  return urls.get(k);
}
function photo(w, id, alt) {
  const img = h('img', { alt, draggable: false });
  photoUrl(id, w.framing?.[id]).then((u) => { if (u) img.src = u; }).catch(console.error);
  return img;
}

// ---------- the winder drum ----------
function drum(w, spinning) {
  const dir = w?.info?.winding?.direction;
  const cls = ['drum', spinning && 'on', dir === 'clockwise' ? 'cw' : dir === 'counterclockwise' ? 'ccw' : 'both'].filter(Boolean).join(' ');
  return h('div', { class: 'bezel' },
    h('div', { class: cls }, w ? (w.photoIds[0] ? photo(w, w.photoIds[0], '') : h('div', { class: 'cushion', art: movement() })) : h('div', { class: 'cushion empty' })),
    h('div', { class: 'glass' }),
    h('div', { class: 'frame', art: bezel() }));
}

// ---------- lookups running in the background ----------
const jobs = new Map(); // watch id -> { step, searches, error }
let aiModule;
const ai = () => (aiModule ??= import('./ai.js').catch((e) => { aiModule = undefined; throw e; }));
const addCost = (c) => store.saveSettings({ spent: store.settings().spent + c });
const jobText = (j) => (j.searches ? `Searching the web · ${j.searches} ${j.searches === 1 ? 'search' : 'searches'}` : 'Looking up specs and prices');

async function lookUp(id) {
  if (jobs.get(id) && !jobs.get(id).error) return;
  const { key } = store.settings();
  if (!key) { location.hash = '#/settings'; toast('Add your Claude key to look up prices.'); return; }
  const job = { searches: 0 };
  jobs.set(id, job);
  await render();
  let lib;
  try {
    lib = await ai();
    const w = await store.getWatch(id);
    const asked = [w.brand, w.model, w.reference].join('|');
    const info = await lib.research(lib.makeClient(key), w, {
      onCost: addCost,
      onSearch: (n) => { job.searches = n; document.querySelectorAll(`[data-job="${id}"]`).forEach((e) => { e.textContent = jobText(job); }); },
    });
    info.checkedAt = new Date().toISOString();
    let stale = false;
    await store.patchWatch(id, (cur) => {
      if ([cur.brand, cur.model, cur.reference].join('|') !== asked) { stale = true; return; }
      cur.info = info;
      if (info.resale_price.typical) (cur.history ??= []).push({ on: info.checkedAt, typical: info.resale_price.typical });
    });
    jobs.delete(id);
    if (stale) return lookUp(id); // the details changed meanwhile, so start over
  } catch (e) {
    console.error(e);
    job.error = lib ? lib.explain(e) : 'The connection dropped. Check your signal and try again.';
  }
  await render();
}

// ---------- fixing photos ----------
const fixing = new Set();
const fix = { done: 0, total: 0, error: '' };
const waitingPhotos = [];
let workers = 0;
let fixBlocked = false;
const CLOSEUP = 960;

async function findFraming(id) {
  const lib = await ai();
  const client = lib.makeClient(store.settings().key);
  const look = async (blob, w, ht) => fromPoints(await lib.locate(client, await store.toBase64(blob), w, ht, { onCost: addCost }), w, ht);
  const blob = await store.getPhoto(id);
  const img = await openImage(blob);
  const first = await look(blob, img.naturalWidth, img.naturalHeight);
  if (!first) return null;
  // Look again at the straightened close-up and correct what is left.
  const closeup = await cleanPicture(blob, { ...first, tone: false, backdrop: false }, CLOSEUP);
  return limit(refine(first, await look(closeup, CLOSEUP, CLOSEUP)), img.naturalWidth, img.naturalHeight);
}

function fixPhotos(watches) {
  if (!store.settings().key || fixBlocked) return;
  if (!fixing.size) Object.assign(fix, { done: 0, total: 0, error: '' });
  for (const w of watches) for (const id of w.photoIds) {
    if (!needsFixing(w.framing?.[id]) || fixing.has(id)) continue;
    fixing.add(id); fix.total++;
    waitingPhotos.push([w.id, id]);
  }
  while (workers < 3 && waitingPhotos.length) { workers++; fixWorker(); }
}

async function fixWorker() {
  while (waitingPhotos.length) {
    const [watch, id] = waitingPhotos.shift();
    try {
      if (!fixBlocked) {
        const f = await findFraming(id);
        await store.patchWatch(watch, (c) => { if (c.photoIds.includes(id) && needsFixing(c.framing?.[id])) (c.framing ??= {})[id] = f ?? { notFound: true, v: VERSION }; });
        fix.done++;
      }
    } catch (e) {
      // Left unmarked, so it is tried again next time.
      console.error(e);
      const lib = await ai().catch(() => null);
      if (lib?.isKeyProblem(e)) fixBlocked = true;
      fix.error = lib ? lib.explain(e) : 'The connection dropped. Check your signal and try again.';
    }
    fixing.delete(id);
    if (!sheet.open && !location.hash.startsWith('#/settings')) await render();
  }
  workers--;
  if (!workers) updateWhenIdle();
}

const retryPhotos = guard(async () => { fixBlocked = false; fix.error = ''; fixPhotos(await store.allWatches()); await render(); });
function fixNote() {
  if (fixing.size) return h('p', { class: 'note' }, `Centering and straightening photos, ${Math.min(fix.done + 1, fix.total)} of ${fix.total}. Keep the app open.`);
  if (fix.error) return h('div', { class: 'note bad' }, h('p', {}, `Some photos weren’t fixed. ${fix.error}`), h('button', { class: 'text', type: 'button', onclick: retryPhotos }, 'Try again'));
  return null;
}

// ---------- GitHub backup ----------
const cloud = { busy: false, text: '', error: '', other: false };
let cloudTimer;
const cloudCall = async () => { const { token, repo } = store.settings().github; const g = await import('./github.js'); return [g, g.connect(token, repo)]; };
const saveGithub = (patch) => { const { github } = store.settings(); if (github) store.saveSettings({ github: { ...github, ...patch } }); };
const knowing = (sha) => [...new Set([sha, ...(store.settings().github?.known ?? [])])].slice(0, 20);

function backUpSoon(ms = 10000) {
  clearTimeout(cloudTimer);
  if (store.settings().github) cloudTimer = setTimeout(() => backUpNow(), ms);
}
store.onChange(() => backUpSoon());

async function cloudWork(work) {
  if (cloud.busy) return backUpSoon();
  Object.assign(cloud, { busy: true, error: '', other: false, text: 'Checking your GitHub backup…' });
  paintCloud();
  try { await work(...await cloudCall()); } catch (e) {
    console.error(e);
    cloud.error = e?.message || 'The backup didn’t finish. Try again.';
  }
  cloud.busy = false;
  paintCloud();
  if (!sheet.open && !chatBox.open && location.hash !== '#/settings') await render();
  updateWhenIdle();
}
const backUpNow = (replace = false) => cloudWork(async (g, call) => {
  const { github, collections } = store.settings();
  const r = await g.backUp(call, {
    watches: await store.allWatches(), collections, known: github.known,
    readPhoto: async (id) => { const b = await store.getPhoto(id); return b && store.toBase64(b); },
    onProgress: (n, of) => { cloud.text = `Saving photo ${n} of ${of} to GitHub. Keep the app open.`; paintCloud(); },
  });
  if (r.result === 'other') cloud.other = true;
  if (r.result === 'saved') saveGithub({ known: knowing(r.sha), savedAt: new Date().toISOString() });
});
const bringBack = () => cloudWork(async (g, call) => {
  const got = await g.fetchMissing(call, (await store.allWatches()).map((w) => w.id), (n, of) => { cloud.text = `Bringing back photo ${n} of ${of}. Keep the app open.`; paintCloud(); });
  await store.addAll(got);
  saveGithub({ known: knowing(got.sha) });
  urls.clear();
  toast(`Brought back ${got.watches.length} ${got.watches.length === 1 ? 'watch' : 'watches'}.`);
  store.allWatches().then(fixPhotos).catch(console.error);
});

function cloudStatus() {
  const { github } = store.settings();
  if (!github) return [];
  if (cloud.busy) return [h('p', { role: 'status' }, cloud.text)];
  if (cloud.other) return [
    h('p', { class: 'alert' }, 'GitHub has a backup that didn’t come from this copy of Winder. Bring it back to add any watches missing here. Nothing on this phone is replaced.'),
    h('button', { class: 'btn', type: 'button', onclick: bringBack }, 'Bring back my watches')];
  return [
    cloud.error ? h('p', { class: 'alert' }, cloud.error) : h('p', {}, github.savedAt ? `Backed up ${new Date(github.savedAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.` : 'Connected. Your first backup starts once you have a watch.'),
    h('button', { class: 'btn', type: 'button', onclick: () => backUpNow() }, cloud.error ? 'Try again' : 'Back up now')];
}
function paintCloud() { $('#cloud')?.replaceChildren(...cloudStatus()); }
const cloudNote = () => store.settings().github && !cloud.busy && (cloud.error || cloud.other) && h('div', { class: 'note bad' }, h('p', {}, cloud.other ? 'GitHub has a backup from another copy of Winder.' : `GitHub backup didn’t finish. ${cloud.error}`), h('a', { href: '#/settings' }, 'Open Settings'));

function cloudPanel() {
  const { github } = store.settings();
  const about = h('p', {}, 'Saves your photos and watch details, including serial numbers, prices paid, notes and chats, to your own private GitHub repository. New ones are added automatically while the app is open. Your Claude key and GitHub token are never included.');
  if (github) return h('section', { class: 'panel' }, h('h2', {}, 'GitHub backup'), about, h('div', { id: 'cloud' }, cloudStatus()),
    h('p', { class: 'fine' }, `Saved in ${github.repo}. Photos you delete in Winder stay in the backup.`),
    h('button', { class: 'btn quiet', type: 'button', disabled: cloud.busy, onclick: () => { clearTimeout(cloudTimer); store.saveSettings({ github: null }); Object.assign(cloud, { error: '', other: false }); toast('Disconnected. The backup is still on GitHub.'); render(); } }, 'Disconnect'));
  return h('section', { class: 'panel' }, h('h2', {}, 'GitHub backup'), about,
    h('p', {}, h('a', { href: 'https://github.com/settings/personal-access-tokens/new?name=Winder%20backup&description=Lets%20Winder%20save%20photos&expires_in=365&contents=write', target: '_blank', rel: 'noopener' }, 'Create a GitHub token'), ', choose “Only select repositories”, pick your private backup repository, then paste the token below. No repository yet? ', h('a', { href: 'https://github.com/new?name=watch-winder-backup&visibility=private', target: '_blank', rel: 'noopener' }, 'Make a private one'), ' first.'),
    h('form', { onsubmit: guard(async (e) => {
      e.preventDefault();
      const v = values(e.target);
      const repo = v.repo.replace(/^https:\/\/github\.com\//, '').replace(/(\.git)?\/?$/, '');
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) return toast('Enter the repository as name/repository.');
      if (!v.token) return toast('Paste your GitHub token.');
      store.saveSettings({ github: { repo, token: v.token, known: [] } });
      await render();
      await backUpNow();
    }) },
      input('repo', 'Private repository', '', { placeholder: 'your-name/watch-winder-backup', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false' }),
      input('token', 'GitHub token', '', { type: 'password', autocomplete: 'off', placeholder: 'github_pat_…' }),
      h('button', { class: 'btn' }, 'Connect and back up')));
}

// ---------- welcome ----------
// Shown once, to someone who has nothing saved here yet.
const isNew = (s, all) => !s.welcomed && !s.key && !s.github && !all.length;
function welcome() {
  const installed = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const leave = (to) => () => { store.saveSettings({ welcomed: true }); if (to) location.hash = to; else render(); };
  return [
    h('section', { class: 'hero on small' }, h('div', { class: 'bezel big' }, h('div', { class: 'frame', art: movement() }), h('div', { class: 'glass' }), h('div', { class: 'frame', art: bezel() }))),
    h('section', { class: 'welcome' },
      h('h1', {}, 'Welcome to Winder'),
      h('p', {}, 'Keep track of your watches, what they’re worth and when you got them. Your collection is stored on this phone.'),
      h('ol', {},
        !installed && h('li', {}, h('b', {}, 'Put it on your home screen first'), h('span', {}, 'iPhone: in Safari, tap Share, then Add to Home Screen, and open Winder from there. Android: use the Chrome menu.')),
        h('li', {}, h('b', {}, 'Add your own Claude key'), h('span', {}, 'It identifies watches from photos, finds specs and prices, and straightens your pictures. Claude bills your account for what you use. You can skip this and type details in yourself.')),
        h('li', {}, h('b', {}, 'Set up a backup'), h('span', {}, 'Once you’ve added watches, save a backup file or connect a private GitHub repository in Settings.'))),
      h('button', { class: 'btn', type: 'button', onclick: leave('#/settings') }, 'Add a Claude key'),
      h('button', { class: 'btn quiet', type: 'button', onclick: leave() }, 'Skip for now')),
  ];
}

// ---------- home ----------
const TABS = { owned: 'Collection', wishlist: 'Wishlist', sold: 'Sold' };
let tab = 'owned';

async function home() {
  const s = store.settings();
  const all = await store.allWatches();
  if (isNew(s, all)) return welcome();
  const list = s.collections;
  const here = list.find((c) => c.id === s.current); // none means every collection
  const shown = all.filter((w) => w.status === tab && (!here || store.collectionOf(w, list) === here.id)).sort(SORTS[s.sort]?.[1] ?? SORTS.recent[1]);
  const total = shown.reduce((n, w) => n + (resaleValue(w) ?? 0), 0);
  const unpriced = shown.filter((w) => resaleValue(w) === null).length;

  const hero = h('section', { class: 'hero' + (s.winding ? ' on' : '') },
    h('div', { class: 'bezel big' }, h('div', { class: 'frame', art: movement() }), h('div', { class: 'glass' }), h('div', { class: 'frame', art: bezel() })));
  const plate = h('section', { class: 'plate' },
    h('div', {}, h('strong', {}, String(shown.length)), h('span', {}, shown.length === 1 ? 'watch' : 'watches')),
    h('div', {}, h('strong', {}, total ? money(total) : '–'), h('span', {}, tab === 'sold' ? 'estimated value today' : 'estimated resale', unpriced && total ? `, ${unpriced} not priced` : '')));

  const bays = shown.map((w) => {
    const j = jobs.get(w.id);
    const line = j ? (j.error ? 'Lookup failed' : jobText(j)) : resaleValue(w) !== null ? money(resaleValue(w)) : 'No price yet';
    return h('a', { class: 'bay' + (s.winding ? ' lit' : ''), href: `#/w/${w.id}` },
      drum(w, s.winding),
      h('div', { class: 'tag' }, h('b', {}, w.brand || 'Unnamed'), h('span', {}, w.model || w.reference || ''), !here && h('span', {}, list.find((c) => c.id === store.collectionOf(w, list)).name),
        h('em', { 'data-job': j && !j.error && w.id, class: j ? (j.error ? 'bad' : 'busy') : '' }, line)));
  });
  bays.push(h('button', { class: 'bay add', type: 'button', onclick: openAdd },
    drum(null, false), h('div', { class: 'plus', art: ICONS.plus }), h('div', { class: 'tag' }, h('b', {}, 'Add a watch'), h('span', {}, 'From a photo'))));

  return [
    h('header', { class: 'top' }, h('h1', {}, h('button', { class: 'switch', type: 'button', 'aria-label': `${here?.name ?? 'All collections'}. Change collection`, onclick: guard(openCollections) }, h('span', {}, here?.name ?? 'All collections'), h('i', { art: ICONS.down }))), h('a', { class: 'round', href: '#/settings', 'aria-label': 'Settings', art: ICONS.settings })),
    hero, plate,
    cloudNote(),
    fixNote() ?? (!s.key && all.some((w) => w.photoIds.some((p) => needsFixing(w.framing?.[p]))) && h('p', { class: 'note' }, 'Add your Claude key in ', h('a', { href: '#/settings' }, 'Settings'), ' to center and straighten your photos.')),
    h('nav', { class: 'tabs', 'aria-label': 'Show' }, Object.entries(TABS).map(([k, label]) =>
      h('button', { type: 'button', 'aria-pressed': String(tab === k), onclick: () => { tab = k; render(); } }, label))),
    h('div', { class: 'controls' },
      h('label', { class: 'pick' }, h('span', {}, 'Sort'), h('select', { onchange: (e) => { store.saveSettings({ sort: e.target.value }); render(); } },
        Object.entries(SORTS).map(([k, [label]]) => h('option', { value: k, selected: s.sort === k }, label)))),
      h('label', { class: 'rocker' }, h('span', {}, 'Winding'), h('input', { type: 'checkbox', role: 'switch', checked: s.winding, onchange: (e) => { store.saveSettings({ winding: e.target.checked }); render(); } }))),
    h('section', { class: 'cabinet' }, bays),
  ];
}

// ---------- collections ----------
async function openCollections() {
  const s = store.settings();
  const list = s.collections;
  const owned = (await store.allWatches()).filter((w) => w.status === 'owned');
  const go = (id) => { store.saveSettings({ current: id }); sheet.close(); render(); };
  const line = (id, name, watches) => {
    const total = watches.reduce((n, w) => n + (resaleValue(w) ?? 0), 0);
    return h('div', { class: 'coll' + (s.current === id ? ' now' : '') },
      h('button', { type: 'button', 'aria-current': s.current === id && 'true', onclick: () => go(id) }, h('b', {}, name), h('span', {}, `${watches.length} ${watches.length === 1 ? 'watch' : 'watches'}${total ? `, ${money(total)}` : ''}`)),
      id !== 'all' && h('button', { class: 'text', type: 'button', 'aria-label': `Rename or remove ${name}`, onclick: () => editCollection(id) }, 'Edit'));
  };
  openSheet('Collections',
    list.map((c) => line(c.id, c.name, owned.filter((w) => store.collectionOf(w, list) === c.id))),
    list.length > 1 && line('all', 'All collections', owned),
    h('button', { class: 'btn', type: 'button', onclick: () => editCollection() }, 'Add a collection'));
}

function editCollection(id) {
  const list = store.collections();
  const now = list.find((c) => c.id === id);
  const form = h('form', { onsubmit: (e) => {
    e.preventDefault();
    const { name } = values(form);
    if (!name) return toast('Enter a name.');
    if (list.some((c) => c.id !== id && c.name.toLowerCase() === name.toLowerCase())) return toast('You already have a collection with that name.');
    if (now) store.saveSettings({ collections: list.map((c) => (c.id === id ? { ...c, name } : c)) });
    else {
      const fresh = { id: crypto.randomUUID(), name };
      store.saveSettings({ collections: [...list, fresh], current: fresh.id });
      tab = 'owned';
    }
    sheet.close(); render();
  } }, input('name', 'Name', now?.name, { placeholder: 'Whose watches are these?', maxlength: '40', autocapitalize: 'words' }), h('button', { class: 'btn' }, now ? 'Save' : 'Add collection'));
  const remove = id && id !== store.FIRST && h('button', { class: 'btn danger', type: 'button', onclick: guard(async () => {
    const count = (await store.allWatches()).filter((w) => store.collectionOf(w) === id).length;
    if (count) return toast(`Move or delete its ${count === 1 ? 'watch' : `${count} watches`} first, including any in Wishlist and Sold.`);
    store.saveSettings({ collections: list.filter((c) => c.id !== id), current: store.FIRST });
    sheet.close(); render(); toast('Collection removed.');
  }) }, 'Remove this collection');
  openSheet(now ? 'Edit collection' : 'Add a collection', form, remove);
  form.elements.name.focus();
}
// Only shown once there is more than one collection to choose from.
const collectionField = (id) => { const list = store.collections(); return list.length > 1 && select('collection', 'Belongs to', id, list.map((c) => [c.id, c.name])); };

// ---------- one watch ----------
const row = (label, value) => value && h('div', { class: 'row' }, h('dt', {}, label), h('dd', {}, value));
const links = (list) => list?.length > 0 && h('p', { class: 'src' }, 'Sources: ', list.map((s, i) => [i ? ', ' : '', h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title || new URL(s.url).hostname)]));
const KIND = { current_retail: 'Current retail', last_known_retail: 'Last known retail', dealer_unworn: 'Unworn, from dealers', not_found: 'New' };

async function detail(id) {
  const w = await store.getWatch(id);
  if (!w) { location.replace('#/'); return []; }
  const s = store.settings();
  const j = jobs.get(id);
  const info = w.info;
  const gain = w.pricePaid && resaleValue(w) !== null ? resaleValue(w) - w.pricePaid : null;
  const prev = w.history?.at(-2);
  const due = serviceDue(w);
  const worn = w.worn ?? [];
  const today = localToday();

  const price = (label, value, p, manual) => h('div', { class: 'price' },
    h('h3', {}, label), h('strong', {}, value || 'Not found'),
    manual ? h('p', {}, 'You entered this price.') : p?.note && h('p', {}, p.note),
    !manual && value && (p?.sources?.length ? links(p.sources) : h('p', { class: 'src' }, 'No source link was confirmed for this price.')));

  let priceBlock;
  if (j && !j.error) priceBlock = h('div', { class: 'working' }, h('div', { class: 'mini on', art: movement() }), h('p', { 'data-job': id }, jobText(j)), h('small', {}, 'This can take a few minutes. Keep the app open.'));
  else priceBlock = [
    j?.error && h('p', { class: 'alert' }, j.error),
    (info || w.manualNew || w.manualResale) && h('div', { class: 'prices' },
      price(w.manualNew ? 'New' : KIND[info?.new_price.kind] ?? 'New', w.manualNew ? money(w.manualNew) : range(info?.new_price), info?.new_price, !!w.manualNew),
      price('Resale', w.manualResale ? money(w.manualResale) : range(info?.resale_price), info?.resale_price, !!w.manualResale)),
    info && h('p', { class: 'fine' }, `Estimates checked ${day(info.checkedAt)}.`, prev && !w.manualResale ? ` Typical resale is ${money(info.resale_price.typical)}, was ${money(prev.typical)} on ${day(prev.on)}.` : ''),
    h('button', { class: 'btn' + (info ? ' quiet' : ''), type: 'button', onclick: () => lookUp(id) }, j?.error ? 'Try again' : info ? 'Update specs and prices' : 'Look up specs and prices'),
  ];

  const groups = ['Case', 'Dial', 'Movement', 'Bracelet', 'General'].map((g) => [g, info?.specs.filter((x) => x.group === g) ?? []]).filter(([, l]) => l.length);
  const wind = info?.winding;

  return [
    h('header', { class: 'top' }, svgBtn('back', 'Back to collection', () => { location.hash = '#/'; }), h('button', { class: 'text', type: 'button', onclick: () => openEdit(w) }, 'Edit')),
    h('section', { class: 'hero one' }, drum(w, s.winding && wind?.self_winding !== false)),
    h('div', { class: 'name' }, h('p', {}, w.brand), h('h1', {}, w.model || 'Unnamed watch'), h('p', { class: 'ref' }, [w.reference && `Ref. ${w.reference}`, w.nickname].filter(Boolean).join(' · '))),
    info?.summary && h('p', { class: 'summary' }, info.summary),
    h('section', { class: 'panel' }, h('h2', {}, 'Value'), priceBlock),
    h('section', { class: 'panel' }, h('h2', {}, 'Ownership'), h('dl', {},
      store.collections().length > 1 && row('Belongs to', store.collections().find((c) => c.id === store.collectionOf(w)).name),
      row('Acquired', w.acquired ? day(w.acquired) : h('button', { class: 'text', type: 'button', onclick: () => openEdit(w, 'acquired') }, 'Add a date')),
      w.status === 'owned' && row('Owned for', ownedFor(w.acquired)),
      row('Paid', money(w.pricePaid)),
      gain !== null && row('Resale vs. paid', h('span', { class: gain < 0 ? 'down' : 'up' }, `${gain < 0 ? '−' : '+'}${money(Math.abs(gain))}`)),
      row('Serial number', w.serial), row('Box and papers', w.boxPapers),
      row('Last serviced', day(w.lastService)),
      due && row('Service due', h('span', { class: due < new Date() ? 'down' : '' }, day(due.toISOString()))),
      w.status === 'owned' && row('Worn', worn.length ? `${worn.length} ${worn.length === 1 ? 'day' : 'days'}, last on ${day(worn.at(-1))}` : 'Not logged yet'),
      row('Notes', w.notes)),
      w.status === 'owned' && h('button', { class: 'btn quiet', type: 'button', onclick: guard(async () => {
        await store.patchWatch(id, (c) => { c.worn = worn.includes(today) ? worn.filter((d) => d !== today) : [...worn, today].sort(); });
        render();
      }) }, worn.includes(today) ? 'Worn today ✓ (tap to undo)' : 'I’m wearing it today')),
    groups.map(([g, l]) => h('section', { class: 'panel' }, h('h2', {}, g), h('dl', {}, l.map((x) => row(x.label, x.value))))),
    wind?.self_winding && h('section', { class: 'panel' }, h('h2', {}, 'Winder settings'), h('dl', {},
      row('Turns per day', wind.turns_per_day ? String(wind.turns_per_day) : 'Not found'),
      row('Direction', { both: 'Both ways', clockwise: 'Clockwise', counterclockwise: 'Counterclockwise', unknown: 'Not found' }[wind.direction]))),
    info && h('div', { class: 'fine pad' }, links(info.spec_sources)),
    h('section', { class: 'panel' }, h('h2', {}, 'Photos'), w.photoIds.some((p) => fixing.has(p)) || fix.error ? fixNote() : w.photoIds.some((p) => w.framing?.[p]?.notFound) && h('p', { class: 'note' }, 'The watch couldn’t be found in one of these photos. Tap it to adjust it by hand.'), h('div', { class: 'photos' },
      w.photoIds.map((p, i) => h('button', { type: 'button', 'aria-label': `Photo ${i + 1} of ${w.photoIds.length}`, onclick: guard(() => openPhoto(w, p)) }, photo(w, p, ''))),
      h('label', { class: 'more', 'aria-label': 'Add photos' }, h('span', { art: ICONS.plus }), h('input', { type: 'file', accept: 'image/*', multiple: true, onchange: guard(async (e) => {
        const ids = await store.addPhotos(await Promise.all([...e.target.files].map((x) => preparePhoto(x))));
        await store.patchWatch(id, (c) => c.photoIds.push(...ids));
        fixPhotos([await store.getWatch(id)]);
        render();
      }) })))),
    h('button', { class: 'bubble', type: 'button', 'aria-label': 'Tell Winder about this watch', art: ICONS.chat, onclick: () => chatAbout(id) }),
  ];
}

// ---------- settings ----------
async function settingsPage() {
  const s = store.settings();
  const key = h('input', { type: 'password', id: 'key', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: s.key ? 'Saved on this phone' : 'sk-ant-…' });
  return [
    h('header', { class: 'top' }, svgBtn('back', 'Back to collection', () => { location.hash = '#/'; }), h('h1', {}, 'Settings'), h('span', { class: 'round ghost' })),
    h('section', { class: 'panel' }, h('h2', {}, 'Claude key'),
      h('p', {}, 'Claude identifies your watches and searches for prices. It needs a key from your own Claude Console account, which is billed separately for what you use.'),
      h('form', { onsubmit: (e) => {
        e.preventDefault();
        const v = key.value.trim();
        if (!v.startsWith('sk-ant-') || v.startsWith('sk-ant-admin')) return toast(v.startsWith('sk-ant-admin') ? 'That is an admin key. Create a regular API key instead.' : 'A Claude key starts with sk-ant-.');
        store.saveSettings({ key: v }); toast('Key saved on this phone.'); render();
        fixBlocked = false; store.allWatches().then(fixPhotos);
      } }, h('label', { for: 'key' }, 'API key'), key, h('button', { class: 'btn' }, s.key ? 'Replace key' : 'Save key')),
      s.key && h('button', { class: 'btn quiet', type: 'button', onclick: () => { store.saveSettings({ key: '' }); toast('Key removed.'); render(); } }, 'Remove key'),
      h('p', { class: 'fine' }, h('a', { href: 'https://platform.claude.com/settings/keys', target: '_blank', rel: 'noopener noreferrer' }, 'Create a key in the Claude Console'), '. Set a monthly spending limit there too. The key is saved only on this phone, sent only to Claude, and never put in backups.'),
      s.spent > 0 && h('p', { class: 'fine' }, `Used from this phone so far: about ${s.spent < 0.01 ? 'one cent' : '$' + s.spent.toFixed(2)}.`)),
    h('section', { class: 'panel' }, h('h2', {}, 'Photos'),
      h('p', {}, 'Photos are centered, sized and straightened automatically. This does them all again, except the ones you adjusted by hand.'),
      h('button', { class: 'btn', type: 'button', onclick: guard(async () => {
        if (!s.key) return toast('Save your Claude key first.');
        const all = await store.allWatches();
        for (const w of all) await store.patchWatch(w.id, (c) => { for (const [p, f] of Object.entries(c.framing ?? {})) if (!f.hand && !f.original) f.v = 0; });
        location.hash = '#/';
        await retryPhotos();
      }) }, 'Fix all photos')),
    cloudPanel(),
    h('section', { class: 'panel' }, h('h2', {}, 'Backup file'),
      h('p', {}, 'This saves everything as one file you keep yourself. It holds every collection. Save one now and then, and before you change phones. Backups include serial numbers and photos, so keep them private.'),
      h('button', { class: 'btn', type: 'button', onclick: guard(saveBackup) }, 'Save a backup'),
      h('label', { class: 'btn quiet' }, 'Restore a backup', h('input', { type: 'file', accept: '.json,application/json', onchange: guard(async (e) => {
        const [file] = e.target.files; e.target.value = '';
        if (!file) return;
        const n = await store.importBackup(file);
        urls.clear(); store.allWatches().then(fixPhotos); toast(`Restored ${n} ${n === 1 ? 'watch' : 'watches'}.`);
      }) }))),
    h('section', { class: 'panel' }, h('h2', {}, 'Put it on your home screen'), h('p', {}, 'iPhone: open this page in Safari, tap Share, then Add to Home Screen. Do this before adding watches, because the home screen app keeps its own separate collection.'), h('p', {}, 'Android: open the Chrome menu, then Add to Home screen.')),
    h('p', { class: 'fine pad' }, `Version ${APP_VERSION}`),
  ];
}

async function saveBackup() {
  const blob = await store.exportBackup();
  const file = new File([blob], `winder-backup-${localToday()}.json`, { type: 'application/json' });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(file);
  h('a', { href: url, download: file.name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// ---------- sheets ----------
let onSheetClose;
function openSheet(heading, ...body) {
  sheet.replaceChildren(h('header', {}, h('h2', {}, heading), svgBtn('close', 'Close', () => sheet.close())), h('div', { class: 'body' }, body));
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
}
sheet.addEventListener('close', () => { setTimeout(updateWhenIdle, 1500); onSheetClose?.(); onSheetClose = undefined; sheet.replaceChildren(); });

const input = (name, label, value, props = {}) => h('label', { class: 'field' }, h('span', {}, label), h('input', { name, value: value ?? '', type: 'text', autocomplete: 'off', ...props }));
const select = (name, label, value, options) => h('label', { class: 'field' }, h('span', {}, label), h('select', { name }, options.map(([v, t]) => h('option', { value: v, selected: v === (value ?? '') }, t))));
const statusField = (v) => select('status', 'Keep it in', v, Object.entries(TABS));
const amount = (v) => { const n = Number(String(v).replace(/[^0-9.]/g, '')); return n > 0 ? n : null; };
const values = (form) => Object.fromEntries([...new FormData(form)].map(([k, v]) => [k, v.trim()]));

function openAdd() {
  const blobs = [];
  const talk = []; // chat before the watch is saved
  let facts = '';
  let extra = {};
  const previews = [];
  const abort = new AbortController();
  onSheetClose = () => { abort.abort(); previews.forEach(URL.revokeObjectURL); };

  const add = guard(async (e) => {
    const files = [...e.target.files]; e.target.value = '';
    for (const x of files.slice(0, 4 - blobs.length)) {
      const b = await preparePhoto(x);
      blobs.push(b); previews.push(URL.createObjectURL(b));
    }
    if (!abort.signal.aborted) step1();
  });
  const picker = (ic, label, props) => h('label', { class: 'pickphoto' }, h('span', { art: ICONS[ic] }), label, h('input', { type: 'file', accept: 'image/*', onchange: add, ...props }));

  function step1(error) {
    openSheet('Add a watch',
      blobs.length ? h('div', { class: 'photos' }, previews.map((u, i) => h('button', { type: 'button', 'aria-label': `Remove photo ${i + 1}`, onclick: () => { URL.revokeObjectURL(u); previews.splice(i, 1); blobs.splice(i, 1); step1(); } }, h('img', { src: u, alt: '' }), h('i', { art: ICONS.close }))))
        : h('p', {}, 'Start with a straight-on photo of the dial. A second one of the caseback makes the reference number easier to pin down.'),
      blobs.length < 4 && h('div', { class: 'pickers' }, picker('camera', 'Take a photo', { capture: 'environment' }), picker('library', 'Photo library', { multiple: true })),
      blobs.length > 0 && h('label', { class: 'field' }, h('span', {}, 'Anything you know about it? (optional)'), h('textarea', { rows: '2', placeholder: 'Model, reference, limited edition, metal…', oninput: (e) => { facts = e.target.value.trim(); } }, facts)),
      error && h('p', { class: 'alert' }, error),
      blobs.length > 0 && h('button', { class: 'btn', type: 'button', onclick: run }, 'Identify this watch'),
      h('button', { class: 'btn quiet', type: 'button', onclick: () => step3({}) }, 'Type the details myself'));
  }

  async function run() {
    const { key } = store.settings();
    if (!key) { step1('Add your Claude key in Settings first, or type the details yourself.'); return; }
    openSheet('Add a watch', h('div', { class: 'working' }, h('div', { class: 'mini on', art: movement() }), h('p', {}, 'Studying the dial'), h('small', {}, 'Keep the app open.')));
    let lib;
    try {
      lib = await ai();
      const r = await lib.identify(lib.makeClient(key), await Promise.all(blobs.map(store.toBase64)), { onCost: addCost, signal: abort.signal }, facts);
      if (abort.signal.aborted) return;
      if (!r.is_watch) step1('No watch was found in that photo. Try one with the whole dial in view.');
      else step3(r);
    } catch (e) {
      if (abort.signal.aborted) return;
      console.error(e);
      step1(lib ? lib.explain(e) : 'The connection dropped. Check your signal and try again.');
    }
  }

  function step3(r) {
    const form = h('form', { onsubmit: guard(async (e) => {
      e.preventDefault();
      const v = values(form);
      if (!v.brand && !v.model) return toast('Enter at least a brand or model.');
      const btn = $('button.btn', form); btn.disabled = true;
      try {
        const { current } = store.settings();
        const w = { id: crypto.randomUUID(), collection: store.collectionOf({ collection: current }), addedAt: new Date().toISOString(), worn: [], history: [], serviceYears: 5, ...extra, ...v, facts, chat: talk, pricePaid: amount(v.pricePaid), photoIds: await store.addPhotos(blobs) };
        await store.putWatch(w);
        navigator.storage?.persist?.();
        tab = w.status;
        if (current !== 'all') store.saveSettings({ current: w.collection });
        sheet.close();
        fixPhotos([w]);
        location.hash = `#/w/${w.id}`;
        if (store.settings().key) lookUp(w.id);
      } finally { btn.disabled = false; }
    }) },
      input('brand', 'Brand', r.brand), input('model', 'Model', r.model), input('reference', 'Reference number', r.reference), input('nickname', 'Nickname', r.nickname),
      input('acquired', 'Date acquired', '', { type: 'date', max: localToday() }), input('pricePaid', 'Price paid ($)', '', { inputmode: 'decimal' }),
      collectionField(store.collectionOf({ collection: store.settings().current })), statusField(tab),
      h('button', { class: 'btn' }, store.settings().key ? 'Save and find prices' : 'Save'));
    const swap = (a) => { for (const k of ['brand', 'model', 'reference']) form.elements[k].value = a[k]; form.elements.nickname.value = ''; };
    const discuss = () => openChat({
      talk,
      watch: () => ({ ...extra, ...values(form), pricePaid: amount(form.elements.pricePaid.value), facts }),
      photos: () => Promise.all(blobs.map(store.toBase64)),
      saveTalk: (newFacts) => { if (newFacts !== undefined) facts = newFacts; },
      apply: (c) => {
        const { addNote, ...rest } = c;
        for (const [k, v] of Object.entries(rest)) { if (form.elements[k]) form.elements[k].value = v; else extra[k] = v; }
        if (addNote) extra.notes = [extra.notes, addNote].filter(Boolean).join('\n');
      },
    });
    openSheet(r.brand ? 'Is this it?' : 'Watch details',
      r.brand && h('div', { class: 'verdict ' + r.confidence }, previews[0] && h('img', { src: previews[0], alt: 'Your photo' }), h('div', {},
        h('b', {}, { high: 'Strong match', medium: 'Likely match', low: 'Best guess' }[r.confidence]), h('p', {}, r.evidence))),
      r.better_photo && r.confidence !== 'high' && h('p', { class: 'fine' }, `To be sure: ${r.better_photo}`),
      r.alternatives?.length > 0 && h('div', { class: 'alts' }, h('h3', {}, 'It could also be'), r.alternatives.slice(0, 4).map((a) => h('button', { type: 'button', onclick: () => swap(a) }, h('b', {}, [a.brand, a.model, a.reference].filter(Boolean).join(' ')), h('span', {}, a.difference)))),
      h('button', { class: 'btn quiet talk', type: 'button', onclick: discuss }, h('span', { art: ICONS.chat }), 'Tell Winder what you know'),
      form);
  }
  step1();
}

// ---------- chat ----------
const LABELS = { brand: 'Brand', model: 'Model', reference: 'Reference', nickname: 'Nickname', acquired: 'Date acquired', pricePaid: 'Price paid', serial: 'Serial number', boxPapers: 'Box and papers', lastService: 'Last serviced', addNote: 'Add to notes' };
const shown = (k, v) => (k === 'pricePaid' ? money(v) : k === 'acquired' || k === 'lastService' ? day(v) : v);

// `about` says where the watch lives: saved on the phone, or still being added.
function openChat(about) {
  const { talk } = about;
  let busy = null; // stops the request when the chat is closed
  let error = '';
  const log = h('div', { class: 'log', role: 'log', 'aria-live': 'polite' });
  const box = h('textarea', { rows: '1', 'aria-label': 'Your message', placeholder: 'Tell me what you know', enterkeyhint: 'send' });
  const send = h('button', { class: 'round send', 'aria-label': 'Send', art: ICONS.send });

  function paint() {
    const last = talk.at(-1);
    log.replaceChildren(...[
      h('div', { class: 'msg' }, 'Tell me anything you know about this watch: the reference, a limited edition, the metal, where or when you got it. I’ll use it to get the details right.'),
      ...talk.flatMap((m) => [
        h('div', { class: 'msg' + (m.me ? ' me' : '') }, m.text),
        m.changes && h('div', { class: 'offer' },
          h('dl', {}, Object.entries(m.changes).map(([k, v]) => row(LABELS[k] ?? k, shown(k, v)))),
          m.applied ? h('p', { class: 'up' }, 'Updated ✓') : m.declined ? h('p', { class: 'fine' }, 'Not changed') : h('div', { class: 'pair' },
            h('button', { class: 'btn', type: 'button', onclick: guard(async () => { m.applied = true; paint(); await about.saveTalk(); await about.apply(m.changes); }) }, 'Update watch'),
            h('button', { class: 'btn quiet', type: 'button', onclick: guard(async () => { m.declined = true; paint(); await about.saveTalk(); }) }, 'No'))),
      ]),
      busy && h('div', { class: 'msg wait', id: 'chatwait' }, 'Thinking…'),
      !busy && last?.me && h('div', { class: 'msg bad' }, h('p', {}, error || 'This message wasn’t answered.'), h('button', { class: 'text', type: 'button', onclick: guard(answer) }, 'Try again')),
    ].filter(Boolean));
    send.disabled = !!busy;
    log.scrollTop = log.scrollHeight;
  }

  async function answer() {
    const { key } = store.settings();
    error = '';
    if (!key) { error = 'Add your Claude key in Settings first.'; paint(); return; }
    const stop = busy = new AbortController();
    paint();
    let lib;
    try {
      lib = await ai();
      const w = await about.watch();
      const r = await lib.chat(lib.makeClient(key), w, talk.slice(-24), await about.photos(), {
        onCost: addCost, signal: stop.signal,
        onSearch: () => { const el = $('#chatwait'); if (el) el.textContent = 'Checking the web…'; },
      });
      if (stop.signal.aborted) return;
      const changes = lib.usableChanges(r.changes, await about.watch(), localToday());
      talk.push({ text: r.reply, ...(Object.keys(changes).length && { changes }) });
      await about.saveTalk(r.facts);
    } catch (e) {
      if (stop.signal.aborted) return;
      console.error(e);
      error = lib ? lib.explain(e) : 'The connection dropped. Check your signal and try again.';
    } finally { if (busy === stop) busy = null; }
    paint();
  }

  const submit = guard(async () => {
    const text = box.value.trim();
    if (!text || busy) return;
    // A new message moves past any suggestion that was left open.
    for (const m of talk) if (m.changes && !m.applied) m.declined = true;
    talk.push({ me: true, text });
    box.value = ''; grow();
    await about.saveTalk();
    await answer();
  });
  const grow = () => { box.style.height = 'auto'; box.style.height = `${Math.min(box.scrollHeight + 2, 140)}px`; };
  box.addEventListener('input', grow);

  chatBox.replaceChildren(
    h('header', {}, h('h2', {}, 'About this watch'), svgBtn('close', 'Close', () => chatBox.close())), log,
    h('form', { class: 'say', onsubmit: (e) => { e.preventDefault(); submit(); } }, box, send),
    h('p', { class: 'fine center' }, 'What you type here is sent to Claude.'));
  chatBox.onclose = () => { busy?.abort(); busy = null; setTimeout(updateWhenIdle, 1500); };
  chatBox.showModal();
  paint();
}

async function chatAbout(id) {
  const w = await store.getWatch(id);
  const talk = w.chat ?? [];
  openChat({
    talk,
    watch: () => store.getWatch(id),
    photos: async () => Promise.all((await Promise.all((await store.getWatch(id)).photoIds.slice(0, 4).map(store.getPhoto))).filter(Boolean).map(store.toBase64)),
    saveTalk: (facts) => store.patchWatch(id, (c) => { c.chat = talk.slice(-60); if (facts !== undefined) c.facts = facts; }),
    apply: async ({ addNote, ...rest }) => {
      const renamed = ['brand', 'model', 'reference'].some((k) => k in rest);
      await store.patchWatch(id, (c) => {
        Object.assign(c, rest);
        if (addNote) c.notes = [c.notes, addNote].filter(Boolean).join('\n');
        if (renamed) { delete c.info; c.history = []; }
      });
      if (renamed) { toast('Updated. Looking up specs and prices again.'); lookUp(id); } else await render();
    },
  });
}

function openEdit(w, focus) {
  const form = h('form', { onsubmit: guard(async (e) => {
    e.preventDefault();
    const v = values(form);
    const renamed = ['brand', 'model', 'reference'].some((k) => v[k] !== (w[k] ?? ''));
    await store.patchWatch(w.id, (c) => {
      Object.assign(c, v, { pricePaid: amount(v.pricePaid), manualNew: amount(v.manualNew), manualResale: amount(v.manualResale), serviceYears: Number(v.serviceYears) });
      // Specs and prices belong to the old reference, so they go with it.
      if (renamed) { delete c.info; c.history = []; }
    });
    sheet.close();
    if (renamed && w.info) toast('Look up specs and prices again for the new details.');
    render();
  }) },
    input('brand', 'Brand', w.brand), input('model', 'Model', w.model), input('reference', 'Reference number', w.reference), input('nickname', 'Nickname', w.nickname), collectionField(store.collectionOf(w)), statusField(w.status),
    input('acquired', 'Date acquired', w.acquired, { type: 'date', max: localToday() }), input('pricePaid', 'Price paid ($)', w.pricePaid, { inputmode: 'decimal' }),
    input('serial', 'Serial number', w.serial), select('boxPapers', 'Box and papers', w.boxPapers, [['', 'Not set'], ['Full set', 'Full set'], ['Box only', 'Box only'], ['Papers only', 'Papers only'], ['Watch only', 'Watch only']]),
    input('lastService', 'Last serviced', w.lastService, { type: 'date', max: localToday() }), select('serviceYears', 'Service every', String(w.serviceYears ?? 5), [3, 4, 5, 6, 7, 8, 10].map((n) => [String(n), `${n} years`])),
    input('manualNew', 'My own new price ($)', w.manualNew, { inputmode: 'decimal', placeholder: 'Leave blank to use the estimate' }), input('manualResale', 'My own resale price ($)', w.manualResale, { inputmode: 'decimal', placeholder: 'Leave blank to use the estimate' }),
    h('label', { class: 'field' }, h('span', {}, 'Notes'), h('textarea', { name: 'notes', rows: '3' }, w.notes ?? '')),
    h('button', { class: 'btn' }, 'Save'));
  const del = h('button', { class: 'btn danger', type: 'button', onclick: guard(async () => {
    if (!del.dataset.sure) { del.dataset.sure = '1'; del.textContent = 'Tap again to delete for good'; return; }
    await store.deleteWatch(w); sheet.close(); location.hash = '#/'; toast('Watch deleted.');
  }) }, 'Delete this watch');
  openSheet('Edit watch', form, del);
  if (focus) form.elements[focus].focus();
}

async function openPhoto(w, id) {
  const blob = await store.getPhoto(id);
  if (!blob) return;
  const img = await openImage(blob);
  const W = img.naturalWidth, H = img.naturalHeight;
  let f = { ...(framed(w.framing?.[id]) ?? plain(W, H)) };
  let changed = false;
  const canvas = h('canvas', { width: 640, height: 640, role: 'img', 'aria-label': title(w) });
  let waiting = false;
  const paint = () => { if (!waiting) { waiting = true; requestAnimationFrame(() => { waiting = false; draw(canvas, img, f); }); } };
  const set = (patch) => { f = limit({ ...f, ...patch }, W, H); changed = true; paint(); };

  // The size slider is on a doubling scale so it feels even from end to end.
  const base = plain(W, H).r;
  const size = h('input', { type: 'range', min: '-1', max: '4', step: '0.01', oninput: () => set({ r: base / 2 ** Number(size.value) }) });
  const turn = h('input', { type: 'range', min: '-45', max: '45', step: '0.25', oninput: () => set({ angle: normAngle(quarter * 90 - Number(turn.value)) }) });
  let quarter = 0;
  const tone = h('input', { type: 'checkbox', role: 'switch', onchange: () => set({ tone: tone.checked }) });
  const backdrop = h('input', { type: 'checkbox', role: 'switch', onchange: () => set({ backdrop: backdrop.checked }) });
  const sync = () => {
    quarter = Math.round(f.angle / 90);
    turn.value = String(quarter * 90 - f.angle);
    size.value = String(Math.log2(base / f.r));
    tone.checked = !!f.tone; backdrop.checked = !!f.backdrop;
    paint();
  };

  // Drag to move, pinch to resize.
  const fingers = new Map();
  const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
  canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); fingers.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  canvas.addEventListener('pointermove', (e) => {
    const last = fingers.get(e.pointerId);
    if (!last) return;
    const before = fingers.size === 2 ? spread() : 0;
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (fingers.size === 2) { if (before > 0) { set({ r: f.r * (before / Math.max(spread(), 1)) }); size.value = String(Math.log2(base / f.r)); } return; }
    if (fingers.size > 2) return;
    const unit = f.r / ((canvas.clientWidth / 2) * 0.8);
    const dx = (e.clientX - last.x) * unit, dy = (e.clientY - last.y) * unit, a = (f.angle * Math.PI) / 180;
    set({ x: f.x - (dx * Math.cos(a) - dy * Math.sin(a)), y: f.y - (dx * Math.sin(a) + dy * Math.cos(a)) });
  });
  for (const t of ['pointerup', 'pointercancel']) canvas.addEventListener(t, (e) => fingers.delete(e.pointerId));

  const auto = h('button', { class: 'btn quiet', type: 'button', onclick: guard(async () => {
    if (!store.settings().key) return toast('Add your Claude key in Settings first.');
    auto.disabled = true; auto.textContent = 'Finding the watch…';
    try {
      const found = await findFraming(id);
      if (!found) return toast('The watch couldn’t be placed in this photo. Adjust it by hand.');
      f = found; changed = true; sync();
    } catch (e) { console.error(e); toast((await ai()).explain(e)); } finally { auto.disabled = false; auto.textContent = 'Straighten with AI'; }
  }) }, 'Straighten with AI');

  const save = async (value) => { await store.patchWatch(w.id, (c) => { (c.framing ??= {})[id] = value; }); sheet.close(); await render(); };
  openSheet('Adjust photo',
    h('div', { class: 'bezel adjust' }, h('div', { class: 'drum' }, canvas), h('div', { class: 'frame', art: bezel() })),
    h('p', { class: 'fine center' }, 'Drag to move, pinch to resize.'),
    h('label', { class: 'slide' }, h('span', {}, 'Size'), size), h('label', { class: 'slide' }, h('span', {}, 'Tilt'), turn),
    h('div', { class: 'controls' }, h('label', { class: 'rocker' }, tone, h('span', {}, 'Better light')), h('label', { class: 'rocker' }, backdrop, h('span', {}, 'Dark backdrop'))),
    h('div', { class: 'pair' }, auto, h('button', { class: 'btn quiet', type: 'button', onclick: () => { set({ angle: normAngle(f.angle - 90) }); sync(); } }, 'Turn 90°')),
    h('button', { class: 'btn', type: 'button', onclick: guard(() => (changed ? save({ ...f, hand: true }) : sheet.close())) }, 'Save'),
    h('button', { class: 'btn quiet', type: 'button', onclick: guard(() => save({ original: true })) }, 'Use the original photo'),
    w.photoIds[0] !== id && h('button', { class: 'btn quiet', type: 'button', onclick: guard(async () => { await store.patchWatch(w.id, (c) => { c.photoIds = [id, ...c.photoIds.filter((p) => p !== id)]; if (changed) (c.framing ??= {})[id] = { ...f, hand: true }; }); sheet.close(); render(); }) }, 'Show this one in the winder'),
    h('button', { class: 'btn danger', type: 'button', onclick: guard(async () => { await store.patchWatch(w.id, (c) => { c.photoIds = c.photoIds.filter((p) => p !== id); if (c.framing) delete c.framing[id]; }); await store.deletePhoto(id); sheet.close(); render(); }) }, 'Delete photo'));
  sync();
}

// ---------- screen switching ----------
let lastRoute;
let turn = 0;
const render = guard(async () => {
  const mine = ++turn;
  const route = location.hash || '#/';
  const view = route.startsWith('#/w/') ? await detail(route.slice(4)) : route === '#/settings' ? await settingsPage() : await home();
  if (mine !== turn) return; // a newer screen has already been asked for
  app.replaceChildren(...view.flat(3).filter(Boolean));
  setHands(app);
  if (route !== lastRoute) { scrollTo(0, 0); lastRoute = route; }
});
addEventListener('hashchange', () => { if (chatBox.open) chatBox.close(); if (sheet.open) sheet.close(); render(); });
setInterval(() => { if (!document.hidden) setHands(app); }, 1000);
render().then(() => store.allWatches()).then(fixPhotos).catch(console.error);
backUpSoon(3000);

// Home screen apps can stay open for days. Look for a new version whenever the
// app comes back into view, and switch to it once nothing is in progress.
let updateReady = false;
function updateWhenIdle() {
  if (updateReady && !sheet.open && !chatBox.open && !fixing.size && !cloud.busy && ![...jobs.values()].some((j) => !j.error) && location.hash !== '#/settings') location.reload();
}
if ('serviceWorker' in navigator) {
  const hadVersion = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { updateReady = hadVersion; updateWhenIdle(); });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then((reg) => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(console.error);
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  updateWhenIdle();
  backUpSoon(3000);
  // Never redraw over a sheet or a half-typed key.
  store.allWatches().then((all) => { fixPhotos(all); if (fixing.size && !sheet.open && location.hash !== '#/settings') return render(); }).catch(console.error);
});
