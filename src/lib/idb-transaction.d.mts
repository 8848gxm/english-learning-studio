export function readwriteTransaction<T>(
  database: IDBDatabase,
  storeNames: string | string[],
  work: (transaction: IDBTransaction, fail: (error: unknown) => void) => void,
  result: () => T,
  fallbackMessage: string,
): Promise<T>;
