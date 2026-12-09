import type { Book } from '../domain/models';
import { matchesOutboxSnapshot, mergeBookCatalog, mergeLatestByUnit, nextMonotonicTimestamp } from './merge-data.mjs';
import { readwriteTransaction } from './idb-transaction.mjs';
import { saveDownloadedResource, confirmUploadedResource } from './downloaded-resource.mjs';
import { applyScreenshotDeletion } from './apply-screenshot-deletion.mjs';
import { workspaceDatabaseName } from './workspace-scope.mjs';
import { getScreenshotUploadError } from './screenshot-policy.mjs';
import { randomId } from './random-id.mjs';
import { isNoteConflict } from './note-conflict.mjs';
import { isProgressConflict } from './progress-conflict.mjs';
import { fromStoredResource, isBlobStorageError, toBufferedResources, type StoredResource } from './resource-storage.mjs';

export type Resource = { id: string; unitId: string; name: string; kind: 'pdf'|'audio'|'video'|'image'; mime: string; blob: Blob; createdAt: string; cloudConfirmed?: boolean };
export type Note = { id: string; unitId: string; body: string; updatedAt: string };
export type Progress = { unitId: string; percent: number; page: number; lastStudied: string };
export type OutboxItem = { id: string; kind: 'note'|'progress'|'resource'|'delete-attachment'|'catalog'; unitId?: string; resourceName?: string; updatedAt: string; revision?: string; noteConflict?:Note; noteBase?:Pick<Note,'body'|'updatedAt'>|null; progressConflict?:Progress; progressBase?:Progress|null };
const VERSION = 2;
let activeScope = 'device';
const connections = new Map<string, Promise<IDBDatabase>>();

function db(scope = activeScope) {
  const name=workspaceDatabaseName(scope);
  const existing=connections.get(name);
  if(existing)return existing;
  const connection=new Promise<IDBDatabase>((resolve,reject)=>{
    const request = indexedDB.open(name, VERSION);
    request.onupgradeneeded = () => {
      const database=request.result;
      for (const [name,keyPath] of [['resources','id'],['notes','id'],['progress','unitId'],['books','id'],['outbox','id']] as const) {
        if (!database.objectStoreNames.contains(name)) database.createObjectStore(name,{keyPath});
      }
    };
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
    request.onblocked=()=>reject(new Error('请关闭其他打开的英语学习工作台标签页后重试'));
  });
  connections.set(name,connection);
  return connection.catch(error=>{connections.delete(name);throw error});
}

async function request<T>(store: string, mode: IDBTransactionMode, action: (objectStore: IDBObjectStore)=>IDBRequest<T>, scope=activeScope) {
  const database=await db(scope);
  return new Promise<T>((resolve,reject)=>{
    const tx=database.transaction(store,mode);
    let result:T;
    let req:IDBRequest<T>;
    try{req=action(tx.objectStore(store))}catch(error){tx.abort();reject(error);return}
    req.onsuccess=()=>{result=req.result};
    req.onerror=()=>reject(req.error??tx.error);
    tx.oncomplete=()=>resolve(result);
    tx.onerror=()=>reject(tx.error??new Error('本地学习数据事务失败'));
    tx.onabort=()=>reject(tx.error??new Error('本地学习数据事务已取消'));
  });
}

