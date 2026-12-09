import type { Resource } from './localStore';
export type StoredResource=Omit<Resource,'blob'>&{blob:Blob|ArrayBuffer};
export const MAX_BUFFER_FALLBACK_BYTES:number;
export function isBlobStorageError(error:unknown):boolean;
export function toBufferedResources(resources:Resource[]):Promise<StoredResource[]>;
export function fromStoredResource(item:StoredResource):Resource;
