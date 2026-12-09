import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { BookOpen, Headphones, House, NotebookPen, Settings, Plus, Search, ArrowUpRight, ChevronRight, ChevronDown, FileText, Image as ImageIcon, Video, Upload, Download, Play, Check, Cloud, CloudOff, CircleHelp, X, PanelLeftClose } from 'lucide-react';
import { localStore, type Note, type Progress, type Resource, type OutboxItem } from './lib/localStore';
import { makeClient, syncStudyData, uploadScreenshot, deleteScreenshot, getScreenshotUploadError, type SyncConfig } from './lib/sync';
import type { Session, SupabaseClient } from '@supabase/supabase-js';
import type { Book, Unit } from './domain/models';
import { createBackupArchive, readBackupArchive } from './lib/backup-archive.mjs';
import { mergeBookCatalog, mergeLatestByUnit, nextMonotonicTimestamp, normalizePageNumber } from './lib/merge-data.mjs';
import { canImportDeviceWorkspace, planDeviceImport } from './lib/workspace-scope.mjs';
import { inspectPersistentStorage, requestPersistentStorage, type StoragePersistenceStatus } from './lib/storage-persistence.mjs';
import { classifyStudyResource } from './lib/classify-study-resource.mjs';
import { isRetryableSyncError } from './lib/sync-retry.mjs';
import { readScreenshotDeletions } from './lib/read-screenshot-deletions.mjs';
import { PdfReader } from './components/PdfReader';
import { randomId } from './lib/random-id.mjs';

