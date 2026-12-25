import test from 'node:test';
import assert from 'node:assert/strict';
import { collectionOf, mergeCollections } from '../js/store.js';

const list = [{ id: 'mine', name: 'My watches' }, { id: 'b', name: 'Second' }];
test('watches without a known collection stay in the first one', () => {
  assert.equal(collectionOf({}, list), 'mine');
  assert.equal(collectionOf({ collection: 'gone' }, list), 'mine');
  assert.equal(collectionOf({ collection: 'b' }, list), 'b');
});
test('restoring adds collections, keeps current names and ignores bad data', () => {
  const r = mergeCollections(list, [{ id: 'mine', name: 'Other' }, { id: 'c', name: ' Third ' }, { id: 'all', name: 'x' }, { id: 5 }, null]);
  assert.deepEqual(r, [...list, { id: 'c', name: 'Third' }]);
  assert.deepEqual(mergeCollections(list, undefined), list);
});