type WorkspaceSnapshot={books:Book[];notes:Note[];progress:Progress[];resources:Resource[]};
type BackupConflict={unitId:string;cloudNote:Note};
type BackupProgressConflict={unitId:string;cloudProgress:Progress};
type BackupSnapshot=WorkspaceSnapshot & {noteConflicts:BackupConflict[];progressConflicts:BackupProgressConflict[]};
function readWorkspaceSnapshot(scope=activeScope):Promise<BackupSnapshot>{
  return db(scope).then(database=>new Promise<BackupSnapshot>((resolve,reject)=>{
    const names=['books','notes','progress','resources','outbox'] as const;
    let tx:IDBTransaction;
    try{tx=database.transaction(names,'readonly')}catch(error){reject(error);return}
    const snapshot:Partial<WorkspaceSnapshot & {outbox:OutboxItem[]}>={};let failed=false;
    const fail=(error:unknown)=>{if(failed)return;failed=true;try{tx.abort()}catch{/* Transaction may already be inactive. */}reject(error)};
    tx.oncomplete=()=>{if(!failed)try{resolve({books:snapshot.books!,notes:snapshot.notes!,progress:snapshot.progress!,resources:snapshot.resources!.map(item=>fromStoredResource(item)),noteConflicts:(snapshot.outbox??[]).filter(item=>item.kind==='note'&&item.unitId&&item.noteConflict).map(item=>({unitId:item.unitId!,cloudNote:{...item.noteConflict!,id:`backup-cloud:${item.unitId}`}})),progressConflicts:(snapshot.outbox??[]).filter(item=>item.kind==='progress'&&item.unitId&&item.progressConflict).map(item=>({unitId:item.unitId!,cloudProgress:item.progressConflict!}))})}catch(error){reject(error)}};
    tx.onerror=()=>fail(tx.error??new Error('本地学习数据快照读取失败'));
    tx.onabort=()=>fail(tx.error??new Error('本地学习数据快照读取已取消'));
    for(const name of names){
      try{const req=tx.objectStore(name).getAll();req.onsuccess=()=>{snapshot[name]=req.result as never};req.onerror=()=>fail(req.error??new Error(`本地${name}读取失败`))}catch(error){fail(error)}
    }
  }));
}

const newOutboxRevision=()=>randomId();

type SyncedStore='books'|'notes'|'progress'|'resources';
async function saveAndQueue(storeName:SyncedStore,value:Book[]|Note|Progress|Resource,outbox:OutboxItem,scope=activeScope){
  try{return await saveAndQueueOnce(storeName,value,outbox,scope)}catch(error){
    if(storeName!=='resources'||!isBlobStorageError(error))throw error;
    const [buffered]=await toBufferedResources([value as Resource]);return saveAndQueueOnce(storeName,buffered,outbox,scope);
  }
}
function saveAndQueueOnce(storeName:SyncedStore,value:Book[]|Note|Progress|StoredResource,outbox:OutboxItem,scope=activeScope){
  return db(scope).then(database=>{
   let savedBooks:Book[]|undefined;
   return readwriteTransaction(database,[storeName,'outbox'],(tx,fail)=>{
    const store=tx.objectStore(storeName);
    const queue=()=>tx.objectStore('outbox').put({...outbox,revision:newOutboxRevision()});
    if(storeName==='books'&&Array.isArray(value)){
     const get=store.getAll();
     get.onsuccess=()=>{try{savedBooks=mergeBookCatalog(get.result as Book[],value);store.clear();for(const book of savedBooks)store.put(book);queue()}catch(error){fail(error)}};
     get.onerror=()=>fail(get.error??new Error('教材目录读取失败'));
    }else if(storeName==='notes'){
     const note=value as Note,pending=tx.objectStore('outbox'),getPending=pending.get(outbox.id),getPrevious=store.get(note.id);let remaining=2;
     const save=()=>{if(--remaining)return;try{const prior=getPending.result as OutboxItem|undefined,previous=getPrevious.result as Note|undefined;
      const noteBase=prior?prior.noteBase:previous?{body:previous.body,updatedAt:previous.updatedAt}:null;
      store.put(note);pending.put({...outbox,noteBase,noteConflict:prior?.noteConflict,revision:newOutboxRevision()});
     }catch(error){fail(error)}};
     getPending.onsuccess=save;getPrevious.onsuccess=save;
     getPending.onerror=()=>fail(getPending.error??new Error('笔记同步队列读取失败'));getPrevious.onerror=()=>fail(getPrevious.error??new Error('本地笔记读取失败'));
    }else if(storeName==='progress'){
     const progress=value as Progress,pending=tx.objectStore('outbox'),getPending=pending.get(outbox.id),getPrevious=store.get(progress.unitId);let remaining=2;
     const save=()=>{if(--remaining)return;try{const prior=getPending.result as OutboxItem|undefined,previous=getPrevious.result as Progress|undefined;
      store.put(progress);pending.put({...outbox,progressBase:prior?prior.progressBase:previous??null,progressConflict:prior?.progressConflict,revision:newOutboxRevision()});
     }catch(error){fail(error)}};
     getPending.onsuccess=save;getPrevious.onsuccess=save;
     getPending.onerror=()=>fail(getPending.error??new Error('进度同步队列读取失败'));getPrevious.onerror=()=>fail(getPrevious.error??new Error('本地进度读取失败'));
    }else{const write=store.put(value);write.onerror=()=>fail(write.error??new Error('本地学习数据写入失败'));queue()}
   },()=>savedBooks,'本地学习数据与同步队列保存失败');
  });
}
function deleteScreenshotAndQueue(resourceId:string,outbox:OutboxItem,scope=activeScope){
  return db(scope).then(database=>readwriteTransaction(database,['resources','outbox'],tx=>{
    tx.objectStore('resources').delete(resourceId);
    const queue=tx.objectStore('outbox');queue.delete(`resource:${resourceId}`);queue.put({...outbox,revision:newOutboxRevision()});
  },()=>undefined,'截图移除与云端删除队列保存失败'));
}