type Page = 'home'|'library'|'unit'|'notes'|'settings';
type InstallPromptEvent=Event&{prompt:()=>Promise<void>;userChoice:Promise<{outcome:'accepted'|'dismissed'}>};
const starterBooks:Book[]=[{id:'empower-b1',title:'Cambridge English Empower',author:'Second Edition · Student’s Book',level:'B1 · Intermediate',progress:0,units:[{id:'unit-01',title:'Communications',subtitle:'Getting to know people',lessons:['1A · What’s in a name?','1B · Meeting people','1C · The way we communicate']},{id:'unit-02',title:'Travel and adventure',subtitle:'Stories from the road',lessons:['2A · Travel light','2B · A good trip','2C · Around the world']},{id:'unit-03',title:'The way we live',subtitle:'Home, routines & change',lessons:['3A · My kind of place','3B · Time well spent','3C · Small changes']},{id:'unit-04',title:'Food for thought',subtitle:'Food, culture & choices',lessons:['4A · At the table','4B · You are what you eat','4C · A world of food']}]},{id:'empower-a2',title:'Cambridge English Empower',author:'Second Edition · Workbook',level:'A2 · Pre-intermediate',progress:0,units:[{id:'wb-unit-01',title:'People and places',subtitle:'Everyday English',lessons:['1A · Introductions','1B · Places around us']},{id:'wb-unit-02',title:'Daily life',subtitle:'Routines and habits',lessons:['2A · My week','2B · Free time']}] }];
const LOCAL_EDITION=true;
const id=()=>randomId();
let lastGeneratedTimestamp=0;
function nextTimestamp(previous?:string){const value=nextMonotonicTimestamp(previous,lastGeneratedTimestamp);lastGeneratedTimestamp=Date.parse(value);return value;}
function loadBooks():Book[]{try {const value=localStorage.getItem('els.books');return value?JSON.parse(value):starterBooks;}catch{return starterBooks;}}
function mediaIcon(kind:Resource['kind']){return kind==='pdf'?FileText:kind==='audio'?Headphones:kind==='video'?Video:ImageIcon;}
function hasPersonalWorkspaceData(workspace:{books:Book[];notes:Note[];progress:Progress[];resources:Resource[]},outbox:OutboxItem[]){
 const starterById=new Map(starterBooks.map(book=>[book.id,book]));
 return workspace.notes.length>0||workspace.progress.length>0||workspace.books.some(book=>!starterById.has(book.id)||JSON.stringify(book)!==JSON.stringify(starterById.get(book.id)))||workspace.resources.some(resource=>!['sample-unit-03-reading','sample-unit-03-listening'].includes(resource.id))||outbox.length>0;
}
function App(){
 const annotationDirty=useRef(false);
 const syncInFlight=useRef(false);
 const backupInFlight=useRef(false);
 const [backupBusy,setBackupBusy]=useState<'export'|'import'|null>(null);
 const lastSyncAttempt=useRef<{userId:string;at:number}|null>(null);
 const pollHalted=useRef<string|null>(null);
 const blockedUploads=useRef(new Map<string,string>());
 const initialWorkspace=useRef<Promise<void>>(Promise.resolve());
 const scopeActivation=useRef<{userId:string|null;promise:Promise<void>}|null>(null);
 const activeUserScope=useRef<string|null>(null);
 const desiredUserScope=useRef<string|null>(null);
 const lastSuccessfulSyncUser=useRef<string|null>(null);
 const syncRetryAttempts=useRef(0);
 const syncRetryTimer=useRef<number|null>(null);
 const noteEdits=useRef(new Map<string,Note>());
 const initialClientStarted=useRef(false);
 const [page,setPage]=useState<Page>('home'),[books,setBooks]=useState<Book[]>(loadBooks),[activeBookId,setActiveBookId]=useState('empower-b1'),[activeUnitId,setActiveUnitId]=useState('unit-03');
 const [resources,setResources]=useState<Resource[]>([]),[notes,setNotes]=useState<Note[]>([]),[progress,setProgress]=useState<Progress[]>([]),[search,setSearch]=useState(''),[noteText,setNoteText]=useState(''),[message,setMessage]=useState(''),[syncState,setSyncState]=useState<'offline'|'pending'|'ready'|'syncing'|'error'>('offline'),[account,setAccount]=useState(''),[email,setEmail]=useState(''),[password,setPassword]=useState(''),[config,setConfig]=useState<SyncConfig>(()=>({url:localStorage.getItem('els.supabase.url')||import.meta.env.VITE_SUPABASE_URL||'',key:localStorage.getItem('els.supabase.key')||import.meta.env.VITE_SUPABASE_ANON_KEY||''})),[client,setClient]=useState<SupabaseClient|null>(null),[preview,setPreview]=useState<Resource|null>(null),[previewUrl,setPreviewUrl]=useState(''),[mobileMenu,setMobileMenu]=useState(false),[newBookOpen,setNewBookOpen]=useState(false),[newBookName,setNewBookName]=useState(''),[newUnitName,setNewUnitName]=useState(''),[installPrompt,setInstallPrompt]=useState<InstallPromptEvent|null>(null),[isInstalled,setIsInstalled]=useState(()=>window.matchMedia('(display-mode: standalone)').matches||Boolean((navigator as Navigator&{standalone?:boolean}).standalone)),[backupInfo,setBackupInfo]=useState<{name:string;createdAt:string;bytes:number}|null>(()=>{try{return JSON.parse(localStorage.getItem('els.lastBackup')??'null')}catch{return null}});
 const [screenshotConflicts,setScreenshotConflicts]=useState<{scope:string;ids:Set<string>}>({scope:'',ids:new Set()});
 const [noteConflicts,setNoteConflicts]=useState<{scope:string;items:OutboxItem[]}>({scope:'',items:[]});
 const [progressConflicts,setProgressConflicts]=useState<{scope:string;items:OutboxItem[]}>({scope:'',items:[]});
 const [storageStatus,setStorageStatus]=useState<StoragePersistenceStatus>('checking');
 const [demoFailure,setDemoFailure]=useState<{scope:string;failed:boolean}>({scope:'',failed:false});
 const [scopeReady,setScopeReady]=useState(()=>LOCAL_EDITION||!(localStorage.getItem('els.supabase.url')||import.meta.env.VITE_SUPABASE_URL)||!(localStorage.getItem('els.supabase.key')||import.meta.env.VITE_SUPABASE_ANON_KEY));
 const book=books.find(item=>item.id===activeBookId)??books[0], unit=book?.units.find(item=>item.id===activeUnitId)??book?.units[0];
 function sessionSyncState(userId:string|null){return userId?(lastSuccessfulSyncUser.current===userId?'ready':'pending'):'offline'}
 async function protectLocalStorage(){const status=await requestPersistentStorage(navigator.storage);setStorageStatus(status);setMessage(status==='protected'?'浏览器已为此站点保留本地学习数据':status==='available'?'浏览器暂未授予保留空间，请定期下载完整备份':status==='unsupported'?'当前浏览器不支持此功能':'申请失败，请下载完整备份')}
 async function hydrateWorkspace(scope:string,allowLegacy:boolean){
  const [r,n,p,savedBooks,pending]=await Promise.all([localStore.allResources(scope),localStore.allNotes(scope),localStore.allProgress(scope),localStore.allBooks(scope),localStore.allOutbox(scope)]);
  setNoteConflicts({scope,items:pending.filter(item=>item.kind==='note'&&item.noteConflict)});
  setProgressConflicts({scope,items:pending.filter(item=>item.kind==='progress'&&item.progressConflict)});
  setNotes(mergeLatestByUnit([],n,'unitId','updatedAt'));setProgress(p);
  let nextBooks=savedBooks;
  if(!savedBooks.length){nextBooks=allowLegacy?loadBooks():starterBooks;nextBooks=await localStore.saveBooks(nextBooks,scope);if(allowLegacy)localStorage.removeItem('els.books')}
  setBooks(nextBooks);
  let nextResources=r;
  const demoSeedStateKey=`els.demoResourcesSeedState:${scope}`;
  const demoSeedIdsKey=`els.demoResourcesSeedIds:${scope}`;
  const demoSeedState=localStorage.getItem(demoSeedStateKey);
  const freshWorkspace=!savedBooks.length&&!n.length&&!p.length&&!r.length;
  if(demoSeedState==='pending'||(demoSeedState===null&&freshWorkspace)){
   localStorage.setItem(demoSeedStateKey,'pending');
   const examples=[['sample-unit-03-reading','/examples/unit-03-reading.pdf','Unit 3 · Reading practice.pdf','pdf','application/pdf'],['sample-unit-03-listening','/examples/unit-03-listening.wav','Unit 3 · A place to call home.wav','audio','audio/wav']] as const;
   const seeded=new Map(r.map(resource=>[resource.id,resource]));
   let seededIds=new Set<string>();
   try{const stored=JSON.parse(localStorage.getItem(demoSeedIdsKey)??'[]');if(Array.isArray(stored))seededIds=new Set(stored.filter((value):value is string=>typeof value==='string'))}catch{}
   for(const[resourceId,path,name,kind,mime]of examples){
    if(seeded.has(resourceId)){seededIds.add(resourceId);continue}
    if(seededIds.has(resourceId))continue;
    try{const response=await fetch(path);if(!response.ok)continue;const blob=await response.blob();const resource:Resource={id:resourceId,unitId:'unit-03',name,kind,mime,blob,createdAt:new Date().toISOString()};await localStore.saveResource(resource,scope);seeded.set(resourceId,resource);seededIds.add(resourceId)}catch{}
   }
   localStorage.setItem(demoSeedIdsKey,JSON.stringify([...seededIds]));
   const complete=examples.every(([resourceId])=>seeded.has(resourceId)||seededIds.has(resourceId));
   localStorage.setItem(demoSeedStateKey,complete?'complete':'pending');
   setDemoFailure({scope,failed:!complete});
   nextResources=[...seeded.values()];
  }else if(demoSeedState===null){
   // Existing workspaces are considered initialized so intentionally deleted files never reappear.
   localStorage.setItem(demoSeedStateKey,'complete');
   setDemoFailure({scope,failed:false});
  }else{
   setDemoFailure({scope,failed:false});
  }
  setResources(nextResources);setPreview(null);
 }
 async function activateSession(session:Session|null){
  const userId=session?.user.id??null;
  if(activeUserScope.current!==userId){if(syncRetryTimer.current!==null){clearTimeout(syncRetryTimer.current);syncRetryTimer.current=null}syncRetryAttempts.current=0}
  desiredUserScope.current=userId;
  if(!userId)lastSuccessfulSyncUser.current=null;
  const alreadyActive=activeUserScope.current===userId&&localStore.currentScope()===(userId??'device');
  if(alreadyActive){if(desiredUserScope.current===userId){setAccount(session?.user.email??'');setSyncState(sessionSyncState(userId));setScopeReady(true)}return}
  const running=scopeActivation.current;
  if(running){if(running.userId===userId){await running.promise;return}setScopeReady(false);setAccount('');await running.promise.catch(()=>{})}
  if(activeUserScope.current===userId&&localStore.currentScope()===(userId??'device')){setAccount(session?.user.email??'');setSyncState(sessionSyncState(userId));setScopeReady(true);return}
  setScopeReady(false);setAccount('');
  const job=(async()=>{
   await initialWorkspace.current;
   while(syncInFlight.current)await new Promise(resolve=>window.setTimeout(resolve,50));
   if(userId){
    localStore.setScope(userId);await hydrateWorkspace(userId,false);
    const owner=localStorage.getItem('els.deviceDataOwner'),consentKey=`els.deviceDataImport.${userId}`,priorConsent=localStorage.getItem(consentKey);
    if(canImportDeviceWorkspace(owner,userId)){
     const [device,outbox]=await Promise.all([localStore.readWorkspace('device'),localStore.allOutbox('device')]);
     const hasPersonal=hasPersonalWorkspaceData(device,outbox);
     const plan=planDeviceImport(priorConsent,hasPersonal);let shouldCopy=plan==='copy';
     if(plan==='ask-first'||plan==='ask-legacy'){
      shouldCopy=window.confirm(plan==='ask-first'?'此浏览器已有本地学习数据。是否将它复制到当前账号的独立工作区？原有本地数据会保留。':'此账号曾同意导入本机资料。是否再次导入？这可能恢复此前在账号中移除的资料；选择取消可保留当前账号内容。');
      if(!shouldCopy)localStorage.setItem(consentKey,plan==='ask-first'?'declined':'completed');
     }else if(plan==='complete')localStorage.setItem(consentKey,'completed');
     if(shouldCopy){localStorage.setItem(consentKey,'pending');await localStore.copyDeviceWorkspaceToCurrent();localStorage.setItem(consentKey,'completed');await hydrateWorkspace(userId,false)}
     if(!owner)localStorage.setItem('els.deviceDataOwner',userId);
    }
   }else{localStore.setScope('device');await hydrateWorkspace('device',false)}
   activeUserScope.current=userId;
   if(desiredUserScope.current===userId){setAccount(session?.user.email??'');setSyncState(sessionSyncState(userId));setScopeReady(true)}
  })();
  scopeActivation.current={userId,promise:job};
  try{await job}catch(error){localStore.setScope('device');activeUserScope.current=null;try{await hydrateWorkspace('device',false)}catch{}if(desiredUserScope.current===userId){setAccount('');setSyncState('error');setScopeReady(true);notify(error instanceof Error?`账号工作区无法加载：${error.message}`:'账号工作区加载失败')}}finally{if(scopeActivation.current?.promise===job)scopeActivation.current=null}
 }
 useEffect(()=>{void inspectPersistentStorage(navigator.storage).then(setStorageStatus)},[]);
 useEffect(()=>{localStore.setScope('device');const configured=Boolean(config.url&&config.key);initialWorkspace.current=hydrateWorkspace('device',true).catch(error=>{setSyncState('error');notify(error instanceof Error?error.message:'本地学习库无法打开，请检查浏览器存储权限')});if(!configured)void initialWorkspace.current.finally(()=>setScopeReady(true))},[]);
 useEffect(()=>{if(LOCAL_EDITION||initialClientStarted.current)return;initialClientStarted.current=true;if(config.url&&config.key){setScopeReady(false);try{setClient(makeClient(config))}catch{setSyncState('error');setScopeReady(true)}}},[]);
 useEffect(()=>{const onInstallPrompt=(event:Event)=>{event.preventDefault();setInstallPrompt(event as InstallPromptEvent)};const onAppInstalled=()=>{setIsInstalled(true);setInstallPrompt(null)};window.addEventListener('beforeinstallprompt',onInstallPrompt);window.addEventListener('appinstalled',onAppInstalled);return()=>{window.removeEventListener('beforeinstallprompt',onInstallPrompt);window.removeEventListener('appinstalled',onAppInstalled)}},[]);
 useEffect(()=>{if(!preview){setPreviewUrl('');return}const url=URL.createObjectURL(preview.blob);setPreviewUrl(url);return()=>URL.revokeObjectURL(url)},[preview]);
 useEffect(()=>{if(!client)return;let cancelled=false;client.auth.getSession().then(({data,error})=>{if(error)throw error;if(!cancelled)void activateSession(data.session)}).catch(error=>{if(!cancelled){localStore.setScope('device');activeUserScope.current=null;void hydrateWorkspace('device',false).finally(()=>{setSyncState('error');setScopeReady(true);notify(error instanceof Error?`云端会话无法恢复：${error.message}`:'云端会话无法恢复')})}});const {data:{subscription}}=client.auth.onAuthStateChange((_event,session)=>{if(!cancelled)void activateSession(session)});return()=>{cancelled=true;subscription.unsubscribe()}},[client]);
 useEffect(()=>{const key=`${localStore.currentScope()}: ${unit?.id??''}`,saved=notes.find(n=>n.unitId===unit?.id),draft=noteEdits.current.get(key);if(draft&&(!saved||Date.parse(draft.updatedAt)>Date.parse(saved.updatedAt))){setNoteText(draft.body);return}if(draft)noteEdits.current.delete(key);setNoteText(saved?.body??'')},[unit?.id,notes]);
 function notify(text:string){setMessage(text);window.setTimeout(()=>setMessage(''),3200)}
 async function queueSync(item:OutboxItem,scope=localStore.currentScope()){await localStore.saveOutbox(item,scope);if(localStore.currentScope()===scope)setSyncState('pending')}
 async function saveAndQueue(store:'books'|'notes'|'progress'|'resources',value:Book[]|Note|Progress|Resource,item:OutboxItem,scope=localStore.currentScope()){const saved=await localStore.saveAndQueue(store,value,item,scope);if(localStore.currentScope()===scope)setSyncState('pending');return saved}
 async function persistNote(body:string){if(!unit)return;const scope=localStore.currentScope(),key=`${scope}: ${unit.id}`,existing=notes.find(n=>n.unitId===unit.id),draft=noteEdits.current.get(key),updatedAt=nextTimestamp(draft?.updatedAt??existing?.updatedAt),value:Note={id:draft?.id??existing?.id??id(),unitId:unit.id,body,updatedAt};noteEdits.current.set(key,value);try{await saveAndQueue('notes',value,{id:`note:${unit.id}`,kind:'note',unitId:unit.id,updatedAt},scope);if(localStore.currentScope()===scope&&noteEdits.current.get(key)?.updatedAt===updatedAt)setNotes(current=>[...current.filter(n=>n.unitId!==unit.id),value])}catch(error){notify(error instanceof Error?`笔记保存失败：${error.message}`:'笔记保存失败')}}
 async function updateProgress(patch:Partial<Progress>){if(!unit)return;const scope=localStore.currentScope(),old=progress.find(p=>p.unitId===unit.id)??{unitId:unit.id,percent:0,page:1,lastStudied:''};const normalizedPatch=patch.page===undefined?patch:{...patch,page:normalizePageNumber(patch.page)};const next={...old,...normalizedPatch,lastStudied:nextTimestamp(old.lastStudied)};try{await saveAndQueue('progress',next,{id:`progress:${unit.id}`,kind:'progress',unitId:unit.id,updatedAt:next.lastStudied},scope);if(localStore.currentScope()===scope)setProgress(current=>[...current.filter(p=>p.unitId!==unit.id),next])}catch(error){notify(error instanceof Error?`进度保存失败：${error.message}`:'进度保存失败')}}
 async function importFiles(event:ChangeEvent<HTMLInputElement>){
  if(!unit)return;
  const scope=localStore.currentScope(),chosen=[...(event.target.files??[])];let imported=0,localOnlyImages=0;const skipped:string[]=[];
  for(const file of chosen){
   const kind=classifyStudyResource(file);
   if(!kind){skipped.push(`${file.name} 格式暂不支持`);continue}
   const item:Resource={id:id(),unitId:unit.id,name:file.name,kind,mime:file.type||'application/octet-stream',blob:file,createdAt:new Date().toISOString()};
   try{
    if(item.kind==='image'&&!getScreenshotUploadError(item))await saveAndQueue('resources',item,{id:`resource:${item.id}`,kind:'resource',unitId:item.unitId,updatedAt:item.createdAt},scope);
    else {await localStore.saveResource(item,scope);if(item.kind==='image')localOnlyImages++;}
    if(localStore.currentScope()===scope)setResources(current=>[...current,item]);imported++;
   }catch(error){skipped.push(`${file.name} 导入失败：${error instanceof Error?error.message:'本地存储空间不足'}`)}
  }
  if(chosen.length){const localOnly=localOnlyImages?`；${localOnlyImages} 张图片仅保存在本机（云端支持 PNG、JPEG、WebP，且不超过 30 MiB）`:'';const detail=skipped.length?`；未导入 ${skipped.length} 个（${skipped.slice(0,3).join('；')}${skipped.length>3?'；…':''}）`:'';notify(`导入完成：成功 ${imported} 个${localOnly}${detail}`)}
  event.target.value='';
 }
 async function addBook(){const scope=localStore.currentScope(),title=newBookName.trim();if(!title)return;const updatedAt=nextTimestamp(),value:Book={id:id(),title,author:'我的教材',level:'自定义教材',progress:0,units:[{id:id(),title:'Unit 1',subtitle:'新建单元',lessons:['添加你的第一份学习资料']}],updatedAt};const next=[...books,value];try{const saved=await saveAndQueue('books',next,{id:'catalog',kind:'catalog',updatedAt},scope),committed=Array.isArray(saved)?saved:next;if(localStore.currentScope()!==scope)return;setBooks(committed);setActiveBookId(value.id);setActiveUnitId(value.units[0].id);setNewBookName('');setNewBookOpen(false);setPage('library')}catch(error){notify(error instanceof Error?`教材保存失败：${error.message}`:'教材保存失败')}}
 async function addUnit(){if(!book)return;const scope=localStore.currentScope(),title=newUnitName.trim();if(!title)return;const value:Unit={id:id(),title,subtitle:'自定义单元',lessons:['学习记录']};const updatedAt=nextTimestamp(book.updatedAt);const next=books.map(b=>b.id===book.id?{...b,units:[...b.units,value],updatedAt}:b);try{const saved=await saveAndQueue('books',next,{id:'catalog',kind:'catalog',updatedAt},scope);if(localStore.currentScope()!==scope)return;setBooks(Array.isArray(saved)?saved:next);setActiveUnitId(value.id);setNewUnitName('')}catch(error){notify(error instanceof Error?`单元保存失败：${error.message}`:'单元保存失败')}}
 async function renameCatalog(bookId:string,unitId?:string){
  const target=books.find(item=>item.id===bookId),unit=target?.units.find(item=>item.id===unitId);if(!target||(unitId&&!unit))return;
  const title=window.prompt(unit?'修改单元名称':'修改教材名称',unit?.title??target.title)?.trim();if(!title||title===(unit?.title??target.title))return;
  const scope=localStore.currentScope(),updatedAt=nextTimestamp(target.updatedAt);
  const next=books.map(item=>item.id!==bookId?item:unit?{...item,updatedAt,units:item.units.map(u=>u.id===unitId?{...u,title}:u)}:{...item,title,updatedAt});
  try{const saved=await saveAndQueue('books',next,{id:'catalog',kind:'catalog',updatedAt},scope);if(localStore.currentScope()===scope){setBooks(Array.isArray(saved)?saved:next);notify(unit?'单元名称已保存':'教材名称已保存')}}catch(error){notify(error instanceof Error?`修改失败：${error.message}`:'修改失败')}
 }
 async function exportBackup(){if(backupInFlight.current)return;backupInFlight.current=true;setBackupBusy('export');const scope=localStore.currentScope();try{const snapshot=await localStore.readWorkspace(scope);const {blob}=await createBackupArchive(snapshot);const info={name:`english-learning-studio-${new Date().toISOString().slice(0,10)}.zip`,createdAt:new Date().toISOString(),bytes:blob.size};const url=URL.createObjectURL(blob);const anchor=document.createElement('a');anchor.href=url;anchor.download=info.name;anchor.click();setTimeout(()=>URL.revokeObjectURL(url),30000);localStorage.setItem('els.lastBackup',JSON.stringify(info));setBackupInfo(info);notify(`备份已生成 · ${(blob.size/1024/1024).toFixed(1)} MB`)}catch(error){notify(error instanceof Error?`备份失败：${error.message}`:'备份生成失败')}finally{backupInFlight.current=false;setBackupBusy(null)}}
 async function importBackup(event:ChangeEvent<HTMLInputElement>){
  const scope=localStore.currentScope(),file=event.target.files?.[0];event.target.value='';if(!file||backupInFlight.current)return;backupInFlight.current=true;setBackupBusy('import');
  try{
   const {manifest,resources:restored}=await readBackupArchive(file),total=restored.reduce((sum,item)=>sum+item.blob.size,0),estimate=await navigator.storage?.estimate();
   if(estimate?.quota&&estimate.usage!==undefined&&estimate.quota-estimate.usage<total){notify('设备剩余浏览器存储空间不足，未恢复备份');return}
   const date=new Date(manifest.createdAt).toLocaleString('zh-CN');
   if(!window.confirm(`备份创建于 ${date}
${manifest.books.length} 本教材、${manifest.notes.length} 条笔记、${manifest.progress.length} 条进度、${restored.length} 个文件（${(total/1024/1024).toFixed(1)} MB）。

将只补入当前不存在的记录，不覆盖已有内容；已有笔记或进度及其冲突版本会跳过并保留在备份文件中。继续？`))return;
   const result=await localStore.restoreBackupData({books:manifest.books,notes:manifest.notes,progress:manifest.progress,resources:restored,noteConflicts:manifest.noteConflicts,progressConflicts:manifest.progressConflicts},scope);
   const [nextBooks,nextNotes,nextProgress,nextResources,pending]=await Promise.all([localStore.allBooks(scope),localStore.allNotes(scope),localStore.allProgress(scope),localStore.allResources(scope),localStore.allOutbox(scope)]);
   if(localStore.currentScope()!==scope)return;
   setBooks(nextBooks);setNotes(mergeLatestByUnit([],nextNotes,'unitId','updatedAt'));setProgress(nextProgress);setResources(nextResources);
   setNoteConflicts({scope,items:pending.filter(item=>item.kind==='note'&&item.noteConflict)});
   setProgressConflicts({scope,items:pending.filter(item=>item.kind==='progress'&&item.progressConflict)});
   if(pending.length)setSyncState('pending');
   const skipped=Object.values(result.skipped).reduce((sum,count)=>sum+count,0);
   notify(`恢复完成：教材 ${result.added.books} 本（单元 ${result.added.units}），笔记 ${result.added.notes} 条，进度 ${result.added.progress} 条，文件 ${result.added.resources} 个；跳过重复 ${skipped} 项`);
  }catch(error){notify(error instanceof Error?`备份无效或恢复失败：${error.message}`:'备份恢复失败')}finally{backupInFlight.current=false;setBackupBusy(null)}
 }
 async function signIn(mode:'in'|'up'){if(!client){notify('请先在设置中填写 Supabase 项目地址和 Publishable Key');setPage('settings');return}if(!email||!password){notify('请输入邮箱和密码');return}try{const result=mode==='up'?await client.auth.signUp({email,password,options:{emailRedirectTo:window.location.origin}}):await client.auth.signInWithPassword({email,password});if(result.error)throw result.error;setPassword('');if(result.data.session){await activateSession(result.data.session);notify(mode==='up'?'账号已创建并登录':'登录成功')}else{notify('注册请求已提交，请查收邮箱验证后再登录')}}catch(error){notify(error instanceof Error?error.message:'登录失败')}}
 async function runSync(trigger:'manual'|'auto'|'poll'='manual'){
  if(LOCAL_EDITION){notify('本地版暂未启用云同步，请定期导出备份');return}
  if(!client){notify('先在设置中配置云端连接，再登录账号');setPage('settings');return}
  if(syncInFlight.current)return;
  const syncClient=client,expectedUserId=activeUserScope.current;
  if(!expectedUserId||localStore.currentScope()!==expectedUserId){notify('请先登录云端账号后再同步');setPage('settings');return}
  if(syncRetryTimer.current!==null){clearTimeout(syncRetryTimer.current);syncRetryTimer.current=null}
  if(trigger==='manual')syncRetryAttempts.current=0;
  syncInFlight.current=true;
  lastSyncAttempt.current={userId:expectedUserId,at:Date.now()};
  let syncSucceeded=false,retryableFailure=false;
  const conflictedResourceIds=new Set<string>();
  setSyncState('syncing');
  const ensureScope=async()=>{const {data:{user},error}=await syncClient.auth.getUser();if(error)throw error;if(user?.id!==expectedUserId||activeUserScope.current!==expectedUserId||desiredUserScope.current!==expectedUserId||localStore.currentScope()!==expectedUserId)throw new Error('账号已切换，已停止本次同步')};
  try{
   await ensureScope();
   const [localNotes,localProgress,pending,localResources,localBooks]=await Promise.all([localStore.allNotes(expectedUserId),localStore.allProgress(expectedUserId),localStore.allOutbox(expectedUserId),localStore.allResources(expectedUserId),localStore.allBooks(expectedUserId)]);
   for(const item of pending.filter(item=>item.kind==='delete-attachment'))await deleteScreenshot(syncClient,item.id.slice('delete-attachment:'.length),expectedUserId,item.resourceName);
   await ensureScope();
   const deletedIds=new Set(await readScreenshotDeletions(syncClient,expectedUserId));
   await ensureScope();
   const localOnlyScreenshots:string[]=[],uploadedResourceIds=new Set<string>();
   for(const item of pending.filter(item=>item.kind==='resource')){const resource=localResources.find(row=>row.id===item.id.slice('resource:'.length));if(!resource)continue;if(deletedIds.has(resource.id)){conflictedResourceIds.add(item.id);blockedUploads.current.set(`${expectedUserId}:${item.id}`,item.revision??'');continue}const validationError=getScreenshotUploadError(resource);if(validationError){await localStore.deleteOutboxIfUnchanged(item,expectedUserId);localOnlyScreenshots.push(resource.name);continue}await uploadScreenshot(syncClient,resource,expectedUserId);uploadedResourceIds.add(item.id)}
   await ensureScope();
   const heldNoteUnits=new Set(pending.filter(item=>item.kind==='note'&&item.noteConflict).map(item=>item.unitId));
   const result=await syncStudyData(syncClient,localNotes.filter(note=>!heldNoteUnits.has(note.unitId)),localProgress,localBooks,new Set(localResources.map(resource=>resource.id)),expectedUserId,deletedIds,pending);
   await ensureScope();
   const receivedNotes:Note[]=result.notes.map((n:Record<string,string>)=>({id:n.id,unitId:n.unit_id,body:n.body,updatedAt:n.updated_at}));
   const receivedProgress:Progress[]=result.progress.map((p:Record<string,string|number>)=>({unitId:String(p.unit_id),percent:Number(p.percent),page:Number(p.page),lastStudied:String(p.last_studied)}));
   const receivedResources=result.attachments as Resource[];
   const mergedSnapshot=await localStore.applySyncSnapshot({notes:receivedNotes,progress:receivedProgress,books:result.books??[]},expectedUserId,localNotes,result.rejectedNoteUnits,localProgress,result.rejectedProgressUnits);
   const conflictedNoteIds=new Set(mergedSnapshot.noteConflicts.map(item=>item.id));
   for(const item of mergedSnapshot.noteConflicts)blockedUploads.current.set(`${expectedUserId}:${item.id}`,item.revision??'');
   const conflictedProgressIds=new Set(mergedSnapshot.progressConflicts.map(item=>item.id));
   for(const item of mergedSnapshot.progressConflicts)blockedUploads.current.set(`${expectedUserId}:${item.id}`,item.revision??'');
   let receivedCount=0;for(const resource of receivedResources)if(await localStore.saveDownloadedResource(resource,expectedUserId))receivedCount++;
   const retainedIds=new Set<string>();for(const deletedId of deletedIds){const outcome=await localStore.applyScreenshotDeletion(deletedId,expectedUserId);if(outcome==='pending'||outcome==='unverified')retainedIds.add(deletedId)}
   const retainedDeletions=retainedIds.size;
   for(const item of pending.filter(item=>item.kind==='note'||item.kind==='progress'||item.kind==='resource'||item.kind==='catalog'||item.kind==='delete-attachment')){if(conflictedResourceIds.has(item.id)||conflictedNoteIds.has(item.id)||conflictedProgressIds.has(item.id))continue;if(item.kind==='resource'&&uploadedResourceIds.has(item.id))await localStore.confirmUploadedResource(item,expectedUserId);else await localStore.deleteOutboxIfUnchanged(item,expectedUserId)}
   const nextResources=await localStore.allResources(expectedUserId);await ensureScope();
   setBooks(current=>mergeBookCatalog(mergedSnapshot.books,current));setNotes(current=>mergeLatestByUnit(mergedSnapshot.notes,current,'unitId','updatedAt'));setProgress(current=>mergeLatestByUnit(mergedSnapshot.progress,current,'unitId','lastStudied'));setResources(nextResources);
   setScreenshotConflicts({scope:expectedUserId,ids:retainedIds});
   setNoteConflicts({scope:expectedUserId,items:mergedSnapshot.noteConflicts});
   setProgressConflicts({scope:expectedUserId,items:mergedSnapshot.progressConflicts});
   setSyncState(retainedDeletions||mergedSnapshot.noteConflicts.length||mergedSnapshot.progressConflicts.length?'pending':'ready');pollHalted.current=null;syncSucceeded=true;syncRetryAttempts.current=0;lastSuccessfulSyncUser.current=expectedUserId;
   if(trigger!=='poll')notify(`同步完成：${receivedNotes.length} 条笔记、${receivedProgress.length} 条进度、${receivedCount} 张截图${localOnlyScreenshots.length?`；${localOnlyScreenshots.length} 张不支持的截图已保留在本机`:''}${retainedDeletions?`；${retainedDeletions} 张本地截图与云端删除存在冲突，已保留。可在单元资料中选择“保留并重新同步”`:''}${mergedSnapshot.noteConflicts.length?`；${mergedSnapshot.noteConflicts.length} 条笔记存在冲突，请到对应单元处理`:''}${mergedSnapshot.progressConflicts.length?`；${mergedSnapshot.progressConflicts.length} 条学习进度存在冲突，请到对应单元处理`:''}`);
  }catch(error){
   if(activeUserScope.current===expectedUserId&&localStore.currentScope()===expectedUserId)setSyncState('error');
   retryableFailure=isRetryableSyncError(error,navigator.onLine);
   if(!retryableFailure)pollHalted.current=expectedUserId;
   if(trigger!=='poll')notify(error instanceof Error?error.message:'同步失败，请检查配置和网络');
  }finally{
   syncInFlight.current=false;
   if(syncSucceeded&&activeUserScope.current===expectedUserId&&desiredUserScope.current===expectedUserId&&localStore.currentScope()===expectedUserId&&navigator.onLine){void localStore.allOutbox(expectedUserId).then(items=>{if(items.some(item=>blockedUploads.current.get(`${expectedUserId}:${item.id}`)!==(item.revision??'')))window.setTimeout(()=>void runSync('auto'),350)}).catch(()=>{})}
   else if(retryableFailure&&syncRetryAttempts.current<3&&client===syncClient&&activeUserScope.current===expectedUserId&&desiredUserScope.current===expectedUserId&&localStore.currentScope()===expectedUserId){
    const delays=[1000,3000,8000],delay=delays[syncRetryAttempts.current++];
    syncRetryTimer.current=window.setTimeout(()=>{syncRetryTimer.current=null;if(navigator.onLine&&client===syncClient&&activeUserScope.current===expectedUserId&&desiredUserScope.current===expectedUserId&&localStore.currentScope()===expectedUserId)void runSync('auto')},delay);
   }
  }
 }
 useEffect(()=>{if(!client||!account)return;const userId=activeUserScope.current;if(!userId||localStore.currentScope()!==userId)return;let cancelled=false;const syncIfNeeded=()=>{if(!navigator.onLine)return;void localStore.allOutbox(userId).then(items=>{if(!cancelled&&(items.some(item=>blockedUploads.current.get(`${userId}:${item.id}`)!==(item.revision??''))||lastSuccessfulSyncUser.current!==userId))void runSync('auto')}).catch(()=>{})};const timer=window.setTimeout(syncIfNeeded,1200);window.addEventListener('online',syncIfNeeded);return()=>{cancelled=true;clearTimeout(timer);window.removeEventListener('online',syncIfNeeded)}},[client,account,notes,progress,books,resources]);
 // Pull changes from other devices while this workspace is visible, without
 // repeatedly retrying permission/configuration failures or syncing hidden tabs.
 useEffect(()=>{
  if(!client||!account)return;
  const userId=activeUserScope.current;if(!userId||localStore.currentScope()!==userId)return;
  const pull=(force=false)=>{
   if(!navigator.onLine||document.visibilityState!=='visible'||syncInFlight.current||activeUserScope.current!==userId||desiredUserScope.current!==userId||localStore.currentScope()!==userId)return;
   if(!force&&pollHalted.current===userId)return;
   const last=lastSyncAttempt.current;
   if(!force&&last?.userId===userId&&Date.now()-last.at<60000)return;
   void runSync('poll');
  };
  const interval=window.setInterval(()=>pull(),60000);
  const onVisible=()=>pull();
  const onOnline=()=>{pollHalted.current=null;pull(true)};
  document.addEventListener('visibilitychange',onVisible);window.addEventListener('online',onOnline);
  return()=>{clearInterval(interval);document.removeEventListener('visibilitychange',onVisible);window.removeEventListener('online',onOnline)};
 },[client,account]);
 async function removeResource(item:Resource){const scope=localStore.currentScope();if(!window.confirm(`只从“${unit?.title??'当前单元'}”移除此导入副本？\n\n${item.name}\n\n原始文件不会删除。${item.kind==='image'?'已同步的截图会在下次同步时从云端删除；其他设备同步时会移除已确认的副本；有本地待同步修改的副本会保留。':''}`))return;try{if(item.kind==='image'){await localStore.deleteScreenshotAndQueue(item.id,{id:`delete-attachment:${item.id}`,kind:'delete-attachment',unitId:item.unitId,resourceName:item.name,updatedAt:new Date().toISOString()},scope)}else await localStore.deleteResource(item.id,scope);if(localStore.currentScope()===scope){setResources(current=>current.filter(resource=>resource.id!==item.id));if(item.kind==='image')setSyncState('pending')}if(preview?.id===item.id)setPreview(null);notify('已从本单元移除导入副本')}catch(error){notify(error instanceof Error?`移除失败：${error.message}`:'移除失败')}}
async function savePdfScreenshot(blob:Blob,pageNumber:number){const source=preview;if(!source||source.kind!=='pdf')return;const scope=localStore.currentScope(),createdAt=new Date().toISOString(),safeBase=source.name.replace(/\.pdf$/i,'').replace(/[\\/:*?"<>|]+/g,'-').trim().slice(0,72)||'PDF',clock=createdAt.slice(11,16).replace(':','-'),item:Resource={id:id(),unitId:source.unitId,name:`${safeBase} · 第${pageNumber}页 · ${clock}.png`,kind:'image',mime:'image/png',blob,createdAt};try{const cloudError=getScreenshotUploadError(item);if(cloudError)await localStore.saveResource(item,scope);else await saveAndQueue('resources',item,{id:`resource:${item.id}`,kind:'resource',unitId:item.unitId,updatedAt:item.createdAt},scope);if(localStore.currentScope()===scope)setResources(current=>[...current,item]);notify(cloudError?`本页截图已保存在本机；${cloudError}`:'本页截图已保存到单元资料')}catch(error){notify(error instanceof Error?`截图保存失败：${error.message}`:'截图保存失败');throw error}}
async function keepConflictedScreenshot(item:Resource){
 const scope=localStore.currentScope();if(screenshotConflicts.scope!==scope||!screenshotConflicts.ids.has(item.id))return;
 if(!window.confirm(`将“${item.name}”保留为新的截图并重新同步？\n\n内容不会改变，云端删除的旧副本不会恢复。`))return;
 try{const copy=await localStore.keepScreenshotAsNew(item.id,id(),scope);if(localStore.currentScope()!==scope)return;
  setResources(current=>current.map(resource=>resource.id===item.id?copy:resource));
  setScreenshotConflicts(current=>{if(current.scope!==scope)return current;const ids=new Set(current.ids);ids.delete(item.id);return {scope,ids}});
  setSyncState('pending');notify('截图已保留为新副本，等待同步');
 }catch(error){notify(error instanceof Error?error.message:'保留截图失败')}
}
async function resolveConflictedNote(item:OutboxItem){
 const scope=localStore.currentScope();if(noteConflicts.scope!==scope||!item.noteConflict)return;
 if(!window.confirm('确认用当前本地笔记替换云端版本？\n\n请先查看下方云端内容，并将需要保留的内容复制或合并到本地笔记。'))return;
 try{const saved=await localStore.resolveNoteConflict(item,scope);if(localStore.currentScope()!==scope)return;
  noteEdits.current.set(`${scope}: ${saved.unitId}`,saved);setNotes(current=>[...current.filter(note=>note.unitId!==saved.unitId),saved]);
  setNoteConflicts(current=>current.scope===scope?{scope,items:current.items.filter(row=>row.id!==item.id)}:current);
  blockedUploads.current.delete(`${scope}:${item.id}`);setSyncState('pending');notify('已保留当前本地笔记，等待同步');
 }catch(error){notify(error instanceof Error?error.message:'笔记冲突处理失败')}
}
async function resolveConflictedProgress(item:OutboxItem){
 const scope=localStore.currentScope();if(progressConflicts.scope!==scope||!item.progressConflict)return;
 if(!window.confirm('确认用当前本地进度和页码替换云端版本？请先查看云端进度。'))return;
 try{const saved=await localStore.resolveProgressConflict(item,scope);if(localStore.currentScope()!==scope)return;
  setProgress(current=>[...current.filter(row=>row.unitId!==saved.unitId),saved]);
  setProgressConflicts(current=>current.scope===scope?{scope,items:current.items.filter(row=>row.id!==item.id)}:current);
  blockedUploads.current.delete(`${scope}:${item.id}`);setSyncState('pending');notify('已保留当前本地进度，等待同步');
 }catch(error){notify(error instanceof Error?error.message:'进度冲突处理失败')}
}
async function syncImage(item:Resource){if(!client){notify('截图已保存在本机。设置云端并登录后可上传同步');return}const validationError=getScreenshotUploadError(item);if(validationError){notify(`${validationError}，原图仍保存在本机，未加入云端队列`);return}const scope=localStore.currentScope();try{await queueSync({id:`resource:${item.id}`,kind:'resource',unitId:item.unitId,updatedAt:item.createdAt},scope);if(!navigator.onLine){notify('截图已加入待同步队列，网络恢复后会自动上传');return}await runSync()}catch(error){notify(error instanceof Error?error.message:'截图上传失败')}}
 async function logout(){if(!client)return;const {error}=await client.auth.signOut();if(error){notify(`退出登录失败：${error.message}`);return}await activateSession(null)}
 async function installApp(){if(!installPrompt)return;try{await installPrompt.prompt();const result=await installPrompt.userChoice;setInstallPrompt(null);notify(result.outcome==='accepted'?'已接受安装提示，请完成浏览器安装流程。':'已取消安装，可查看手动添加步骤。')}catch{setInstallPrompt(null);notify('无法启动一键安装，请查看手动添加步骤。')}}
 const allUnits=books.flatMap(b=>b.units.map(u=>({book:b,unit:u})));const unitResources=resources.filter(r=>r.unitId===unit?.id);const bookProgress=progress.filter(p=>book?.units.some(u=>u.id===p.unitId));const overall=Math.round(bookProgress.length?bookProgress.reduce((sum,p)=>sum+p.percent,0)/book.units.length:book?.progress??0);const currentUnitPage=progress.find(p=>p.unitId===unit?.id)?.page??1;
 if(!scopeReady)return <div className="scope-loading">正在打开学习空间…</div>;
 return <div className="app-shell">
  <aside className={`sidebar ${mobileMenu?'mobile-open':''}`}><div className="brand"><div className="brand-mark">E<span>.</span></div><div><strong>english studio</strong><small>YOUR PERSONAL LEARNING SPACE</small></div><button className="icon-only sidebar-hide" onClick={()=>setMobileMenu(false)}><X size={18}/></button></div>
   <div className="workspace-label">工作台</div><nav className="primary-nav"><button className={page==='home'?'active':''} onClick={()=>{setPage('home');setMobileMenu(false)}}><House size={18}/>首页</button><button className={page==='library'?'active':''} onClick={()=>{setPage('library');setMobileMenu(false)}}><BookOpen size={18}/>我的教材<span className="nav-count">{books.length}</span></button><button className={page==='notes'?'active':''} onClick={()=>{setPage('notes');setMobileMenu(false)}}><NotebookPen size={18}/>学习笔记</button></nav>
   <div className="workspace-label book-label">最近学习 <button title="添加教材" onClick={()=>setNewBookOpen(true)}><Plus size={14}/></button></div><div className="recent-units">{allUnits.slice(0,5).map(({book:b,unit:u})=><button key={u.id} className={u.id===unit?.id?'selected':''} onClick={()=>{setActiveBookId(b.id);setActiveUnitId(u.id);setPage('unit');setMobileMenu(false)}}><span className="unit-dot"/>{u.title}<small>{b.level.split(' · ')[0]}</small></button>)}</div>
   <div className="sidebar-bottom"><div className={`sync-mini ${syncState==='ready'?'connected':''}`}><span className="sync-indicator"/><span>{LOCAL_EDITION?'仅保存在本机':syncState==='ready'?`已同步${account?` · ${account}`:''}`:syncState==='syncing'?'正在同步…':syncState==='pending'?'待同步 · 已保存在本机':syncState==='error'?'同步失败 · 本地数据已保留':'仅保存在本机'}</span></div><button className={page==='settings'?'active':''} onClick={()=>{setPage('settings');setMobileMenu(false)}}><Settings size={18}/>设置与同步</button><div className="profile"><div className="avatar">E</div><div><strong>{account||'个人学习空间'}</strong><small>{account?'云端账号':'此设备'}</small></div><button className="icon-only" title="帮助"><CircleHelp size={17}/></button></div></div>
  </aside>
  <main className="main-area"><header className="topbar"><button className="icon-only mobile-menu" onClick={()=>setMobileMenu(true)}><PanelLeftClose size={19}/></button><div className="breadcrumb">学习空间 <ChevronRight size={14}/><span>{page==='home'?'首页':page==='library'?'我的教材':page==='unit'?unit?.title:page==='notes'?'学习笔记':'设置与同步'}</span></div><div className="top-actions"><div className="search-box"><Search size={16}/><input placeholder="搜索教材、单元、笔记…" value={search} onChange={e=>setSearch(e.target.value)} /></div><button className="sync-button" onClick={()=>void runSync('manual')}><Cloud size={16}/><span>{LOCAL_EDITION?'本地使用':syncState==='syncing'?'同步中':syncState==='pending'?'待同步':syncState==='error'?'重试同步':'同步'}</span></button></div></header>
   <div className="page-content">
     {page==='home'&&<><div className="section-heading home-heading"><h2>继续学习</h2></div>
     <section className="continue-card"><div className="continue-info"><div className="book-kicker">{book?.title} · {book?.level}</div><h3>{unit?.title??'选择一个学习单元'}</h3><div className="progress-meta"><span>本书进度</span><b>{overall}%</b></div><div className="progress-track"><i style={{width:`${overall}%`}}/></div><button className="primary-button" onClick={()=>setPage('unit')}>打开单元 <ChevronRight size={16}/></button></div></section>
     <div className="section-heading compact"><h2>我的教材</h2><button className="add-button" onClick={()=>setNewBookOpen(true)}><Plus size={16}/>添加教材</button></div><section className="book-grid">{books.slice(0,2).map(b=><button className="book-tile" key={b.id} onClick={()=>{setActiveBookId(b.id);setPage('library')}}><div className="tile-info"><span>{b.level}</span><strong>{b.title}</strong><small>{b.author} · {b.units.length} 个单元</small></div><ChevronRight className="tile-arrow" size={18}/></button>)}</section></>}
    {page==='library'&&<><section className="page-intro"><h1>我的教材</h1><button className="primary-button intro-action" onClick={()=>setNewBookOpen(true)}><Plus size={16}/>添加教材</button></section>{books.map(b=><article className="library-book" key={b.id}><div className="library-main"><div className="library-title"><div><span className="book-kicker">{b.level}</span><h2>{b.title}</h2><p>{b.author}</p><button className="text-button" onClick={()=>void renameCatalog(b.id)}>编辑教材名称</button></div><button className="outline-button" onClick={()=>{setActiveBookId(b.id);setPage('unit');setActiveUnitId(b.units[0].id)}}>打开教材 <ArrowUpRight size={15}/></button></div><div className="library-progress"><span>整体进度</span><div className="progress-track"><i style={{width:`${Math.round((progress.filter(p=>b.units.some(u=>u.id===p.unitId)).reduce((sum,p)=>sum+p.percent,0)/b.units.length)||b.progress)}%`}}/></div><b>{Math.round((progress.filter(p=>b.units.some(u=>u.id===p.unitId)).reduce((sum,p)=>sum+p.percent,0)/b.units.length)||b.progress)}%</b></div><div className="unit-list-heading"><strong>学习单元</strong><button className="text-button" onClick={()=>setActiveBookId(b.id)}>共 {b.units.length} 个 <ChevronDown size={14}/></button><button className="unit-add" onClick={()=>{setActiveBookId(b.id);document.getElementById('new-unit')?.focus()}}><Plus size={14}/>添加单元</button></div><div className="unit-list">{b.units.filter(u=>(u.title+u.subtitle).toLowerCase().includes(search.toLowerCase())).map((u,index)=><button key={u.id} className="unit-row" onClick={()=>{setActiveBookId(b.id);setActiveUnitId(u.id);setPage('unit')}}><span className="unit-number">{String(index+1).padStart(2,'0')}</span><span className="unit-name"><strong>{u.title}</strong><small>{u.subtitle}</small></span><span className="unit-progress">{progress.find(p=>p.unitId===u.id)?.percent??0}%</span><ChevronRight size={17}/></button>)}</div>{activeBookId===b.id&&<form className="inline-add" onSubmit={e=>{e.preventDefault();void addUnit()}}><input id="new-unit" aria-label="新单元名称" placeholder="新单元名称，例如 Unit 5" value={newUnitName} onChange={e=>setNewUnitName(e.target.value)} /><button type="submit"><Plus size={15}/>添加</button></form>}</div></article>)}</>}
    {page==='unit'&&unit&&<><section className="unit-hero"><div className="eyebrow"><button className="crumb-button" onClick={()=>setPage('library')}>{book.title}</button><ChevronRight size={13}/>{book.level}</div><div className="unit-title-row"><div><h1>{unit.title}</h1><p>{unit.subtitle} <span>·</span> {unit.lessons.length} 个课程</p></div><button className="outline-button" onClick={()=>document.getElementById('resource-input')?.click()}><Upload size={15}/>导入学习资料</button><input id="resource-input" type="file" multiple accept=".pdf,.mp3,.m4a,.wav,.ogg,.mp4,.mov,.webm,.png,.jpg,.jpeg,.webp,audio/*,video/*,image/*" hidden onChange={e=>void importFiles(e)}/></div><div className="lesson-chips">{unit.lessons.map((lesson,index)=><button key={lesson} className="lesson-chip" onClick={()=>void updateProgress({percent:Math.max(progress.find(p=>p.unitId===unit.id)?.percent??0,Math.round((index+1)/unit.lessons.length*100))})}><span>{String(index+1).padStart(2,'0')}</span>{lesson}</button>)}</div></section>
     <button className="text-button" onClick={()=>void renameCatalog(book!.id,unit!.id)}>编辑单元名称</button><div className="unit-workspace"><div className="workspace-main"><div className="content-card resource-card"><div className="card-heading"><div><span className="eyebrow">LEARNING MATERIALS</span><h2>本单元资料</h2></div><label className="small-upload"><Upload size={14}/>导入<input type="file" multiple hidden accept=".pdf,.mp3,.m4a,.wav,.ogg,.mp4,.mov,.webm,.png,.jpg,.jpeg,.webp,audio/*,video/*,image/*" onChange={e=>void importFiles(e)}/></label></div>{demoFailure.scope===localStore.currentScope()&&demoFailure.failed&&unit.id==='unit-03'&&<p className="resource-warning" role="status">示例资料暂时无法加载或保存，请检查浏览器存储后刷新重试。</p>}{unitResources.length===0?<div className="empty-resources"><div className="empty-icon"><BookOpen size={25}/></div><strong>先从一份资料开始</strong><p>导入 PDF、听力音频、视频，或添加学习截图。文件只保存在此设备。</p><button className="outline-button" onClick={()=>document.getElementById('resource-input')?.click()}><Plus size={15}/>选择本地文件</button><span>支持 PDF · MP3 · M4A · MP4 · PNG · JPG</span></div>:<div className="resource-list">{unitResources.map(item=>{const Icon=mediaIcon(item.kind);return <div className="resource-row" key={item.id}><span className={`file-icon ${item.kind}`}><Icon size={18}/></span><button className="resource-name" onClick={()=>setPreview(item)}><strong>{item.name}</strong><small>{item.kind.toUpperCase()} · {(item.blob.size/1024/1024).toFixed(1)} MB</small></button>{!LOCAL_EDITION&&item.kind==='image'&&(screenshotConflicts.scope===localStore.currentScope()&&screenshotConflicts.ids.has(item.id)?<button className="resource-action" onClick={()=>void keepConflictedScreenshot(item)}>保留并重新同步</button>:<button className="resource-action" onClick={()=>void syncImage(item)}>上传云端</button>)}{item.kind==='audio'&&<button className="play-button" onClick={()=>setPreview(item)}><Play size={15} fill="currentColor"/></button>}{item.kind==='pdf'&&<button className="resource-action" onClick={()=>setPreview(item)}>打开阅读</button>}<button className="resource-action" aria-label={`删除 ${item.name}`} title="只从本单元移除导入副本" onClick={()=>void removeResource(item)}>移除</button></div>})}</div>}</div>
      <div className="content-card notes-card"><div className="card-heading"><div><span className="eyebrow">UNIT NOTES</span><h2>学习笔记</h2></div><span className="save-state"><Check size={13}/>自动保存</span></div><textarea value={noteText} onChange={e=>{setNoteText(e.target.value);void persistNote(e.target.value)}} placeholder="记下今天学到的表达、语法疑问，或想复习的内容…"/>{noteConflicts.scope===localStore.currentScope()&&noteConflicts.items.filter(item=>item.unitId===unit?.id&&item.noteConflict).map(item=><div className="note-conflict" key={item.id}><strong>笔记存在冲突</strong><p>本地修改已保留，暂未覆盖云端。请查看云端版本，按需复制并合并到上方笔记。</p><label>云端版本<textarea readOnly value={item.noteConflict?.body??''}/></label><button className="outline-button" onClick={()=>void resolveConflictedNote(item)}>用本地笔记同步</button></div>)}<div className="notes-footer"><span>{noteText.length} 个字符 · 本机自动保存，云端{LOCAL_EDITION?'暂未启用':account?'已启用':'待配置'}</span><span className="keyboard-hint">支持随时继续编辑</span></div></div></div>
      <aside className="workspace-aside"><div className="content-card progress-card"><div className="card-heading"><div><span className="eyebrow">YOUR PROGRESS</span><h2>学习进度</h2></div><span className="progress-ring-label">{progress.find(p=>p.unitId===unit.id)?.percent??0}%</span></div><div className="progress-track"><i style={{width:`${progress.find(p=>p.unitId===unit.id)?.percent??0}%`}}/></div><p>阅读页码已保存；打开 PDF 时从此页开始</p><label className="page-input">当前页码 <input min="1" step="1" type="number" value={progress.find(p=>p.unitId===unit.id)?.page??1} onChange={e=>void updateProgress({page:normalizePageNumber(Number(e.target.value)),percent:Math.max(progress.find(p=>p.unitId===unit.id)?.percent??0,10)})}/></label>{progressConflicts.scope===localStore.currentScope()&&progressConflicts.items.filter(item=>item.unitId===unit.id&&item.progressConflict).map(item=><div className="note-conflict" key={item.id}><strong>学习进度存在冲突</strong><p>本地进度已保留。云端为第 {item.progressConflict?.page} 页、{item.progressConflict?.percent}% 完成。</p><button className="outline-button" onClick={()=>void resolveConflictedProgress(item)}>用本地进度同步</button></div>)}<button className="mark-done" onClick={()=>void updateProgress({percent:100})}><Check size={15}/>标记本单元完成</button></div><div className="content-card lesson-card"><span className="eyebrow">IN THIS UNIT</span><h3>本单元学习安排</h3>{unit.lessons.map((lesson,index)=><button className="lesson-row" key={lesson} onClick={()=>void updateProgress({percent:Math.max(progress.find(p=>p.unitId===unit.id)?.percent??0,Math.round((index+1)/unit.lessons.length*100))})}><span>{String(index+1).padStart(2,'0')}</span><strong>{lesson}</strong><ChevronRight size={14}/></button>)}</div><div className="sync-hint"><CloudOff size={16}/><p>学习记录保存在当前浏览器。请在设置中定期导出备份。</p></div></aside></div></>}
    {page==='notes'&&<><section className="page-intro"><div className="eyebrow">YOUR LEARNING JOURNAL</div><h1>学习笔记</h1><p>把学到的表达和待复习的问题留在这里。</p></section>{notes.filter(n=>n.body.trim()).length===0?<div className="blank-notes"><NotebookPen size={30}/><h2>笔记还在等你的第一句话</h2><p>打开任意单元，在学习笔记区域记录新发现。</p><button className="primary-button" onClick={()=>setPage('unit')}>回到最近学习 <ChevronRight size={15}/></button></div>:<div className="notes-list">{notes.filter(n=>n.body.trim()).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).map(n=>{const link=allUnits.find(x=>x.unit.id===n.unitId);return <button className="note-entry" key={n.id} onClick={()=>{if(link){setActiveBookId(link.book.id);setActiveUnitId(link.unit.id);setPage('unit')}}}><span className="note-entry-icon"><NotebookPen size={17}/></span><span><strong>{link?.unit.title??'已归档单元'}</strong><small>{link?.book.title??''} · {new Date(n.updatedAt).toLocaleString('zh-CN')}</small><p>{n.body}</p></span><ChevronRight size={17}/></button>})}</div>}</>}
    {page==='settings'&&<><section className="page-intro"><div className="eyebrow">PREFERENCES & CLOUD</div><h1>设置与同步</h1><p>本地版：数据保存在当前浏览器。更换浏览器或地址、清除站点数据可能无法看到资料；请定期导出 ZIP 备份。云同步暂未启用。</p></section><div className="settings-grid"><section className="content-card settings-card"><div className="settings-title"><div className="settings-symbol"><Cloud size={19}/></div><div><h2>云端账号与同步（暂未启用）</h2><p>Supabase Auth · Database · Storage</p></div><span className={`connection-pill ${account?'online':''}`}><span/>{account?'已登录':'未连接'}</span></div><div className="cloud-explainer"><CloudOff size={17}/><p>目前笔记、进度、资料都存在本机浏览器。为保护学习隐私，云同步需要你自己的 Supabase 项目。完成下方配置后，即可注册/登录并同步笔记与进度；截图通过私有 Storage 上传。邮箱验证会返回当前站点（{window.location.origin}），需先在 Supabase Auth → URL Configuration 的 Redirect URLs 中允许该地址。</p></div>{!window.isSecureContext&&<p role="status">当前是 HTTP 局域网预览。云账号仅能通过 HTTPS 或本机 localhost 使用，本地学习仍可继续。</p>}<label className="field-label">Supabase Project URL<input disabled={!window.isSecureContext} placeholder="https://your-project.supabase.co" value={config.url} onChange={e=>setConfig({...config,url:e.target.value.trim()})}/></label><label className="field-label">Publishable Key / anon key<input disabled={!window.isSecureContext} type="password" placeholder="sb_publishable_… 或 anon key" value={config.key} onChange={e=>setConfig({...config,key:e.target.value.trim()})}/></label><div className="settings-actions"><button className="primary-button" disabled={!window.isSecureContext} onClick={()=>{try{if(!config.url||!config.key)throw new Error('请填写项目地址与公开密钥');new URL(config.url);const nextClient=makeClient(config);localStorage.setItem('els.supabase.url',config.url);localStorage.setItem('els.supabase.key',config.key);setScopeReady(false);setAccount('');setClient(nextClient);notify('云端配置已保存在本机，可登录账号了')}catch(e){setScopeReady(true);notify(e instanceof Error?e.message:'配置无效')}}}>保存云端配置</button>{client&&account&&<button className="outline-button" onClick={()=>void logout()}>退出登录</button>}</div>{client&&!account&&<div className="auth-panel"><h3>登录或创建账号</h3><div className="auth-fields"><input type="email" autoComplete="email" placeholder="邮箱地址" value={email} onChange={e=>setEmail(e.target.value)}/><input type="password" autoComplete="current-password" placeholder="密码（至少 6 位）" value={password} onChange={e=>setPassword(e.target.value)}/></div><div className="settings-actions"><button className="primary-button" onClick={()=>void signIn('in')}>登录</button><button className="outline-button" onClick={()=>void signIn('up')}>创建账号</button></div></div>}{client&&account&&<div className="logged-in"><Check size={17}/><span>已登录 <strong>{account}</strong>。点击页面顶部“同步”同步笔记和学习进度。</span><button onClick={()=>void runSync('manual')}>立即同步 <ArrowUpRight size={14}/></button></div>}</section>
      <section className="content-card install-card"><div className="settings-title"><div className="settings-symbol amber"><Download size={18}/></div><div><h2>安装到设备</h2><p>添加到主屏幕或程序坞，方便继续学习</p></div>{isInstalled&&<span className="connection-pill online"><span/>已安装</span>}</div>{!isInstalled&&installPrompt&&<button className="primary-button install-action" onClick={()=>void installApp()}><Download size={15}/>安装应用</button>}{!isInstalled&&!installPrompt&&<p className="install-unavailable">此浏览器未提供一键安装，可按下方步骤手动添加。</p>}<details className="install-help"><summary>查看各设备安装方式</summary><ul><li><b>Android 平板：</b>Chrome/Edge 菜单 → 安装应用或添加到主屏幕。</li><li><b>Mac：</b>Safari“文件 → 添加到程序坞”；Chrome/Edge 地址栏附近选择“安装应用”。</li><li><b>iPhone / iPad：</b>用 Safari 打开，点“分享 → 添加到主屏幕”。</li></ul><small>请通过 HTTPS 站点访问。这是 PWA，不是 APK 或原生 App。</small></details></section><section className="content-card setup-card"><span className="eyebrow">ONE-TIME SETUP</span><h2>启用云同步</h2><p>在 Supabase 创建项目并启用 Email Auth。已有项目请先备份并更新所有设备；执行迁移后旧版将无法同步笔记和进度。</p><a className="outline-button" href="/supabase-setup.sql" download="english-learning-studio-supabase-setup.sql"><Download size={14}/>下载完整初始化 SQL</a><ol><li><span>01</span><div><strong>创建 Supabase 项目</strong><small>前往 supabase.com，新建项目并启用 Email Auth。</small></div></li><li><span>02</span><div><strong>运行十份项目迁移 SQL</strong><small>将下载的 SQL 文件完整粘贴到项目 SQL Editor 并执行，包含 <code>001</code>–<code>010</code> 十份迁移。</small></div></li><li><span>03</span><div><strong>填写公开连接信息</strong><small>复制 Project URL 和 Publishable/anon Key 到左侧表单。</small></div></li><li><span>04</span><div><strong>在另一台设备登录</strong><small>两端使用同一云端账号，点“同步”加载笔记和进度。</small></div></li></ol><div className="privacy-note"><Check size={15}/>管理密钥不需要、也不应填写到客户端。</div></section><section className="content-card local-settings"><div className="settings-title"><div className="settings-symbol amber"><BookOpen size={18}/></div><div><h2>本地资料与存储</h2><p>支持 ZIP 完整备份与安全合并恢复</p></div></div><p>浏览器存储压力下可能自动清理本地资料，可申请降低此风险；清除站点数据仍会删除资料。PDF、音频和视频不会自动同步，截图可单独上传。请定期下载完整备份。</p><div className="settings-actions"><button className="primary-button" disabled={backupBusy!==null} onClick={()=>void exportBackup()}><Download size={15}/>{backupBusy==='export'?'正在生成备份…':'下载完整备份'}</button><label className="outline-button"><Upload size={15}/>{backupBusy==='import'?'正在检查备份…':'选择备份恢复'}<input type="file" accept=".zip,application/zip" hidden disabled={backupBusy!==null} onChange={e=>void importBackup(e)}/></label></div><div className="storage-meter"><span>此浏览器中的导入文件</span><b>{resources.length} 个文件</b></div><div className="storage-protection"><span>自动清理保护</span><strong>{({checking:'检查中…',protected:'已保护',available:'未保护',unsupported:'不支持',error:'状态未知'} as const)[storageStatus]}</strong>{(storageStatus==='available'||storageStatus==='error')&&<button onClick={()=>void protectLocalStorage()}>申请保留</button>}</div>{backupInfo&&<div className="backup-meta"><span>最近备份：{new Date(backupInfo.createdAt).toLocaleString('zh-CN')}</span><small>{backupInfo.name} · {(backupInfo.bytes/1024/1024).toFixed(1)} MB</small></div>}</section></div></>}
   </div></main>
  {message&&<div className="toast"><Check size={16}/>{message}</div>}{newBookOpen&&<div className="modal-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget)setNewBookOpen(false)}}><div className="modal"><button className="modal-close" onClick={()=>setNewBookOpen(false)}><X size={18}/></button><div className="modal-icon"><BookOpen size={22}/></div><span className="eyebrow">GROW YOUR LIBRARY</span><h2>添加一本教材</h2><p>建立新的教材空间，之后可逐个添加单元和本地资料。</p><label className="field-label">教材名称<input autoFocus placeholder="例如：English Grammar in Use" value={newBookName} onChange={e=>setNewBookName(e.target.value)} onKeyDown={e=>{if(e.key==='Enter')void addBook()}} /></label><button className="primary-button modal-submit" onClick={()=>void addBook()}>创建教材 <ChevronRight size={15}/></button></div></div>}
  {preview&&<div className="modal-backdrop preview-backdrop"><div className="media-modal"><div className="media-modal-head"><div><span className="eyebrow">{preview.kind.toUpperCase()} · {unit?.title}</span><strong>{preview.name}</strong></div><button className="icon-only" aria-label="关闭阅读器" onClick={()=>{if(annotationDirty.current&&!window.confirm('关闭会清除尚未保存的标注。请先保存截图，确定关闭吗？'))return;annotationDirty.current=false;setPreview(null)}}><X size={18}/></button></div>{preview.kind==='pdf'?<PdfReader key={preview.id} blob={preview.blob} name={preview.name} initialPage={currentUnitPage} fallbackUrl={previewUrl} onPageChange={page=>void updateProgress({page})} onCapture={savePdfScreenshot} onDirtyChange={dirty=>{annotationDirty.current=dirty}}/>:preview.kind==='audio'?<div className="audio-preview"><div className="audio-disc"><Headphones size={32}/></div><h3>{preview.name}</h3><audio controls autoPlay src={previewUrl||undefined}/></div>:preview.kind==='video'?<video controls autoPlay src={previewUrl||undefined}/>:<img className="image-preview" src={previewUrl||undefined} alt={preview.name}/>}</div></div>}
 </div>
}
export default App;
