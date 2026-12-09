import type { Note, OutboxItem } from './localStore';
export function isNoteConflict(item:OutboxItem, local:Note|undefined, cloud:Note|undefined, before:Note|undefined):boolean;