// Replace a conflicted local image with a new identity atomically. The old
// upload queue entry is removed only in the same transaction as the copy.
function keepScreenshotAsNew(resourceId:string,newId:string,scope=activeScope){
 let copy:Resource|undefined;
 return db(scope).then(database=>readwriteTransaction(database,['resources','outbox'],(tx,fail)=>{
  const resources=tx.objectStore('resources'),outbox=tx.objectStore('outbox');
  const current=resources.get(resourceId),deleting=outbox.get(`delete-attachment:${resourceId}`);let remaining=2;
  const ready=()=>{if(--remaining)return;try{
   const value=current.result as StoredResource|undefined;
   if(!value||value.kind!=='image')throw new Error('截图已不存在，请刷新后重试');
   if(deleting.result)throw new Error('截图正在删除，请等待同步完成');
   const storedCopy={...value,id:newId,cloudConfirmed:false};copy=fromStoredResource(storedCopy);
   const error=getScreenshotUploadError(copy);if(error)throw new Error(error);
   resources.add(storedCopy);resources.delete(resourceId);outbox.delete(`resource:${resourceId}`);
   outbox.add({id:`resource:${newId}`,kind:'resource',unitId:value.unitId,updatedAt:new Date().toISOString(),revision:newOutboxRevision()});
  }catch(error){fail(error)}};
  for(const req of [current,deleting]){req.onsuccess=ready;req.onerror=()=>fail(req.error??new Error('截图状态读取失败'))}
 },()=>copy!,'保留截图失败'));
}

