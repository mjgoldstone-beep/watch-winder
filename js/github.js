// Backs the collection up to a private GitHub repository: each photo is its own
// file, and winder.json holds the details needed to put everything back.
const DETAILS = 'winder.json';
const photoPath = (id) => `photos/${id}.jpg`;

export class GitHubError extends Error {}
const fail = (m) => { throw new GitHubError(m); };

export function connect(token, repo, send = (...a) => fetch(...a)) {
  return async function call(path, { method = 'GET', body, raw, allow = [] } = {}) {
    let r;
    try {
      r = await send(`https://api.github.com/repos/${repo}${path}`, {
        method, cache: 'no-store', body: body && JSON.stringify(body),
        headers: { Authorization: `Bearer ${token}`, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', ...(body && { 'Content-Type': 'application/json' }) },
      });
    } catch { fail('Couldn’t reach GitHub. Check your signal.'); }
    if (r.ok) return raw ? r.blob() : r.json();
    if (allow.includes(r.status)) return null;
    if (r.status === 401) fail('GitHub didn’t accept the token. It may have expired or been copied incompletely.');
    if (r.status === 404) fail('GitHub couldn’t find that repository. Check its name, and that the token was given access to it.');
    if (r.status === 429 || (r.status === 403 && (r.headers.get('retry-after') || r.headers.get('x-ratelimit-remaining') === '0'))) fail('GitHub asked Winder to slow down. It will carry on later.');
    if (r.status === 403) fail('The token can’t save files there. It needs Contents set to Read and write.');
    return fail(`GitHub had a problem (${r.status}). Try again later.`);
  };
}

// Checked before every backup, in case the repository is made public later.
async function look(call) {
  const repo = await call('');
  if (repo.private !== true) fail('That repository is public, so anyone could see your photos. Make it private on GitHub first.');
  // A brand new repository has no files yet, which GitHub reports as an error.
  const tree = await call(`/git/trees/${encodeURIComponent(repo.default_branch)}?recursive=1`, { allow: [404, 409] });
  if (tree?.truncated) fail('That repository holds too many files. Use one made just for Winder.');
  return new Map((tree?.tree ?? []).filter((f) => f.type === 'blob').map((f) => [f.path, f.sha]));
}

// The id GitHub gives a file, so an unchanged one isn't sent again.
export async function fileSha(text) {
  const bytes = new TextEncoder().encode(text);
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  const all = new Uint8Array(head.length + bytes.length);
  all.set(head); all.set(bytes, head.length);
  return [...new Uint8Array(await crypto.subtle.digest('SHA-1', all))].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const base64 = (text) => { let s = ''; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return btoa(s); };

// `known` lists the versions of winder.json this phone wrote or restored. Any
// other version came from somewhere else and is never replaced without asking.
export async function backUp(call, { watches, collections, readPhoto, known = [], onProgress = () => {} }) {
  const files = await look(call);
  const remote = files.get(DETAILS);
  if (!watches.length) return { result: remote && !known.includes(remote) ? 'other' : 'empty' };
  const text = JSON.stringify({ app: 'watch-winder', version: 1, collections, watches }, null, 1);
  const sha = await fileSha(text);
  if (remote && remote !== sha && !known.includes(remote)) return { result: 'other', remote };
  const missing = [...new Set(watches.flatMap((w) => w.photoIds))].filter((id) => !files.has(photoPath(id)));
  let done = 0;
  for (const id of missing) {
    onProgress(++done, missing.length);
    const content = await readPhoto(id);
    // 422 means the photo is there already, from an attempt that was cut off.
    if (content) await call(`/contents/${photoPath(id)}`, { method: 'PUT', body: { message: 'Add photo', content }, allow: [422] });
  }
  // Last, so the details never point at photos that aren't there yet.
  if (remote !== sha) await call(`/contents/${DETAILS}`, { method: 'PUT', body: { message: 'Update watch details', content: base64(text), ...(remote && { sha: remote }) } });
  return { result: 'saved', sha };
}

// Fetches watches that aren't on this phone. Ones that are here are left alone.
export async function fetchMissing(call, haveIds, onProgress = () => {}) {
  const files = await look(call);
  const sha = files.get(DETAILS);
  if (!sha) fail('There’s no Winder backup in that repository yet.');
  let data;
  try { data = JSON.parse(await (await call(`/git/blobs/${sha}`, { raw: true })).text()); } catch (e) { if (e instanceof GitHubError) throw e; }
  if (data?.app !== 'watch-winder' || data.version !== 1 || !Array.isArray(data.watches) || !data.watches.every((w) => typeof w?.id === 'string' && Array.isArray(w.photoIds))) fail('The backup in that repository can’t be read.');
  const watches = data.watches.filter((w) => !haveIds.includes(w.id));
  const ids = [...new Set(watches.flatMap((w) => w.photoIds))].filter((id) => files.has(photoPath(id)));
  const photos = [];
  for (const id of ids) {
    onProgress(photos.length + 1, ids.length);
    const b = await call(`/git/blobs/${files.get(photoPath(id))}`, { raw: true });
    photos.push([id, new Blob([b], { type: 'image/jpeg' })]);
  }
  return { sha, watches, photos, collections: data.collections };
}
