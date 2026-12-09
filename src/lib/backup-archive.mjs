import { strFromU8, strToU8, Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipPassThrough } from 'fflate';

export const BACKUP_FORMAT = 'english-learning-studio-backup';
export const BACKUP_VERSION = 1;
const EMPTY = new Uint8Array(0);
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const MAX_CENTRAL_DIRECTORY_BYTES = 64 * 1024 * 1024;
// The current fflate streaming writer emits classic ZIP, not ZIP64.
const MAX_ZIP_BYTES = 0xfffffffe;
const MAX_ZIP_ENTRIES = 0xfffe;
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c=n; for (let k=0;k<8;k++) c=(c&1)?(0xedb88320^(c>>>1)):(c>>>1); table[n]=c>>>0; }
  return table;
})();
function crcUpdate(previous, bytes) {
  let crc=(previous^0xffffffff)>>>0;
  for(const byte of bytes) crc=CRC_TABLE[(crc^byte)&0xff]^(crc>>>8);
  return (crc^0xffffffff)>>>0;
}
function hexCrc(crc){return crc.toString(16).padStart(8,'0')}
function safeName(name){return name.normalize('NFKC').replace(/[^\p{L}\p{N}._-]+/gu,'_').slice(0,100)||'resource'}
function validTimestamp(value){return typeof value==='string'&&value.length>0&&Number.isFinite(Date.parse(value))}
function assertManifest(value){
  if(!value||value.format!==BACKUP_FORMAT||value.formatVersion!==BACKUP_VERSION)throw new Error('备份格式或版本不受支持');
  if(typeof value.appVersion!=='string'||!validTimestamp(value.createdAt))throw new Error('备份清单版本信息无效');
  if(!Array.isArray(value.books)||!Array.isArray(value.notes)||!Array.isArray(value.progress)||!Array.isArray(value.resources))throw new Error('备份缺少必要的数据清单');
  const resourceIds=new Set(),paths=new Set();
  for(const resource of value.resources){
    if(!resource||typeof resource.id!=='string'||!resource.id||typeof resource.unitId!=='string'||!resource.unitId||typeof resource.name!=='string'||!resource.name||!['pdf','audio','video','image'].includes(resource.kind)||typeof resource.mime!=='string'||!resource.mime||!validTimestamp(resource.createdAt)||!Number.isSafeInteger(resource.size)||resource.size<0||typeof resource.crc32!=='string'||!/^[0-9a-f]{8}$/.test(resource.crc32)||typeof resource.path!=='string')throw new Error('备份中的资源元数据无效');
    if(resourceIds.has(resource.id)||paths.has(resource.path)||!resource.path.startsWith('resources/')||resource.path.split('/').some(part=>part==='..'||part===''))throw new Error('备份中存在重复或不安全的资源路径');
    resourceIds.add(resource.id);paths.add(resource.path);
  }
  const bookIds=new Set(),unitIds=new Set();
  for(const book of value.books){
    if(!book||typeof book.id!=='string'||!book.id||typeof book.title!=='string'||!book.title||typeof book.author!=='string'||typeof book.level!=='string'||!Number.isFinite(book.progress)||book.progress<0||book.progress>100||!Array.isArray(book.units)||(book.updatedAt!==undefined&&!validTimestamp(book.updatedAt)))throw new Error('备份中的教材目录无效');
    if(bookIds.has(book.id))throw new Error('备份中存在重复的教材或单元 ID');bookIds.add(book.id);
    for(const unit of book.units){
      if(!unit||typeof unit.id!=='string'||!unit.id||typeof unit.title!=='string'||!unit.title||typeof unit.subtitle!=='string'||!Array.isArray(unit.lessons)||unit.lessons.some(lesson=>typeof lesson!=='string')||(unit.updatedAt!==undefined&&!validTimestamp(unit.updatedAt)))throw new Error('备份中的教材目录无效');
      if(unitIds.has(unit.id))throw new Error('备份中存在重复的教材或单元 ID');unitIds.add(unit.id);
    }
  }
  const noteIds=new Set(),noteUnits=new Set();
  for(const note of value.notes){
    if(!note||typeof note.id!=='string'||!note.id||typeof note.unitId!=='string'||!note.unitId||typeof note.body!=='string'||!validTimestamp(note.updatedAt))throw new Error('备份中的笔记数据无效');
    if(noteIds.has(note.id))throw new Error('备份中存在重复的笔记 ID');noteIds.add(note.id);noteUnits.add(note.unitId);
  }
  if(value.noteConflicts!==undefined){
    if(!Array.isArray(value.noteConflicts))throw new Error('备份中的笔记冲突数据无效');
    const units=new Set();
    for(const conflict of value.noteConflicts){
      const note=conflict?.cloudNote,unit=conflict?.unitId;
      if(typeof unit!=='string'||!unit||units.has(unit)||!noteUnits.has(unit)||!note||note.unitId!==unit||typeof note.id!=='string'||!note.id||typeof note.body!=='string'||!validTimestamp(note.updatedAt))throw new Error('备份中的笔记冲突数据无效');
      units.add(unit);
    }
  }
  const progressUnits=new Set();
  for(const row of value.progress){
    if(!row||typeof row.unitId!=='string'||!row.unitId||!Number.isInteger(row.percent)||row.percent<0||row.percent>100||!Number.isSafeInteger(row.page)||row.page<1||!validTimestamp(row.lastStudied))throw new Error('备份中的进度数据无效');
    if(progressUnits.has(row.unitId))throw new Error('备份中存在重复单元进度');progressUnits.add(row.unitId);
  }
  if(value.progressConflicts!==undefined){
    if(!Array.isArray(value.progressConflicts))throw new Error('备份中的进度冲突数据无效');
    const units=new Set();
    for(const conflict of value.progressConflicts){const unit=conflict?.unitId,row=conflict?.cloudProgress;
      if(typeof unit!=='string'||!unit||units.has(unit)||!progressUnits.has(unit)||!row||row.unitId!==unit||!Number.isInteger(row.percent)||row.percent<0||row.percent>100||!Number.isSafeInteger(row.page)||row.page<1||!validTimestamp(row.lastStudied))throw new Error('备份中的进度冲突数据无效');
      units.add(unit);
    }
  }
  return value;
}
async function checksumBlob(blob,onProgress){
  const reader=blob.stream().getReader();let crc=0,size=0;
  try{for(;;){const {value,done}=await reader.read();if(done)break;crc=crcUpdate(crc,value);size+=value.byteLength;onProgress?.(value.byteLength)}}finally{reader.releaseLock()}
  return {crc32:hexCrc(crc),size};
}

