const audioExtensions = new Set(['mp3', 'm4a', 'wav', 'ogg']);
const videoExtensions = new Set(['mp4', 'mov', 'webm']);
const imageExtensions = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'avif']);

export function classifyStudyResource(file) {
  const extension = String(file?.name ?? '').split('.').pop()?.toLowerCase() ?? '';
  const mime = String(file?.type ?? '').toLowerCase();
  if (mime === 'application/pdf' || extension === 'pdf') return 'pdf';
  if (mime.startsWith('audio/') || audioExtensions.has(extension)) return 'audio';
  if (mime.startsWith('video/') || videoExtensions.has(extension)) return 'video';
  if (mime.startsWith('image/') || imageExtensions.has(extension)) return 'image';
  return null;
}
