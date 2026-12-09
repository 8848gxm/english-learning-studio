export function isRetryableSyncError(error, online) {
  if (!online) return false;
  const info = error && typeof error === 'object' ? error : {};
  const status = Number(info.status ?? info.statusCode);
  const message = String(info.message ?? '');
  return error instanceof TypeError || info.name === 'AuthRetryableFetchError' ||
    /failed to fetch|networkerror|network request failed/i.test(message) ||
    info.code === '40P01' || info.code === '40001' ||
    status === 0 || status === 408 || status === 429 || status >= 500;
}
