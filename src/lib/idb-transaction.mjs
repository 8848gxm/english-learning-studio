export function readwriteTransaction(database, storeNames, work, result, fallbackMessage) {
  return new Promise((resolve, reject) => {
    let transaction;
    try {
      transaction = database.transaction(storeNames, 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }

    let settled = false;
    const rejectOnce = error => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const fail = error => {
      try { transaction.abort(); } catch { /* The transaction may already be inactive. */ }
      rejectOnce(error);
    };

    transaction.oncomplete = () => {
      if (settled) return;
      try {
        const value = result();
        settled = true;
        resolve(value);
      } catch (error) {
        rejectOnce(error);
      }
    };
    transaction.onerror = () => rejectOnce(transaction.error ?? new Error(fallbackMessage));
    transaction.onabort = () => rejectOnce(transaction.error ?? new Error(fallbackMessage));

    try {
      work(transaction, fail);
    } catch (error) {
      fail(error);
    }
  });
}
