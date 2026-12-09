import { readwriteTransaction } from './idb-transaction.mjs';

// A remote marker alone does not prove an arbitrary local file is safe to remove.
// Reconciliation is opt-in: the caller must first establish cloudConfirmed.
export function applyScreenshotDeletion(database, id) {
  let outcome = 'absent';
  return readwriteTransaction(database, ['resources', 'outbox'], (tx, fail) => {
    const resources = tx.objectStore('resources');
    const outbox = tx.objectStore('outbox');
    const current = resources.get(id);
    const upload = outbox.get(`resource:${id}`);
    const deletion = outbox.get(`delete-attachment:${id}`);
    let remaining = 3;
    const ready = () => {
      if (--remaining) return;
      try {
        const resource = current.result;
        if (!resource) return;
        if (upload.result || deletion.result) { outcome = 'pending'; return; }
        if (resource.kind !== 'image' || resource.cloudConfirmed !== true) { outcome = 'unverified'; return; }
        resources.delete(id);
        outcome = 'deleted';
      } catch (error) { fail(error); }
    };
    for (const request of [current, upload, deletion]) {
      request.onsuccess = ready;
      request.onerror = () => fail(request.error ?? new Error('本地截图状态读取失败'));
    }
  }, () => outcome, '处理截图删除标记失败');
}
