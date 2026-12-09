export type StoragePersistenceStatus = 'checking' | 'protected' | 'available' | 'unsupported' | 'error';
type StoragePersistenceApi = {
  persisted?: () => Promise<boolean>;
  persist?: () => Promise<boolean>;
};
export function inspectPersistentStorage(storage: StoragePersistenceApi | undefined): Promise<Exclude<StoragePersistenceStatus, 'checking'>>;
export function requestPersistentStorage(storage: StoragePersistenceApi | undefined): Promise<Exclude<StoragePersistenceStatus, 'checking'>>;
