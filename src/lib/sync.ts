import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Note, Progress, Resource, OutboxItem } from './localStore';
import { isNoteConflict } from './note-conflict.mjs';
import { isProgressConflict } from './progress-conflict.mjs';
import type { Book } from '../domain/models';
import { mergeBookCatalog, mergeLatestByUnit, nextMonotonicTimestamp } from './merge-data.mjs';
import { getScreenshotUploadError } from './screenshot-policy.mjs';
import { readCloudRows } from './read-cloud-rows.mjs';

export { getScreenshotUploadError } from './screenshot-policy.mjs';

export type SyncConfig={url:string; key:string};
export function makeClient(config:SyncConfig):SupabaseClient { if(typeof window!=='undefined'&&!window.isSecureContext)throw new Error('当前地址不安全，请使用 HTTPS 或本机 localhost 配置云端');return createClient(config.url,config.key,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}}); }
function throwSyncError(result:{error:unknown;status?:number}) {
  if(!result.error)return;
  if(result.status!==undefined&&typeof result.error==='object'&&result.error!==null)Object.assign(result.error,{status:result.status});
  throw result.error;
}
function assertExpectedUser(actualUserId:string|undefined, expectedUserId?:string) {
  if(expectedUserId && actualUserId!==expectedUserId) throw new Error('云端账号已切换，已停止本次同步');
}
function legacyScreenshotStoragePath(userId:string,resourceId:string,name:string) {
  return `${userId}/${resourceId}-${name.replace(/[^\p{L}\p{N}._-]/gu,'_')}`;
}
function screenshotStoragePath(userId:string,resourceId:string) { return `${userId}/${resourceId}`; }
// JSONB does not preserve object-key order; compare values without treating
// a different serialization order as an edit. Array order remains meaningful.
function canonicalJson(value:unknown):string {
  if(Array.isArray(value))return `[${value.map(canonicalJson).join(',')}]`;
  if(value && typeof value==='object')return `{${Object.entries(value as Record<string,unknown>).filter(([,v])=>v!==undefined).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>`${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
  return JSON.stringify(value)??'null';
}
function sameInstant(a:string,b:string) {const x=Date.parse(a),y=Date.parse(b);return Number.isFinite(x)&&Number.isFinite(y)?x===y:a===b;}


export async function syncStudyData(client:SupabaseClient, notes:Note[], progress:Progress[], books:Book[] = [], knownAttachmentIds:Set<string> = new Set(), expectedUserId?:string, deletedAttachmentIds:Set<string> = new Set(), pending:OutboxItem[] = []) {
  const {data:{user},error:authError}=await client.auth.getUser(); if(authError) throw authError; if(!user) throw new Error('请先登录');
  assertExpectedUser(user.id,expectedUserId);
  const [beforeNotes,beforeProgress,beforeBooks]=await Promise.all([readCloudRows(client,'study_notes','id,unit_id,body,updated_at','unit_id',user.id),readCloudRows(client,'unit_progress','unit_id,percent,page,last_studied','unit_id',user.id),readCloudRows(client,'study_books','book_id,payload,updated_at','book_id',user.id)]);
  const cloudNotes=beforeNotes.map(row=>({id:row.id,unitId:row.unit_id,body:row.body,updatedAt:row.updated_at}));
  const notesByUnit=new Map(cloudNotes.map(n=>[n.unitId,n]));
  const localByUnit=new Map(mergeLatestByUnit([],notes,'unitId','updatedAt').map(note=>[note.unitId,note]));
  const heldUnits=new Set(pending.filter(item=>item.kind==='note'&&item.unitId&&isNoteConflict(item,localByUnit.get(item.unitId),notesByUnit.get(item.unitId),localByUnit.get(item.unitId))).map(item=>item.unitId));
  const mergedNotes=mergeLatestByUnit(cloudNotes,notes.filter(note=>!heldUnits.has(note.unitId)),'unitId','updatedAt').filter(n=>{const old=notesByUnit.get(n.unitId);return !old||n.body!==old.body||!sameInstant(n.updatedAt,old.updatedAt)}).map(n=>({id:`${user.id}:${n.unitId}`,unit_id:n.unitId,body:n.body,updated_at:n.updatedAt,user_id:user.id}));
  const rejectedNoteUnits:string[]=[];
  for(const note of mergedNotes){
    const old=notesByUnit.get(note.unit_id);
    const updatedAt=old&&Date.parse(note.updated_at)<=Date.parse(old.updatedAt)?nextMonotonicTimestamp(old.updatedAt,0,Date.parse(note.updated_at)):note.updated_at;
    const result=await client.rpc('write_study_note_if_unchanged',{p_unit_id:note.unit_id,p_body:note.body,p_updated_at:updatedAt,p_expected_exists:Boolean(old),p_expected_body:old?.body??null,p_expected_updated_at:old?.updatedAt??null});
    if(result.error?.code==='PGRST202')throw new Error('云端缺少笔记同步所需的 007 迁移，请先备份并运行最新初始化 SQL；本地数据已保留');
    throwSyncError(result);
    if(result.data===false)rejectedNoteUnits.push(note.unit_id);
    else if(result.data!==true)throw new Error('云端笔记条件写入返回了无效结果，本地数据已保留');
  }
  const cloudProgress=beforeProgress.map(row=>({unitId:row.unit_id,percent:row.percent,page:row.page,lastStudied:row.last_studied}));
  const progressByUnit=new Map(cloudProgress.map(p=>[p.unitId,p]));
  const localProgressByUnit=new Map(progress.map(item=>[item.unitId,item]));
  const heldProgressUnits=new Set(pending.filter(item=>item.kind==='progress'&&item.unitId&&isProgressConflict(item,localProgressByUnit.get(item.unitId),progressByUnit.get(item.unitId),localProgressByUnit.get(item.unitId))).map(item=>item.unitId));
  const mergedProgress=mergeLatestByUnit(cloudProgress,progress.filter(item=>!heldProgressUnits.has(item.unitId)),'unitId','lastStudied').filter(p=>{const old=progressByUnit.get(p.unitId);return !old||p.percent!==old.percent||p.page!==old.page||!sameInstant(p.lastStudied,old.lastStudied)}).map(p=>({unit_id:p.unitId,percent:p.percent,page:p.page,last_studied:p.lastStudied,user_id:user.id}));
  const rejectedProgressUnits:string[]=[];
  for(const item of mergedProgress){
    const old=progressByUnit.get(item.unit_id);
    const lastStudied=old&&Date.parse(item.last_studied)<=Date.parse(old.lastStudied)?nextMonotonicTimestamp(old.lastStudied,0,Date.parse(item.last_studied)):item.last_studied;
    const result=await client.rpc('write_unit_progress_if_unchanged',{p_unit_id:item.unit_id,p_percent:item.percent,p_page:item.page,p_last_studied:lastStudied,p_expected_exists:Boolean(old),p_expected_percent:old?.percent??null,p_expected_page:old?.page??null,p_expected_last_studied:old?.lastStudied??null});
    if(result.error?.code==='PGRST202')throw new Error('云端缺少进度同步所需的 010 迁移，请先备份并运行最新初始化 SQL；本地数据已保留');
    throwSyncError(result);
    if(result.data===false)rejectedProgressUnits.push(item.unit_id);
    else if(result.data!==true)throw new Error('云端进度条件写入返回了无效结果，本地数据已保留');
  }
  const cloudBooks=beforeBooks.map(row=>({...row.payload,updatedAt:row.updated_at} as Book));
  const mergedBooks=mergeBookCatalog(cloudBooks,books).map(book=>book.updatedAt?book:{...book,updatedAt:new Date().toISOString()});
  const booksById=new Map(cloudBooks.map(book=>[book.id,book]));
  const changedBooks=mergedBooks.filter(book=>{const old=booksById.get(book.id);if(!old)return true;const {updatedAt:time,...content}=book,{updatedAt:oldTime,...oldContent}=old;return !sameInstant(time??'',oldTime??'')||canonicalJson(content)!==canonicalJson(oldContent)});
  if(changedBooks.length){const rows=changedBooks.map(book=>({user_id:user.id,book_id:book.id,payload:book,updated_at:book.updatedAt}));const result=await client.from('study_books').upsert(rows,{onConflict:'user_id,book_id'});throwSyncError(result);}
  const [finalNotes,finalProgress,finalBooks,cloudAttachments]=await Promise.all([readCloudRows(client,'study_notes','id,unit_id,body,updated_at','unit_id',user.id),readCloudRows(client,'unit_progress','unit_id,percent,page,last_studied','unit_id',user.id),readCloudRows(client,'study_books','book_id,payload,updated_at','book_id',user.id),readCloudRows(client,'study_attachments','id,unit_id,path,name,mime,created_at','id',user.id)]);
  const attachments=await Promise.all(cloudAttachments.filter(row=>!knownAttachmentIds.has(row.id)&&!deletedAttachmentIds.has(row.id)).map(async row=>{const {data,error}=await client.storage.from('study-screenshots').download(row.path);if(error)throw error;return {id:row.id,unitId:row.unit_id,name:row.name,kind:'image' as const,mime:row.mime,blob:data,createdAt:row.created_at};}));
  for(const unitId of rejectedNoteUnits)if(!finalNotes.some(note=>note.unit_id===unitId)||!pending.some(item=>item.kind==='note'&&item.unitId===unitId))throw new Error('云端笔记在同步期间发生变化，本地数据已保留，请重新同步');
  for(const unitId of rejectedProgressUnits)if(!finalProgress.some(row=>row.unit_id===unitId)||!pending.some(item=>item.kind==='progress'&&item.unitId===unitId))throw new Error('云端进度在同步期间发生变化，本地数据已保留，请重新同步');
  return {notes:finalNotes,progress:finalProgress,books:finalBooks.map(row=>({...row.payload,updatedAt:row.updated_at} as Book)),attachments,rejectedNoteUnits,rejectedProgressUnits};
}
export async function uploadScreenshot(client:SupabaseClient,resource:Resource,expectedUserId?:string) {
  const validationError=getScreenshotUploadError(resource);if(validationError)throw new Error(validationError);
  const {data:{user},error:authError}=await client.auth.getUser();if(authError)throw authError;if(!user)throw new Error('请先登录');assertExpectedUser(user.id,expectedUserId);
  if(!/^[A-Za-z0-9_-]+$/.test(resource.id))throw new Error('无法安全定位待上传的云端截图');
  const selected=await client.from('study_attachments').select('path').eq('id',resource.id).eq('user_id',user.id).maybeSingle();throwSyncError(selected);
  const path=selected.data?.path??screenshotStoragePath(user.id,resource.id);
  if(typeof path!=='string'||!new RegExp(`^${user.id}/${resource.id}(?:-|$)`).test(path)||path.slice(user.id.length+1).includes('/'))throw new Error('云端截图路径与记录不匹配，已保留同步队列');
  const upload=await client.storage.from('study-screenshots').upload(path,resource.blob,{upsert:true,contentType:resource.mime});throwSyncError(upload);
  const record=await client.from('study_attachments').upsert({id:resource.id,unit_id:resource.unitId,path,name:resource.name,mime:resource.mime,user_id:user.id},{onConflict:'user_id,id'});
  if(record.error && record.error.code==='23514'){
    // A deletion gate can reject metadata after Storage accepted the upload.
    // Clean only when this exact account/id has a confirmed deletion marker.
    const marker=await client.from('study_attachment_deletions').select('deleted_at').eq('user_id',user.id).eq('attachment_id',resource.id).maybeSingle();
    if(marker.error && !['42P01','PGRST205'].includes(marker.error.code))throwSyncError(marker);
    if(!marker.error && marker.data?.deleted_at){
      const {data:{user:currentUser},error:currentError}=await client.auth.getUser();
      if(currentError)throw currentError;
      assertExpectedUser(currentUser?.id,user.id);
      const cleanup=await client.storage.from('study-screenshots').remove([path]);throwSyncError(cleanup);
    }
  }
  throwSyncError(record);
  const legacyPath=legacyScreenshotStoragePath(user.id,resource.id,resource.name);
  if(legacyPath!==path){const cleanup=await client.storage.from('study-screenshots').remove([legacyPath]);if(cleanup.error)throw cleanup.error;}
}

export async function deleteScreenshot(client:SupabaseClient, resourceId:string,expectedUserId?:string,resourceName?:string) {
  const {data:{user},error:authError}=await client.auth.getUser();if(authError)throw authError;if(!user)throw new Error('请先登录');assertExpectedUser(user.id,expectedUserId);
  if(!/^[A-Za-z0-9_-]+$/.test(resourceId))throw new Error('无法安全定位待删除的云端截图，请保留同步队列并检查截图标识');
  const marker=await client.rpc('mark_screenshot_deleted',{p_attachment_id:resourceId});
  if(marker.error && ['PGRST202','42883'].includes(marker.error.code))throw new Error('云端尚未更新截图同步结构，请先在 Supabase 运行项目迁移 006');
  throwSyncError(marker);
  const {data:{user:currentUser},error:currentError}=await client.auth.getUser();if(currentError)throw currentError;assertExpectedUser(currentUser?.id,user.id);
  const selected=await client.from('study_attachments').select('path').eq('id',resourceId).eq('user_id',user.id).maybeSingle();throwSyncError(selected);const record=selected.data;
  if(!record&&!resourceName)return;
  const paths=record?[record.path]:resourceName?[screenshotStoragePath(user.id,resourceId),legacyScreenshotStoragePath(user.id,resourceId,resourceName)]:[];
  if(paths.some(path=>typeof path!=='string'||!new RegExp(`^${user.id}/${resourceId}(?:-|$)`).test(path)||path.slice(user.id.length+1).includes('/')))throw new Error('云端截图路径与记录不匹配，已保留同步队列');
  if(paths.length){const {error:storageError}=await client.storage.from('study-screenshots').remove([...new Set(paths)]);if(storageError)throw storageError;}
  if(!record)return;
  const deleted=await client.from('study_attachments').delete().eq('id',resourceId).eq('user_id',user.id);throwSyncError(deleted);
}