export async function createBackupArchive({books,notes,progress,resources,noteConflicts=[],progressConflicts=[],appVersion='0.1.1',createdAt=new Date().toISOString(),onProgress}){
  if(!Array.isArray(resources))throw new Error('备份缺少资源清单');
  if(resources.length+1>MAX_ZIP_ENTRIES)throw new Error('资源数量超过当前 ZIP 格式限制，未生成备份');
  let totalResourceBytes=0;
  const resourceMetadata=resources.map((resource,index)=>{
    const size=resource?.blob?.size;
    if(!Number.isSafeInteger(size)||size<0||typeof resource?.blob?.stream!=='function'||typeof resource?.name!=='string')throw new Error('备份中的资源文件无效');
    totalResourceBytes+=size;
    if(!Number.isSafeInteger(totalResourceBytes)||totalResourceBytes>MAX_ZIP_BYTES)throw new Error('资料总大小超过当前 ZIP 格式限制（约 4 GiB），未生成备份');
    return {id:resource.id,unitId:resource.unitId,name:resource.name,kind:resource.kind,mime:resource.mime,createdAt:resource.createdAt,size,crc32:'00000000',path:`resources/${String(index+1).padStart(5,'0')}-${safeName(resource.name)}`};
  });
  const manifest={format:BACKUP_FORMAT,formatVersion:BACKUP_VERSION,appVersion,createdAt,books,notes,progress,resources:resourceMetadata,noteConflicts,progressConflicts};
  assertManifest(manifest);
  const manifestBytes=strToU8(JSON.stringify(manifest));
  if(manifestBytes.length>MAX_MANIFEST_BYTES)throw new Error('备份清单超过允许大小，未生成备份');
  // Each uncompressed entry has a local header, data descriptor and central record.
  let archiveBytes=22+manifestBytes.length+92+2*strToU8('manifest.json').length;
  for(const resource of resourceMetadata)archiveBytes+=resource.size+92+2*strToU8(resource.path).length;
  if(!Number.isSafeInteger(archiveBytes)||archiveBytes>MAX_ZIP_BYTES)throw new Error('完整备份超过当前 ZIP 格式限制（约 4 GiB），未生成备份');
  let processed=0;
  for(let index=0;index<resources.length;index++){
    const resource=resources[index],{crc32,size}=await checksumBlob(resource.blob,amount=>{processed+=amount;onProgress?.({phase:'checking',processed,total:totalResourceBytes})});
    if(size!==resourceMetadata[index].size)throw new Error(`资源读取不完整：${resource.name}`);
    resourceMetadata[index].crc32=crc32;
  }
  const output=[];
  let resolveZip,rejectZip;
  const result=new Promise((resolve,reject)=>{resolveZip=resolve;rejectZip=reject});
  const zip=new Zip((error,chunk,final)=>{if(error){rejectZip(error);return}output.push(chunk);if(final)resolveZip(new Blob(output,{type:'application/zip'}))});
  const manifestFile=new ZipPassThrough('manifest.json');zip.add(manifestFile);manifestFile.push(strToU8(JSON.stringify(manifest)),true);
  processed=0;
  for(let index=0;index<resources.length;index++){
    const blob=resources[index].blob,file=new ZipPassThrough(resourceMetadata[index].path);zip.add(file);
    const reader=blob.stream().getReader();
    try{for(;;){const {value,done}=await reader.read();if(done)break;file.push(value);processed+=value.byteLength;onProgress?.({phase:'packing',processed,total:totalResourceBytes})}file.push(EMPTY,true)}finally{reader.releaseLock()}
  }
  zip.end();
  return {blob:await result,manifest};
}

