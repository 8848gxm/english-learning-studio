export function applyScreenshotDeletion(database: IDBDatabase, id: string): Promise<'absent' | 'pending' | 'unverified' | 'deleted'>;