export const localStore = {
  setScope: (scope: string) => { workspaceDatabaseName(scope); activeScope=scope; },
  currentScope: () => activeScope,
  allResources: async (scope = activeScope) => (await request<StoredResource[]>('resources','readonly',s=>s.getAll(),scope)).map(fromStoredResource),
  saveResource: async (value: Resource, scope = activeScope) => {try{return await request<IDBValidKey>('resources','readwrite',s=>s.put(value),scope)}catch(error){if(!isBlobStorageError(error))throw error;const [buffered]=await toBufferedResources([value]);return request<IDBValidKey>('resources','readwrite',s=>s.put(buffered),scope)}},
  saveDownloadedResource: async (value: Resource, scope = activeScope) => {const database=await db(scope);try{return await saveDownloadedResource(database,value)}catch(error){if(!isBlobStorageError(error))throw error;const [buffered]=await toBufferedResources([value]);return saveDownloadedResource(database,buffered)}},
  confirmUploadedResource: (expected:OutboxItem, scope = activeScope) => db(scope).then(database=>confirmUploadedResource(database,expected)),
  applyScreenshotDeletion: (id: string, scope = activeScope) => db(scope).then(database=>applyScreenshotDeletion(database,id)),
  deleteResource: (id: string, scope = activeScope) => request<undefined>('resources','readwrite',s=>s.delete(id),scope),
  saveAndQueue: (store:SyncedStore,value:Book[]|Note|Progress|Resource,item:OutboxItem,scope=activeScope) => saveAndQueue(store,value,item,scope),
  keepScreenshotAsNew: (id:string,newId:string,scope=activeScope) => keepScreenshotAsNew(id,newId,scope),
  deleteScreenshotAndQueue: (id:string,item:OutboxItem,scope=activeScope) => deleteScreenshotAndQueue(id,item,scope),
  allNotes: (scope = activeScope) => request<Note[]>('notes','readonly',s=>s.getAll(),scope),
  saveNote: (value: Note, scope = activeScope) => request<IDBValidKey>('notes','readwrite',s=>s.put(value),scope),
  allProgress: (scope = activeScope) => request<Progress[]>('progress','readonly',s=>s.getAll(),scope),
  saveProgress: (value: Progress, scope = activeScope) => request<IDBValidKey>('progress','readwrite',s=>s.put(value),scope),
  applySyncSnapshot: (snapshot:{notes:Note[];progress:Progress[];books:Book[]}, scope = activeScope, beforeNotes:Note[] = [], rejectedNoteUnits:string[] = [], beforeProgress:Progress[] = [],rejectedProgressUnits:string[] = []) => applySyncSnapshot(snapshot,scope,beforeNotes,rejectedNoteUnits,beforeProgress,rejectedProgressUnits),
  resolveNoteConflict: (item:OutboxItem,scope=activeScope) => resolveNoteConflict(item,scope),
  resolveProgressConflict: (item:OutboxItem,scope=activeScope) => resolveProgressConflict(item,scope),
  allBooks: (scope = activeScope) => request<Book[]>('books','readonly',s=>s.getAll(),scope),
  saveBooks: async (books: Book[], scope = activeScope) => {
    const database=await db(scope);
    let savedBooks:Book[]|undefined;
    return readwriteTransaction(database,'books',(tx,fail)=>{
      const store=tx.objectStore('books'),get=store.getAll();
      get.onsuccess=()=>{try{savedBooks=mergeBookCatalog(get.result as Book[],books);store.clear();for(const book of savedBooks)store.put(book)}catch(error){fail(error)}};
      get.onerror=()=>fail(get.error??new Error('教材目录读取失败'));
    },()=>savedBooks??books,'教材目录保存失败');
  },
  allOutbox: (scope = activeScope) => request<OutboxItem[]>('outbox','readonly',s=>s.getAll(),scope),
  saveOutbox: (value: OutboxItem, scope = activeScope) => request<IDBValidKey>('outbox','readwrite',s=>s.put({...value,revision:newOutboxRevision()}),scope),
  deleteOutbox: (id: string, scope = activeScope) => request<undefined>('outbox','readwrite',s=>s.delete(id),scope),
  deleteOutboxIfUnchanged: async (expected: OutboxItem, scope = activeScope) => {
    const database=await db(scope);
    return readwriteTransaction(database,'outbox',(tx,fail)=>{
      const store=tx.objectStore('outbox'); const get=store.get(expected.id);
      get.onsuccess=()=>{try{if(matchesOutboxSnapshot(get.result,expected)) store.delete(expected.id)}catch(error){fail(error)}};
      get.onerror=()=>fail(get.error??new Error('同步队列读取失败'));
    },()=>undefined,'同步队列更新失败');
  },
  restoreBackupData: (payload: {books:Book[];notes:Note[];progress:Progress[];resources:Resource[];noteConflicts?:BackupConflict[];progressConflicts?:BackupProgressConflict[]}, scope = activeScope) => mergeBackupIntoDatabase(payload,scope),
  readWorkspace: (scope = activeScope) => readWorkspaceSnapshot(scope),
  copyDeviceWorkspaceToCurrent: async () => {
    const targetScope=activeScope;
    if(targetScope==='device') throw new Error('请先切换到账号工作区');
    const [workspace,deviceOutbox]=await Promise.all([localStore.readWorkspace('device'),localStore.allOutbox('device')]);
    const result=await mergeBackupIntoDatabase(workspace,targetScope);
    for(const item of deviceOutbox.filter(row=>row.kind==='delete-attachment')) await localStore.saveOutbox(item,targetScope);
    return result;
  },
};

function resolveNoteConflict(item:OutboxItem,scope=activeScope){
  let saved:Note|undefined;
  return db(scope).then(database=>readwriteTransaction(database,['notes','outbox'],(tx,fail)=>{
    const notes=tx.objectStore('notes'),outbox=tx.objectStore('outbox');
    const getPending=outbox.get(item.id),getNotes=notes.getAll();let remaining=2;
    const finish=()=>{if(--remaining)return;try{
      const pending=getPending.result as OutboxItem|undefined;
      if(!pending?.noteConflict||pending.noteConflict.body!==item.noteConflict?.body||pending.noteConflict.updatedAt!==item.noteConflict?.updatedAt)throw new Error('云端笔记已变化，请重新查看冲突后再处理');
      const local=mergeLatestByUnit([],getNotes.result as Note[],'unitId','updatedAt').find(note=>note.unitId===pending.unitId);
      if(!local)throw new Error('本地笔记不存在，请先检查备份');
      const previous=Date.parse(local.updatedAt)>Date.parse(pending.noteConflict.updatedAt)?local.updatedAt:pending.noteConflict.updatedAt;
      saved={...local,updatedAt:nextMonotonicTimestamp(previous)};notes.put(saved);
      const {noteConflict:_,...rest}=pending;outbox.put({...rest,noteBase:{body:pending.noteConflict.body,updatedAt:pending.noteConflict.updatedAt},updatedAt:saved.updatedAt,revision:newOutboxRevision()});
    }catch(error){fail(error)}};
    getPending.onsuccess=finish;getNotes.onsuccess=finish;
    getPending.onerror=()=>fail(getPending.error??new Error('笔记冲突读取失败'));getNotes.onerror=()=>fail(getNotes.error??new Error('本地笔记读取失败'));
  },()=>{if(!saved)throw new Error('笔记冲突未处理');return saved},'笔记冲突处理失败'));
}

