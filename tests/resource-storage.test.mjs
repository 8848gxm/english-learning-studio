import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fromStoredResource, isBlobStorageError, toBufferedResources, MAX_BUFFER_FALLBACK_BYTES } from '../src/lib/resource-storage.mjs';

test('fallback preserves bytes and type, and legacy Blob remains readable', async () => {
  for (const mime of ['application/pdf','audio/wav','video/mp4','image/png']) {
    const input = Buffer.from(`binary fixture ${mime}\0\xff`);
    const original = { mime, blob:new Blob([input], {type:mime}) };
    assert.equal(fromStoredResource(original), original);
    const [stored] = await toBufferedResources([original]);
    const restored = fromStoredResource(stored);
    assert.equal(restored.blob.type, mime);
    const hash = value => createHash('sha256').update(value).digest('hex');
    assert.equal(hash(Buffer.from(await restored.blob.arrayBuffer())), hash(input));
  }
});

test('fallback rejects oversized or corrupt resources and unrelated errors', async () => {
  await assert.rejects(toBufferedResources([{blob:new Blob([new Uint8Array(MAX_BUFFER_FALLBACK_BYTES + 1)])}]), /32 MiB/);
  assert.throws(() => fromStoredResource({blob:null}), /格式无效/);
  assert.equal(isBlobStorageError({name:'QuotaExceededError',message:'preparing Blob/File data'}), false);
  assert.equal(isBlobStorageError({name:'UnknownError',message:'Error preparing Blob/File data to be stored in object store'}), true);
});
