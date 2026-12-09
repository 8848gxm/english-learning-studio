export async function inspectPersistentStorage(storage) {
  if (!storage || typeof storage.persisted !== 'function') return 'unsupported';
  try {
    return await storage.persisted() ? 'protected' : 'available';
  } catch {
    return 'error';
  }
}

export async function requestPersistentStorage(storage) {
  if (!storage || typeof storage.persist !== 'function') return 'unsupported';
  try {
    return await storage.persist() ? 'protected' : 'available';
  } catch {
    return 'error';
  }
}