function resolveProgressConflict(item:OutboxItem,scope=activeScope){
  let saved:Progress|undefined;
  return db(scope).then(database=>readwriteTransaction(database,['progress','outbox'],(tx,fail)=>{
    const progress=tx.objectStore('progress'),outbox=tx.objectStore('outbox');
    const getPending=outbox.get(item.id),getProgress=progress.get(item.unitId!);let remaining=2;
    const finish=()=>{if(--remaining)return;try{
      const pending=getPending.result as OutboxItem|undefined,remote=pending?.progressConflict;
      if(!remote||remote.page!==item.progressConflict?.page||remote.percent!==item.progressConflict?.percent||remote.lastStudied!==item.progressConflict?.lastStudied)throw new Error('云端进度已变化，请重新查看冲突');
      const local=getProgress.result as Progress|undefined;if(!local)throw new Error('本地进度不存在，请先检查备份');
      const previous=Date.parse(local.lastStudied)>Date.parse(remote.lastStudied)?local.lastStudied:remote.lastStudied;
      saved={...local,lastStudied:nextMonotonicTimestamp(previous)};progress.put(saved);
      const {progressConflict:_,...rest}=pending!;outbox.put({...rest,progressBase:remote,updatedAt:saved.lastStudied,revision:newOutboxRevision()});
    }catch(error){fail(error)}};
    getPending.onsuccess=finish;getProgress.onsuccess=finish;
    getPending.onerror=()=>fail(getPending.error??new Error('进度冲突读取失败'));getProgress.onerror=()=>fail(getProgress.error??new Error('本地进度读取失败'));
  },()=>{if(!saved)throw new Error('进度冲突未处理');return saved},'进度冲突处理失败'));
}

