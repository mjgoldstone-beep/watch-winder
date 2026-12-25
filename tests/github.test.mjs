import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { connect, backUp, fetchMissing, fileSha } from '../js/github.js';

const gitSha = (b) => createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
// A small stand-in for GitHub that keeps files in memory.
function hub({ isPrivate = true } = {}) {
  const h = { files: new Map(), puts: [], isPrivate, failPut: 0 };
  const reply = (status, body) => new Response(body instanceof Buffer ? body : JSON.stringify(body), { status });
  h.call = connect('tok', 'me/box', async (url, o) => {
    assert.equal(o.headers.Authorization, 'Bearer tok');
    const p = url.replace('https://api.github.com/repos/me/box', '');
    if (h.status) return reply(h.status, {});
    if (p === '') return reply(200, { private: h.isPrivate, default_branch: 'main' });
    if (p.startsWith('/git/trees/')) return h.files.size ? reply(200, { tree: [...h.files].map(([path, b]) => ({ path, type: 'blob', sha: gitSha(b) })) }) : reply(409, {});
    if (p.startsWith('/git/blobs/')) return reply(200, [...h.files.values()].find((b) => gitSha(b) === p.slice(11)));
    const path = p.replace('/contents/', ''); const b = JSON.parse(o.body); const old = h.files.get(path);
    if (h.failPut && h.puts.length + 1 === h.failPut) return reply(500, {});
    if (old && b.sha !== gitSha(old)) return reply(b.sha ? 409 : 422, {});
    h.files.set(path, Buffer.from(b.content, 'base64')); h.puts.push(path);
    return reply(201, {});
  });
  return h;
}
const data = (over) => ({ watches: [{ id: 'a', brand: 'Señor ✓', photoIds: ['p1', 'p2'] }], collections: [{ id: 'mine', name: 'Mine' }], readPhoto: async (id) => btoa(`photo ${id}`), ...over });

test('first backup sends every photo, then the details; an unchanged one sends nothing', async () => {
  const h = hub();
  const r = await backUp(h.call, data());
  assert.deepEqual(h.puts, ['photos/p1.jpg', 'photos/p2.jpg', 'winder.json']);
  assert.equal(r.sha, gitSha(h.files.get('winder.json')));
  await backUp(h.call, data({ known: [r.sha] }));
  assert.equal(h.puts.length, 3);
  await backUp(h.call, data({ known: [r.sha], watches: [{ id: 'a', brand: 'X', photoIds: ['p1', 'p3'] }] }));
  assert.deepEqual(h.puts.slice(3), ['photos/p3.jpg', 'winder.json']);
  assert.ok(h.files.has('photos/p2.jpg'));
});
test('a public repository is refused before anything is sent', async () => {
  const h = hub({ isPrivate: false });
  await assert.rejects(backUp(h.call, data()), /public/);
  assert.equal(h.puts.length, 0);
});
test('a backup from elsewhere, or an empty phone, never replaces what is there', async () => {
  const h = hub(); await backUp(h.call, data());
  assert.equal((await backUp(h.call, data({ watches: [{ id: 'z', photoIds: [] }] }))).result, 'other');
  assert.equal((await backUp(h.call, data({ watches: [] }))).result, 'other');
  assert.equal((await backUp(h.call, data({ watches: [], known: [gitSha(h.files.get('winder.json'))] }))).result, 'empty');
  assert.equal(h.puts.length, 3);
});
test('a backup that was cut off carries on where it stopped', async () => {
  const h = hub(); h.failPut = 2;
  await assert.rejects(backUp(h.call, data()), /500/);
  assert.ok(!h.files.has('winder.json'));
  h.failPut = 0; await backUp(h.call, data());
  assert.deepEqual(h.puts, ['photos/p1.jpg', 'photos/p2.jpg', 'winder.json']);
});
test('restoring returns only what is missing, with its photos intact', async () => {
  const h = hub(); await backUp(h.call, data());
  const r = await fetchMissing(h.call, []);
  assert.equal(r.watches[0].brand, 'Señor ✓');
  assert.equal(await r.photos[1][1].text(), 'photo p2');
  assert.equal((await fetchMissing(h.call, ['a'])).photos.length, 0);
  await assert.rejects(fetchMissing(hub().call, []), /no Winder backup/);
});
test('problems are explained in plain words', async () => {
  for (const [status, words] of [[401, /token/], [404, /couldn’t find/], [403, /Read and write/], [429, /slow down/]]) {
    const h = hub(); h.status = status;
    await assert.rejects(backUp(h.call, data()), words);
  }
  assert.equal(await fileSha('é'), gitSha(Buffer.from('é')));
});
