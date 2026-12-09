import test from 'node:test';
import assert from 'node:assert/strict';
import { isRetryableSyncError } from '../src/lib/sync-retry.mjs';

test('retries PostgreSQL concurrency conflicts while online', () => {
  assert.equal(isRetryableSyncError({code:'40P01',status:409},true),true);
  assert.equal(isRetryableSyncError({code:'40001',status:409},true),true);
  assert.equal(isRetryableSyncError({code:'23514',status:409},true),false);
  assert.equal(isRetryableSyncError({code:'42501',status:403},true),false);
  assert.equal(isRetryableSyncError({code:'40P01',status:409},false),false);
});
