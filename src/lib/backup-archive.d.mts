import type { Book } from '../domain/models';
import type { Note, Progress, Resource } from './localStore';
export const BACKUP_FORMAT: string;
export const BACKUP_VERSION: number;
export function createBackupArchive(input:{books:Book[];notes:Note[];progress:Progress[];resources:Resource[];noteConflicts?:Array<{unitId:string;cloudNote:Note}>;progressConflicts?:Array<{unitId:string;cloudProgress:Progress}>;appVersion?:string;createdAt?:string;onProgress?:(value:{phase:string;processed:number;total:number})=>void}):Promise<{blob:Blob;manifest:Record<string,unknown>}>;
export function readBackupArchive(blob:Blob,onProgress?:(value:{phase:string;processed:number;total:number})=>void):Promise<{manifest:{format:string;formatVersion:number;createdAt:string;books:Book[];notes:Note[];progress:Progress[];noteConflicts?:Array<{unitId:string;cloudNote:Note}>;progressConflicts?:Array<{unitId:string;cloudProgress:Progress}>;resources:Array<Record<string,unknown>>};resources:Array<Resource & {size:number;crc32:string;path:string}>}>;