function applySyncSnapshot(snapshot:{notes:Note[];progress:Progress[];books:Book[]}, scope = activeScope, beforeNotes:Note[] = [], rejectedNoteUnits:string[] = [], beforeProgress:Progress[] = [],rejectedProgressUnits:string[] = []) {
  let merged:{notes:Note[];progress:Progress[];books:Book[];noteConflicts:OutboxItem[];progressConflicts:OutboxItem[]}|undefined;
  return db(scope).then(database=>readwriteTransaction(database,['notes','progress','books','outbox'],(tx,fail)=>{
    const stores={notes:tx.objectStore('notes'),progress:tx.objectStore('progress'),books:tx.objectStore('books'),outbox:tx.objectStore('outbox')};
    const current:{notes:Note[];progress:Progress[];books:Book[];outbox:OutboxItem[]}={notes:[],progress:[],books:[],outbox:[]};
    let remaining=4;
    for(const name of Object.keys(stores) as Array<keyof typeof stores>){
      const get=stores[name].getAll();
      get.onsuccess=()=>{try{current[name]=get.result;if(--remaining===0)apply()}catch(error){fail(error)}};
      get.onerror=()=>fail(get.error??new Error('云端快照读取失败'));
    }
    function apply(){
      try{
        const latestLocal=mergeLatestByUnit([],current.notes,'unitId','updatedAt');
        const localNoteIds=new Map(latestLocal.map(note=>[note.unitId,note.id]));
        const beforeByUnit=new Map(mergeLatestByUnit([],beforeNotes,'unitId','updatedAt').map(note=>[note.unitId,note]));
        const localByUnit=new Map(latestLocal.map(note=>[note.unitId,note]));
        const cloudByUnit=new Map(snapshot.notes.map(note=>[note.unitId,note]));
        const noteConflicts:OutboxItem[]=[];
        for(const item of current.outbox){
          if(item.kind!=='note'||!item.unitId)continue;
          const local=localByUnit.get(item.unitId),cloud=cloudByUnit.get(item.unitId),before=beforeByUnit.get(item.unitId);
          if(!local)continue;
          if(isNoteConflict(item,local,cloud,before)||(rejectedNoteUnits.includes(item.unitId)&&cloud)){const held={...item,noteConflict:cloud??item.noteConflict};stores.outbox.put(held);noteConflicts.push(held)}
        }
        const heldUnits=new Set(noteConflicts.map(item=>item.unitId));
        const localProgressByUnit=new Map(current.progress.map(item=>[item.unitId,item])),cloudProgressByUnit=new Map(snapshot.progress.map(item=>[item.unitId,item])),beforeProgressByUnit=new Map(beforeProgress.map(item=>[item.unitId,item]));
        const progressConflicts:OutboxItem[]=[];
        for(const item of current.outbox){if(item.kind!=='progress'||!item.unitId)continue;const local=localProgressByUnit.get(item.unitId),cloud=cloudProgressByUnit.get(item.unitId),before=beforeProgressByUnit.get(item.unitId);if(!local)continue;if(isProgressConflict(item,local,cloud,before)||(rejectedProgressUnits.includes(item.unitId)&&cloud)){const held={...item,progressConflict:cloud??item.progressConflict};stores.outbox.put(held);progressConflicts.push(held)}}
        const heldProgress=new Set(progressConflicts.map(item=>item.unitId));
        merged={
          notes:mergeLatestByUnit(snapshot.notes.filter(note=>!heldUnits.has(note.unitId)),current.notes,'unitId','updatedAt').map(note=>({...note,id:localNoteIds.get(note.unitId)??note.id})),
          progress:mergeLatestByUnit(snapshot.progress.filter(item=>!heldProgress.has(item.unitId)),current.progress,'unitId','lastStudied'),
          books:mergeBookCatalog(snapshot.books,current.books),
          noteConflicts,
          progressConflicts,
        };
        for(const row of merged.notes)stores.notes.put(row);
        for(const row of merged.progress)stores.progress.put(row);
        for(const row of merged.books)stores.books.put(row);
      }catch(error){fail(error)}
    }
  },()=>merged??{...snapshot,noteConflicts:[],progressConflicts:[]},'云端快照合并事务已取消'));
}

function mergeBooks(existing:Book[], incoming:Book[]) {
  const byId=new Map(existing.map(book=>[book.id,book])); let addedBooks=0,addedUnits=0;
  for(const book of incoming){
    const prior=byId.get(book.id);
    if(!prior){byId.set(book.id,book);addedBooks++;addedUnits+=book.units.length;continue}
    const units=new Map(prior.units.map(unit=>[unit.id,unit]));
    let bookUnitsAdded=0;
    for(const unit of book.units){if(units.has(unit.id))continue;units.set(unit.id,unit);bookUnitsAdded++;addedUnits++}
    byId.set(book.id,bookUnitsAdded?{...prior,units:[...units.values()],updatedAt:nextMonotonicTimestamp(prior.updatedAt)}:prior);
  }
  return {values:[...byId.values()],addedBooks,addedUnits};
}

