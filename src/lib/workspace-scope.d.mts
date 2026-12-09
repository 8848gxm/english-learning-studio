export function workspaceDatabaseName(scope: string): string;
export function canImportDeviceWorkspace(deviceOwnerId: string | null, userId: string): boolean;
export function planDeviceImport(status: string | null, hasPersonalData: boolean): 'copy' | 'skip' | 'ask-legacy' | 'ask-first' | 'complete';
