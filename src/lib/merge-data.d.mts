export function mergeLatestByUnit<T extends object, K extends keyof T, F extends keyof T>(cloudRows: T[], localRows: T[], unitField: K, timeField: F): T[];
export function nextMonotonicTimestamp(previousTime?: string, lastGenerated?: number, now?: number): string;
export function normalizePageNumber(value: number): number;
export function matchesOutboxSnapshot(current: {revision?: string;updatedAt:string}|undefined, expected: {revision?: string;updatedAt:string}|undefined): boolean;
export function mergeBookCatalog<T extends {id:string;updatedAt?:string;units?:Array<{id:string;updatedAt?:string}>}>(cloudBooks:T[],localBooks:T[]):T[];
