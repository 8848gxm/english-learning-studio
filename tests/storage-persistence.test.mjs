import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectPersistentStorage, requestPersistentStorage } from '../src/lib/storage-persistence.mjs';

test('reports whether the browser already granted persistent storage', async () => {
  assert.equal(await inspectPersistentStorage({ persisted: async () => true }), 'protected');
  assert.equal(await inspectPersistentStorage({ persisted: async () => false }), 'available');
});

test('reports missing or failing persistence inspection without throwing', async () => {
  assert.equal(await inspectPersistentStorage(undefined), 'unsupported');
  assert.equal(await inspectPersistentStorage({}), 'unsupported');
  assert.equal(await inspectPersistentStorage({ persisted: async () => { throw new Error('denied'); } }), 'error');
});

test('requests persistent storage only through the explicit user action', async () => {
  assert.equal(await requestPersistentStorage({ persist: async () => true }), 'protected');
  assert.equal(await requestPersistentStorage({ persist: async () => false }), 'available');
  assert.equal(await requestPersistentStorage(undefined), 'unsupported');
  assert.equal(await requestPersistentStorage({ persist: async () => { throw new Error('denied'); } }), 'error');
});
