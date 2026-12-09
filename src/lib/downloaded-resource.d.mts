import type { StoredResource } from './resource-storage.mjs';
export function saveDownloadedResource(database: IDBDatabase, resource: StoredResource): Promise<boolean>;
export function confirmUploadedResource(database: IDBDatabase, expected: import('./localStore').OutboxItem): Promise<boolean>;