// Streaming extraction alone does not notice a missing ZIP central directory.
// Check the end records first, before accepting any restored data.
async function validateZipEnd(blob){
  const fail=()=>{throw new Error('ZIP 备份不完整或目录损坏，无法恢复')};
  const start=Math.max(0,blob.size-65557),tail=new Uint8Array(await blob.slice(start).arrayBuffer()),v=new DataView(tail.buffer,tail.byteOffset,tail.byteLength);
  let end=-1;
  for(let i=tail.length-22;i>=0;i--){if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===tail.length){end=i;break}}
  if(end<0)fail();
  const disk=v.getUint16(end+4,true),centralDisk=v.getUint16(end+6,true),diskEntries=v.getUint16(end+8,true),entries=v.getUint16(end+10,true),size=v.getUint32(end+12,true),offset=v.getUint32(end+16,true);
  if(disk!==0||centralDisk!==0||diskEntries!==entries)fail();
  const endOffset=start+end;
  if(entries!==0xffff&&size!==0xffffffff&&offset!==0xffffffff){if(offset+size!==endOffset)fail();return readZipDirectory(blob,offset,size,entries)}
  if(endOffset<20)fail();
  const locatorBytes=new Uint8Array(await blob.slice(endOffset-20,endOffset).arrayBuffer()),locator=new DataView(locatorBytes.buffer,locatorBytes.byteOffset,locatorBytes.byteLength);
  if(locator.getUint32(0,true)!==0x07064b50||locator.getUint32(4,true)!==0||locator.getUint32(16,true)!==1)fail();
  const zip64Offset=locator.getBigUint64(8,true);
  if(zip64Offset>BigInt(Number.MAX_SAFE_INTEGER)||zip64Offset+56n>BigInt(endOffset-20))fail();
  const headerBytes=new Uint8Array(await blob.slice(Number(zip64Offset),Number(zip64Offset)+56).arrayBuffer()),header=new DataView(headerBytes.buffer,headerBytes.byteOffset,headerBytes.byteLength);
  if(headerBytes.length!==56||header.getUint32(0,true)!==0x06064b50||header.getBigUint64(4,true)<44n||zip64Offset+12n+header.getBigUint64(4,true)!==BigInt(endOffset-20)||header.getUint32(16,true)!==0||header.getUint32(20,true)!==0||header.getBigUint64(24,true)!==header.getBigUint64(32,true)||header.getBigUint64(48,true)+header.getBigUint64(40,true)!==zip64Offset)fail();
  const dirOffset=header.getBigUint64(48,true),dirSize=header.getBigUint64(40,true),count=header.getBigUint64(32,true);
  if(dirOffset>BigInt(Number.MAX_SAFE_INTEGER)||dirSize>BigInt(MAX_CENTRAL_DIRECTORY_BYTES)||count>BigInt(Number.MAX_SAFE_INTEGER))fail();
  return readZipDirectory(blob,Number(dirOffset),Number(dirSize),Number(count));
}