type BackupMergeResult={added:{books:number;units:number;notes:number;progress:number;resources:number};skipped:{books:number;units:number;notes:number;progress:number;resources:number}};
type BackupPayload={books:Book[];notes:Note[];progress:Progress[];resources:Resource[];noteConflicts?:BackupConflict[];progressConflicts?:BackupProgressConflict[]};
async function mergeBackupIntoDatabase(payload:BackupPayload, scope = activeScope) {
  try{return await mergeBackupIntoDatabaseOnce(payload,scope)}catch(error){
    if(!isBlobStorageError(error))throw error;
    const resources=await toBufferedResources(payload.resources);return mergeBackupIntoDatabaseOnce({...payload,resources},scope);
  }
}
function mergeBackupIntoDatabaseOnce(payload:Omit<BackupPayload,'resources'>&{resources:StoredResource[]}, scope = activeScope) {
  let backupResult:BackupMergeResult|undefined;
  return db(scope).then(database=>readwriteTransaction(database,['books','notes','progress','resources','outbox'],(tx,fail)=>{
    const stores={books:tx.objectStore('books'),notes:tx.objectStore('notes'),progress:tx.objectStore('progress'),resources:tx.objectStore('resources'),outbox:tx.objectStore('outbox')};
    const current={books:[] as Book[],notes:[] as Note[],progress:[] as Progress[],resources:[] as Resource[],outbox:[] as OutboxItem[]};
    let remaining=Object.keys(stores).length;
    for(const key of Object.keys(stores) as Array<keyof typeof stores>){
      const get=stores[key].getAll();
      get.onsuccess=()=>{try{current[key]=get.result;if(--remaining===0)apply()}catch(error){fail(error)}};
      get.onerror=()=>fail(get.error??new Error('恢复前读取本地数据失败'));
    }
    function apply(){
      try{
        const bookMerge=mergeBooks(current.books,payload.books);
        const addedBooks=bookMerge.addedBooks;
        const addedUnits=bookMerge.addedUnits;
        const noteUnits=new Set(current.notes.map(n=>n.unitId)); const noteIds=new Set(current.notes.map(n=>n.id)); const notes=payload.notes.filter(n=>!noteUnits.has(n.unitId)&&!noteIds.has(n.id));
        const progressUnits=new Set(current.progress.map(p=>p.unitId)); const progress=payload.progress.filter(p=>!progressUnits.has(p.unitId));
        const resourceIds=new Set(current.resources.map(r=>r.id)); const resources=payload.resources.filter(r=>!resourceIds.has(r.id));
        const outbox=new Map(current.outbox.map(item=>[item.id,item]));
        for(const note of mergeLatestByUnit([],notes,'unitId','updatedAt'))outbox.set(`note:${note.unitId}`,{id:`note:${note.unitId}`,kind:'note',unitId:note.unitId,updatedAt:note.updatedAt,revision:newOutboxRevision()});
        const addedNoteUnits=new Set(notes.map(note=>note.unitId));
        for(const conflict of payload.noteConflicts??[]){const key=`note:${conflict.unitId}`,item=outbox.get(key);if(addedNoteUnits.has(conflict.unitId)&&item)outbox.set(key,{...item,noteConflict:conflict.cloudNote})}
        for(const item of progress)outbox.set(`progress:${item.unitId}`,{id:`progress:${item.unitId}`,kind:'progress',unitId:item.unitId,updatedAt:item.lastStudied,revision:newOutboxRevision()});
        const addedProgressUnits=new Set(progress.map(item=>item.unitId));
        for(const conflict of payload.progressConflicts??[]){const key=`progress:${conflict.unitId}`,item=outbox.get(key);if(addedProgressUnits.has(conflict.unitId)&&item)outbox.set(key,{...item,progressConflict:conflict.cloudProgress})}
        for(const item of resources.filter(r=>r.kind==='image'&&!getScreenshotUploadError(fromStoredResource(r))))outbox.set(`resource:${item.id}`,{id:`resource:${item.id}`,kind:'resource',unitId:item.unitId,updatedAt:item.createdAt,revision:newOutboxRevision()});
        if(addedBooks||addedUnits)outbox.set('catalog',{id:'catalog',kind:'catalog',updatedAt:new Date().toISOString(),revision:newOutboxRevision()});
        for(const store of Object.values(stores))store.clear();
        for(const book of bookMerge.values)stores.books.put(book);
        for(const item of [...current.notes,...notes])stores.notes.put(item);
        for(const item of [...current.progress,...progress])stores.progress.put(item);
        for(const item of [...current.resources,...resources]){const write=stores.resources.put(item);write.onerror=()=>fail(write.error??new Error('恢复资料写入失败'))}
        for(const item of outbox.values())stores.outbox.put(item);
        const added={books:addedBooks,units:addedUnits,notes:notes.length,progress:progress.length,resources:resources.length};
        const skipped={books:payload.books.length-addedBooks,units:payload.books.reduce((sum,b)=>sum+b.units.length,0)-addedUnits,notes:payload.notes.length-notes.length,progress:payload.progress.length-progress.length,resources:payload.resources.length-resources.length};
        backupResult={added,skipped};
      }catch(error){fail(error)}
    }
  },()=>{
    if(!backupResult) throw new Error('恢复备份事务未完成');
    return backupResult;
  },'恢复备份事务已取消'));
}
