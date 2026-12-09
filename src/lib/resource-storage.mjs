// Preserve native Blob records by default. Some WebKit data stores reject
// Blob/File objects even though ArrayBuffer storage works.
export const MAX_BUFFER_FALLBACK_BYTES=32*1024*1024;
export function isBlobStorageError(error){
  return error?.name==='UnknownError'&&/preparing blob\/file data|preparing blob data/i.test(String(error?.message??''));
}
export async function toBufferedResources(resources){
  const total=resources.reduce((sum,item)=>sum+item.blob.size,0);
  if(!Number.isSafeInteger(total)||total>MAX_BUFFER_FALLBACK_BYTES)throw new Error('当前浏览器无法直接保存文件，备用存储一次最多支持 32 MiB；请使用普通浏览模式或其他浏览器');
  const converted=[];
  for(const item of resources)converted.push({...item,blob:await item.blob.arrayBuffer()});
  return converted;
}
export function fromStoredResource(item){
  if(item?.blob instanceof Blob)return item;
  if(item?.blob instanceof ArrayBuffer)return {...item,blob:new Blob([item.blob],{type:item.mime})};
  throw new Error('本地资料格式无效，原始数据已保留');
}
