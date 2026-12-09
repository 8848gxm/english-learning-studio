import { readwriteTransaction } from './idb-transaction.mjs';
import { matchesOutboxSnapshot } from './merge-data.mjs';

// Check the current state in the same transaction as the insert. A sync
// snapshot may predate a local restore or a pending screenshot deletion.
export function saveDownloadedResource(database, resource) {
  let inserted = false;
  return readwriteTransaction(database, ['resources', 'outbox'], (tx, fail) => {
    const resources = tx.objectStore('resources');
    const current = resources.get(resource.id);
    const deletion = tx.objectStore('outbox').get(`delete-attachment:${resource.id}`);
    let remaining = 2;
    const ready = () => {
      if (--remaining !== 0) return;
      try {
        if (!current.result && !deletion.result) {
          const write=resources.add({ ...resource, cloudConfirmed: true });
          write.onerror=()=>fail(write.error??new Error('云端截图写入失败'));
          inserted = true;
        }
      } catch (error) { fail(error); }
    };
    current.onsuccess = ready;
    deletion.onsuccess = ready;
    current.onerror = () => fail(current.error ?? new Error('读取本地文件失败'));
    deletion.onerror = () => fail(deletion.error ?? new Error('读取删除队列失败'));
  }, () => inserted, '云端截图保存失败');
}

// The confirmation and queue removal must refer to the exact uploaded revision.
// A newer upload or a concurrent local deletion must never be marked complete.
export function confirmUploadedResource(database, expected) {
  let confirmed = false;
  return readwriteTransaction(database, ['resources', 'outbox'], (tx, fail) => {
    const resources = tx.objectStore('resources'), outbox = tx.objectStore('outbox');
    const id = expected.id.slice('resource:'.length);
    const current = resources.get(id), queued = outbox.get(expected.id);
    let remaining = 2;
    const ready = () => {
      if (--remaining) return;
      try {
        if (!current.result || current.result.kind !== 'image' || !matchesOutboxSnapshot(queued.result, expected)) return;
        resources.put({ ...current.result, cloudConfirmed: true });
        outbox.delete(expected.id);
        confirmed = true;
      } catch (error) { fail(error); }
    };
    for (const request of [current, queued]) {
      request.onsuccess = ready;
      request.onerror = () => fail(request.error ?? new Error('截图同步状态读取失败'));
    }
  }, () => confirmed, '截图同步确认失败');
}
