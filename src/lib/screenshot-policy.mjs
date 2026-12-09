const CLOUD_SCREENSHOT_MIMES=new Set(['image/png','image/jpeg','image/webp']);
const MAX_SCREENSHOT_BYTES=30*1024*1024;

export function getScreenshotUploadError(resource){
  if(!CLOUD_SCREENSHOT_MIMES.has(resource.mime))return '云端截图仅支持 PNG、JPEG 或 WebP 格式';
  if(resource.blob.size>MAX_SCREENSHOT_BYTES)return '截图不能超过 30 MiB';
  return null;
}
