import test from 'node:test';
import assert from 'node:assert/strict';
import { readwriteTransaction } from '../src/lib/idb-transaction.mjs';

function fakeDatabase() {
  const committed = [];
  let abortCalls = 0;
  return {
    committed,
    get abortCalls() { return abortCalls; },
    transaction() {
      let aborted = false;
      const staged = [];
      const tx = {
        error: null,
        oncomplete: null,
        onerror: null,
        onabort: null,
        abort() {
          if (aborted) return;
          aborted = true;
          abortCalls++;
          queueMicrotask(() => tx.onabort?.());
        },
        objectStore(name) {
          return {
            put(value) {
              if (value?.invalid) throw value.invalid;
              staged.push({ name, value });
              return {};
            },
          };
        },
      };
      setTimeout(() => {
        if (aborted) return;
        committed.push(...staged);
        tx.oncomplete?.();
      }, 0);
      return tx;
    },
  };
}

test('aborts the whole write when a later synchronous put throws', async () => {
  const database = fakeDatabase();
  const expected = new DOMException('Uncloneable test value', 'DataCloneError');

  await assert.rejects(
    readwriteTransaction(database, ['notes', 'outbox'], tx => {
      tx.objectStore('notes').put({ id: 'note-1', body: 'saved first' });
      tx.objectStore('outbox').put({ invalid: expected });
    }, () => undefined, 'write failed'),
    error => error === expected,
  );
  await new Promise(resolve => setTimeout(resolve, 5));

  assert.equal(database.abortCalls, 1);
  assert.deepEqual(database.committed, []);
});

test('resolves only after all writes commit', async () => {
  const database = fakeDatabase();
  const result = await readwriteTransaction(database, ['notes', 'outbox'], tx => {
    tx.objectStore('notes').put({ id: 'note-1' });
    tx.objectStore('outbox').put({ id: 'note:unit-1' });
  }, () => 'committed', 'write failed');

  assert.equal(result, 'committed');
  assert.equal(database.abortCalls, 0);
  assert.deepEqual(database.committed.map(write => write.name), ['notes', 'outbox']);
});
