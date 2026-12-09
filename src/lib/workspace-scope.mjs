const DEVICE_DATABASE = 'english-learning-studio';

export function workspaceDatabaseName(scope) {
  if (scope === 'device') return DEVICE_DATABASE;
  if (typeof scope !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(scope)) {
    throw new Error('本地工作区标识无效');
  }
  return `${DEVICE_DATABASE}-user-${scope}`;
}

export function canImportDeviceWorkspace(deviceOwnerId, userId) {
  return typeof userId === 'string' && userId.length > 0 && (!deviceOwnerId || deviceOwnerId === userId);
}

export function planDeviceImport(status, hasPersonalData) {
  if (status === 'pending') return 'copy';
  if (status === 'completed' || status === 'declined') return 'skip';
  if (status === 'accepted') return hasPersonalData ? 'ask-legacy' : 'complete';
  if (status === null) return hasPersonalData ? 'ask-first' : 'copy';
  return 'skip';
}
