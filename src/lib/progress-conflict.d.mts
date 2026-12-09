import type { Progress, OutboxItem } from './localStore';
export function isProgressConflict(item:OutboxItem,local:Progress|undefined,cloud:Progress|undefined,before:Progress|undefined):boolean;