async function readZipDirectory(blob,offset,size,count){
  const fail=()=>{throw new Error('ZIP 备份不完整或目录损坏，无法恢复')};
  if(size>MAX_CENTRAL_DIRECTORY_BYTES)fail();
  const bytes=new Uint8Array(await blob.slice(offset,offset+size).arrayBuffer()),view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),files=new Map();
  let pos=0;
  for(let i=0;i<count;i++){
    if(pos+46>bytes.length||view.getUint32(pos,true)!==0x02014b50)fail();
    const nameLength=view.getUint16(pos+28,true),extraLength=view.getUint16(pos+30,true),commentLength=view.getUint16(pos+32,true),next=pos+46+nameLength+extraLength+commentLength;
    if(next>bytes.length)fail();
    const name=strFromU8(bytes.subarray(pos+46,pos+46+nameLength));
    if(!name||files.has(name))fail();
    files.set(name,view.getUint32(pos+16,true));pos=next;
  }
  if(pos!==bytes.length)fail();
  return files;
}

export async function readBackupArchive(blob,onProgress){
  if(!blob||typeof blob.stream!=='function'||typeof blob.slice!=='function'||blob.size<22)throw new Error('请选择有效的 ZIP 备份文件');
  const directory=await validateZipEnd(blob);
  const reader=blob.stream().getReader(),resources=new Map();let manifest=null,fatal=null,processed=0,seen=new Set();
  const unzip=new Unzip();unzip.register(UnzipPassThrough);unzip.register(UnzipInflate);
  unzip.onfile=file=>{
    if(fatal)return;
    const expected=file.name==='manifest.json'?null:manifest?.resources.find(r=>r.path===file.name);
    if(file.name!=='manifest.json'&&!expected){fatal=new Error('ZIP 中包含未知文件，已停止恢复');return}
    if(seen.has(file.name)){fatal=new Error('ZIP 中存在重复文件');return}seen.add(file.name);
    const chunks=[];let size=0,crc=0;
    file.ondata=(error,chunk,final)=>{
      if(fatal)return;
      if(error){fatal=error;return}size+=chunk.length;
      if(file.name==='manifest.json'&&size>MAX_MANIFEST_BYTES){fatal=new Error('备份清单超过允许大小');return}
      if(expected&&size>expected.size){fatal=new Error(`资源校验失败：${expected.name}`);return}
      crc=crcUpdate(crc,chunk);processed+=chunk.length;onProgress?.({phase:'reading',processed,total:blob.size});
      chunks.push(chunk);
      if(final){
        if(!directory.has(file.name)||directory.get(file.name)!==crc){fatal=new Error('ZIP 中央目录与文件内容不一致');return}
        if(file.name==='manifest.json'){
          try{manifest=assertManifest(JSON.parse(strFromU8(concat(chunks,size))))}catch(cause){fatal=cause instanceof Error?cause:new Error('备份清单无法读取')}
        }else{
          if(!expected){fatal=new Error('备份清单缺少该资源的描述');return}
          if(size!==expected.size||hexCrc(crc)!==expected.crc32){fatal=new Error(`资源校验失败：${expected.name}`);return}
          resources.set(expected.id,{...expected,blob:new Blob(chunks,{type:expected.mime})});
        }
      }
    };
    file.start();
  };
  try{for(;;){const {value,done}=await reader.read();if(done)break;unzip.push(value);if(fatal)throw fatal}unzip.push(EMPTY,true);if(fatal)throw fatal}
  catch(error){try{await reader.cancel()}catch{}reader.releaseLock();throw error instanceof Error?error:new Error('ZIP 文件损坏，无法恢复')}
  reader.releaseLock();
  if(!manifest)throw new Error('ZIP 中找不到有效的备份清单');
  if(seen.size!==manifest.resources.length+1||seen.size!==directory.size)throw new Error('备份缺少一个或多个资源文件');
  return {manifest,resources:manifest.resources.map(item=>{const resource=resources.get(item.id);if(!resource)throw new Error(`缺少资源文件：${item.name}`);return resource})};
}

function concat(chunks,size){const result=new Uint8Array(size);let offset=0;for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length}return result}
