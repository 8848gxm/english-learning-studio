import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'node:test';
import ts from 'typescript';

function makeFakeClient(userId, shared = null) {
  const tables = shared?.tables ?? {
    study_notes: [{ id: `${userId}:unit-remote`, user_id: userId, unit_id: 'unit-remote', body: 'cloud note', updated_at: '2026-10-27T10:00:00.000Z' }],
    unit_progress: [{ user_id: userId, unit_id: 'unit-remote', percent: 20, page: 4, last_studied: '2026-10-27T10:00:00.000Z' }],
    study_books: [],
    study_attachments: [],
    study_attachment_deletions: [],
  };
  const objects = shared?.objects ?? new Map();
  const faults = {metadata:null,marker:null,remove:null,noteRace:null,progressRace:null};
  const writes=[];

  class Query {
    constructor(table) { this.table = table; this.filters = []; this.operation = 'select'; this.single = false; this.counted=false; }
    select(columns,options) { this.operation = 'select';this.counted=options?.count==='exact'; return this; }
    order(key) { this.orderKey=key; return this; }
    limit(value) { this.pageLimit=value; return this; }
    gt(key,value) { this.after=[key,value]; return this; }
    eq(field, value) { this.filters.push([field, value]); return this; }
    upsert(rows, options) { this.operation = 'upsert'; this.rows = Array.isArray(rows) ? rows : [rows]; this.conflict = options.onConflict.split(','); return this; }
    delete() { this.operation = 'delete'; return this; }
    maybeSingle() { this.single = true; return this; }
    matches(row) { return this.filters.every(([field, value]) => row[field] === value); }
    async execute() {
      const rows = tables[this.table];
      if(this.table==='study_attachment_deletions' && faults.marker) return {data:null,error:faults.marker,status:503};
      if (this.operation === 'upsert') {
        writes.push({table:this.table,rows:this.rows});
        if(this.table==='study_attachments' && faults.metadata)return {data:null,error:faults.metadata,status:409};
        for (const next of this.rows) {
          const existing = rows.find(row => this.conflict.every(field => row[field] === next[field]));
          if (existing) Object.assign(existing, next);
          else rows.push({ ...next });
        }
        return { data: null, error: null };
      }
      let matches = rows.filter(row => this.matches(row));
      if(this.after)matches=matches.filter(row=>row[this.after[0]]>this.after[1]);
      if(this.orderKey)matches.sort((a,b)=>a[this.orderKey]<b[this.orderKey]?-1:a[this.orderKey]>b[this.orderKey]?1:0);
      const count=matches.length;if(this.pageLimit)matches=matches.slice(0,Math.min(this.pageLimit,2));
      if (this.operation === 'delete') {
        tables[this.table] = rows.filter(row => !this.matches(row));
        return { data: null, error: null };
      }
      return { data: this.single ? (matches[0] ? { ...matches[0] } : null) : matches.map(row => ({ ...row })), error: null, count:this.counted?count:null };
    }
    then(resolve, reject) { return this.execute().then(resolve, reject); }
  }

  return {
    tables,
    objects,
    faults,
    writes,
    auth: { getUser: async () => ({ data: { user: { id: userId } }, error: null }) },
    from: table => new Query(table),
    rpc: async (name, args) => {
      if(name==='write_unit_progress_if_unchanged'){
        if(args.p_expected_exists&&Date.parse(args.p_last_studied)<=Date.parse(args.p_expected_last_studied))return {data:null,error:{code:'22023'},status:400};
        const found=tables.unit_progress.find(row=>row.user_id===userId&&row.unit_id===args.p_unit_id);
        if(found&&faults.progressRace){Object.assign(found,faults.progressRace);faults.progressRace=null;}
        const matches=args.p_expected_exists?found&&found.percent===args.p_expected_percent&&found.page===args.p_expected_page&&Date.parse(found.last_studied)===Date.parse(args.p_expected_last_studied):!found;
        if(!matches)return {data:false,error:null};
        const row={user_id:userId,unit_id:args.p_unit_id,percent:args.p_percent,page:args.p_page,last_studied:args.p_last_studied};
        writes.push({table:'unit_progress',rows:[row]});if(found)Object.assign(found,row);else tables.unit_progress.push(row);
        return {data:true,error:null};
      }
      if(name==='write_study_note_if_unchanged'){
        if(args.p_expected_exists&&Date.parse(args.p_updated_at)<=Date.parse(args.p_expected_updated_at))return {data:null,error:{code:'22023',message:'non-advancing timestamp'},status:400};
        const found=tables.study_notes.find(row=>row.user_id===userId&&row.unit_id===args.p_unit_id);
        if(found&&faults.noteRace){Object.assign(found,faults.noteRace);faults.noteRace=null;}
        const matches=args.p_expected_exists?found&&found.body===args.p_expected_body&&Date.parse(found.updated_at)===Date.parse(args.p_expected_updated_at):!found;
        if(!matches)return {data:false,error:null};
        const row={id:`${userId}:${args.p_unit_id}`,user_id:userId,unit_id:args.p_unit_id,body:args.p_body,updated_at:args.p_updated_at};
        writes.push({table:'study_notes',rows:[row]});if(found)Object.assign(found,row);else tables.study_notes.push(row);
        return {data:true,error:null};
      }
      assert.equal(name,'mark_screenshot_deleted'); const id=args.p_attachment_id; if(!tables.study_attachment_deletions.some(row=>row.user_id===userId&&row.attachment_id===id)) tables.study_attachment_deletions.push({user_id:userId,attachment_id:id,deleted_at:'2026-11-06T00:00:00Z'});return {data:null,error:null};
    },
    storage: { from: () => ({
      upload: async (path, blob) => { objects.set(path, blob); return { data: { path }, error: null }; },
      download: async path => ({ data: objects.get(path) ?? null, error: objects.has(path) ? null : new Error('screenshot not found') }),
      remove: async paths => { if(faults.remove)return {data:null,error:faults.remove,status:503};for (const path of paths) objects.delete(path); return { data: null, error: null }; },
    }) },
  };
}

test('sync contract merges local writes with cloud-only study data and checks the session user', async () => {
  const sourcePath = fileURLToPath(new URL('../src/lib/sync.ts', import.meta.url));
  const runtimePath = fileURLToPath(new URL(`../src/lib/.sync-contract-${process.pid}.mjs`, import.meta.url));
  const source = readFileSync(sourcePath, 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  writeFileSync(runtimePath, compiled);

  try {
    const { syncStudyData, uploadScreenshot, deleteScreenshot, getScreenshotUploadError } = await import(`${pathToFileURL(runtimePath).href}?run=${Date.now()}`);
    const client = makeFakeClient('user-a');
    const result = await syncStudyData(
      client,
      [{ id: 'note-local', unitId: 'unit-local', body: 'local note', updatedAt: '2026-10-28T10:00:00.000Z' }],
      [{ unitId: 'unit-local', percent: 50, page: 12, lastStudied: '2026-10-28T10:00:00.000Z' }],
      [],
      new Set(),
      'user-a',
    );

    assert.deepEqual(result.notes.map(row => row.unit_id).sort(), ['unit-local', 'unit-remote']);
    assert.equal(result.notes.find(row => row.unit_id === 'unit-local').user_id, 'user-a');
    assert.deepEqual(result.progress.map(row => row.unit_id).sort(), ['unit-local', 'unit-remote']);
    assert.equal(result.progress.find(row => row.unit_id === 'unit-local').page, 12);
    await assert.rejects(syncStudyData(client, [], [], [], new Set(), 'user-b'), /账号已切换/);

    // The fake API caps each page at two records. All four resource types
    // must survive the full sync, including the post-write refresh.
    const bulk=makeFakeClient('bulk');
    bulk.tables.study_notes=[];bulk.tables.unit_progress=[];bulk.tables.study_books=[];bulk.tables.study_attachments=[];
    for(let n=0;n<5;n++){
      const key=`unit-${n}`, book=`book-${n}`, shot=`shot-${n}`;
      bulk.tables.study_notes.push({id:`bulk:${key}`,user_id:'bulk',unit_id:key,body:`note-${n}`,updated_at:'2026-01-01T00:00:00.000Z'});
      bulk.tables.unit_progress.push({user_id:'bulk',unit_id:key,percent:n,page:n+1,last_studied:'2026-01-01T00:00:00.000Z'});
      bulk.tables.study_books.push({user_id:'bulk',book_id:book,payload:{id:book,title:book,units:[]},updated_at:'2026-01-01T00:00:00.000Z'});
      bulk.tables.study_attachments.push({id:shot,user_id:'bulk',unit_id:key,path:`bulk/${shot}`,name:`${shot}.png`,mime:'image/png',created_at:'2026-01-01T00:00:00.000Z'});
      bulk.objects.set(`bulk/${shot}`,new Blob([String(n)],{type:'image/png'}));
    }
    const bulkResult=await syncStudyData(bulk,[],[],[],new Set(),'bulk');
    assert.equal(bulkResult.notes.length,5);assert.equal(bulkResult.progress.length,5);assert.equal(bulkResult.books.length,5);assert.equal(bulkResult.attachments.length,5);
    assert.equal(bulk.writes.length,0,'cloud-only records must not be rewritten during a pull');
    const localNotes=bulkResult.notes.map(n=>({id:n.id,unitId:n.unit_id,body:n.body,updatedAt:n.updated_at.replace('.000Z','+00:00')}));
    const localProgress=bulkResult.progress.map(p=>({unitId:p.unit_id,percent:p.percent,page:p.page,lastStudied:p.last_studied}));
    const localBooks=bulkResult.books.map(b=>({units:b.units,title:b.title,id:b.id,updatedAt:b.updatedAt.replace('.000Z','+00:00')}));
    await syncStudyData(bulk,localNotes,localProgress,localBooks,new Set(),'bulk');
    assert.equal(bulk.writes.length,0,'equivalent timestamp formats and JSON key order must not cause writes');
    localNotes[0].body='same-time edit';localProgress[1].page=42;localBooks[2].units=[{id:'extra',title:'Extra'}];
    await syncStudyData(bulk,localNotes,localProgress,localBooks,new Set(),'bulk');
    assert.deepEqual(bulk.writes.map(w=>[w.table,w.rows.length]),[['study_notes',1],['unit_progress',1],['study_books',1]],'changed records and unioned units must still be uploaded');
    assert.equal(bulk.tables.study_notes.find(n=>n.unit_id==='unit-0').body,'same-time edit');
    assert.ok(Date.parse(bulk.tables.study_notes.find(n=>n.unit_id==='unit-0').updated_at)>Date.parse('2026-01-01T00:00:00.000Z'),'same-time local edits must advance the cloud timestamp');
    const raceNote=bulk.tables.study_notes.find(n=>n.unit_id==='unit-0');
    const originalBody=raceNote.body,originalTime=raceNote.updated_at;
    bulk.faults.noteRace={body:'concurrent remote edit',updated_at:'2026-01-01T00:00:01.000Z'};
    const raceResult=await syncStudyData(bulk,[{id:raceNote.id,unitId:raceNote.unit_id,body:'local edit',updatedAt:'2026-01-01T00:00:05.000Z'}],[],[],new Set(),'bulk',new Set(),[{id:'note:unit-0',kind:'note',unitId:'unit-0',updatedAt:'2026-01-01T00:00:05.000Z',noteBase:{body:originalBody,updatedAt:originalTime}}]);
    assert.deepEqual(raceResult.rejectedNoteUnits,['unit-0']);
    assert.equal(raceNote.body,'concurrent remote edit','conditional write must not overwrite a concurrent edit');
    assert.equal(bulk.tables.unit_progress.find(n=>n.unit_id==='unit-1').page,42);
    const raceProgress=bulk.tables.unit_progress.find(row=>row.unit_id==='unit-1');
    const baseProgress={unitId:'unit-1',page:raceProgress.page,percent:raceProgress.percent,lastStudied:raceProgress.last_studied};
    bulk.faults.progressRace={page:67,last_studied:'2026-01-01T00:00:01.000Z'};
    const progressResult=await syncStudyData(bulk,[],[{...baseProgress,page:80,lastStudied:'2026-01-01T00:00:05.000Z'}],[],new Set(),'bulk',new Set(),[{id:'progress:unit-1',kind:'progress',unitId:'unit-1',updatedAt:'2026-01-01T00:00:05.000Z',progressBase:baseProgress}]);
    assert.deepEqual(progressResult.rejectedProgressUnits,['unit-1']);
    assert.equal(raceProgress.page,67,'conditional write must not overwrite a concurrent page');
    assert.ok(bulk.tables.study_books.find(n=>n.book_id==='book-2').payload.units.some(u=>u.id==='extra'));


    const screenshot = {
      id: 'screenshot-1', unitId: 'unit-local', name: '课堂笔记.png', kind: 'image', mime: 'image/png',
      blob: new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/png' }), createdAt: '2026-10-29T10:00:00.000Z',
    };
    assert.equal(getScreenshotUploadError(screenshot), null);
    assert.equal(getScreenshotUploadError({ mime: 'image/gif', blob: { size: 3 } }), '云端截图仅支持 PNG、JPEG 或 WebP 格式');
    assert.equal(getScreenshotUploadError({ mime: 'image/png', blob: { size: 30 * 1024 * 1024 + 1 } }), '截图不能超过 30 MiB');
    await assert.rejects(uploadScreenshot(client, screenshot, 'user-b'), /账号已切换/);
    assert.equal(client.objects.size, 0);
    assert.equal(client.tables.study_attachments.length, 0);

    await uploadScreenshot(client, screenshot, 'user-a');
    const attachment = client.tables.study_attachments[0];
    assert.equal(attachment.user_id, 'user-a');
    assert.equal(attachment.path, 'user-a/screenshot-1','new storage object keys should not contain user supplied Unicode filenames');
    assert.equal(attachment.name,'课堂笔记.png','the original Unicode filename remains visible in metadata');
    assert.ok(client.objects.has(attachment.path));
    await uploadScreenshot(client,screenshot,'user-a');
    assert.equal(client.tables.study_attachments[0].path,attachment.path,'retries reuse the recorded object key');
    await assert.rejects(deleteScreenshot(client, screenshot.id, 'user-b'), /账号已切换/);
    assert.equal(client.tables.study_attachments.length, 1);
    assert.equal(client.objects.has(attachment.path), true);

    const withScreenshot = await syncStudyData(client, [], [], [], new Set(), 'user-a');
    assert.equal(withScreenshot.attachments.length, 1);
    assert.equal(withScreenshot.attachments[0].id, screenshot.id);
    assert.deepEqual([...new Uint8Array(await withScreenshot.attachments[0].blob.arrayBuffer())], [1, 2, 3]);

    // A second session has separate client state but uses the same simulated service.
    const secondSession = makeFakeClient('user-a', { tables: client.tables, objects: client.objects });
    const secondRead = await syncStudyData(secondSession, [], [], [], new Set(), 'user-a');
    assert.equal(secondRead.notes.find(row => row.unit_id === 'unit-local').body, 'local note');
    assert.equal(secondRead.progress.find(row => row.unit_id === 'unit-local').page, 12);
    assert.deepEqual([...new Uint8Array(await secondRead.attachments[0].blob.arrayBuffer())], [1, 2, 3]);

    await syncStudyData(secondSession,
      [{ id: 'note-local', unitId: 'unit-local', body: 'edited on session B', updatedAt: '2026-10-29T11:00:00.000Z' }],
      [{ unitId: 'unit-local', percent: 70, page: 15, lastStudied: '2026-10-29T11:00:00.000Z' }],
      [], new Set([screenshot.id]), 'user-a');
    const firstRead = await syncStudyData(client,
      [{ id: 'note-local', unitId: 'unit-local', body: 'local note', updatedAt: '2026-10-28T10:00:00.000Z' }],
      [{ unitId: 'unit-local', percent: 50, page: 12, lastStudied: '2026-10-28T10:00:00.000Z' }],
      [], new Set([screenshot.id]), 'user-a');
    assert.equal(firstRead.notes.find(row => row.unit_id === 'unit-local').body, 'edited on session B');
    assert.equal(firstRead.progress.find(row => row.unit_id === 'unit-local').page, 15);
    assert.equal(firstRead.attachments.length, 0);

    const otherUser = makeFakeClient('user-b', { tables: client.tables, objects: client.objects });
    await uploadScreenshot(otherUser, screenshot, 'user-b');
    assert.equal(client.tables.study_attachments.length, 2);
    assert.equal(client.tables.study_attachments.find(row => row.user_id === 'user-b').id, screenshot.id);
    assert.ok(client.objects.has(`user-b/${screenshot.id}`));

    await deleteScreenshot(client, screenshot.id, 'user-a');
    assert.equal(client.tables.study_attachments.length, 1);
    assert.equal(client.tables.study_attachments[0].user_id, 'user-b');
    assert.equal(client.objects.has(attachment.path), false);
    assert.equal((await syncStudyData(otherUser, [], [], [], new Set(), 'user-b')).attachments.length, 1);

    // An upload may create the object even when the subsequent metadata write fails.
    const orphanPath='user-a/orphan-1-partial_note.png';
    client.objects.set(orphanPath,screenshot.blob);
    await deleteScreenshot(client,'orphan-1','user-a','partial note.png');
    assert.equal(client.objects.has(orphanPath),false,'deleting a partially uploaded screenshot must also remove its object');
    assert.ok(client.objects.has(`user-b/${screenshot.id}`),'cleanup must not affect another account');

    const failedPath='user-a/orphan-2-课程_笔记.png';
    client.objects.set(failedPath,screenshot.blob);
    await assert.rejects(deleteScreenshot(client,'orphan-2','user-b','课程 笔记.png'),/账号已切换/);
    const failingStorage=makeFakeClient('user-a',{tables:client.tables,objects:client.objects});
    failingStorage.storage.from=()=>({remove:async()=>({data:null,error:new Error('storage unavailable')})});
    await assert.rejects(deleteScreenshot(failingStorage,'orphan-2','user-a','课程 笔记.png'),/storage unavailable/);
    assert.ok(client.objects.has(failedPath),'a storage failure must not be treated as a successful cleanup');
    await assert.rejects(deleteScreenshot(client,'../unsafe','user-a','课程 笔记.png'),/安全定位/);
    await deleteScreenshot(client,'orphan-2','user-a','课程 笔记.png');
    assert.equal(client.objects.has(failedPath),false);

    const protectedPath='user-a/other-id-protected.png';
    client.objects.set(protectedPath,screenshot.blob);
    client.tables.study_attachments.push({id:'corrupt-1',user_id:'user-a',path:protectedPath,name:'protected.png',mime:'image/png'});
    await assert.rejects(deleteScreenshot(client,'corrupt-1','user-a','protected.png'),/路径与记录不匹配/);
    assert.ok(client.objects.has(protectedPath),'a mismatched metadata path must never delete an unrelated object');
    assert.ok(client.tables.study_attachments.some(row=>row.id==='corrupt-1'),'mismatched metadata must remain available for diagnosis');

    const guarded=makeFakeClient('user-a');
    const rejected={...screenshot,id:'deleted-1'};
    guarded.faults.metadata={code:'23514',message:'Screenshot was deleted'};
    guarded.tables.study_attachment_deletions.push({user_id:'user-a',attachment_id:rejected.id,deleted_at:'2026-11-05T00:00:00Z'});
    guarded.objects.set('user-b/deleted-1',screenshot.blob);
    await assert.rejects(uploadScreenshot(guarded,rejected,'user-a'),error=>error.code==='23514');
    assert.equal(guarded.objects.has('user-a/deleted-1'),false,'confirmed deleted object should be cleaned after metadata rejection');
    assert.ok(guarded.objects.has('user-b/deleted-1'),'cleanup must preserve other account objects');
    guarded.tables.study_attachment_deletions.length=0;
    await assert.rejects(uploadScreenshot(guarded,rejected,'user-a'),error=>error.code==='23514');
    assert.ok(guarded.objects.has('user-a/deleted-1'),'unconfirmed rejection must preserve the object');
    guarded.faults.marker=new Error('marker unavailable');
    await assert.rejects(uploadScreenshot(guarded,rejected,'user-a'),/marker unavailable/);
    assert.ok(guarded.objects.has('user-a/deleted-1'),'marker read failure must preserve the object');
    guarded.faults.marker={code:'42P01',message:'table missing'};
    await assert.rejects(uploadScreenshot(guarded,rejected,'user-a'),error=>error.code==='23514');
    assert.ok(guarded.objects.has('user-a/deleted-1'),'old schema must preserve the object');
    guarded.faults.marker=null;
    guarded.tables.study_attachment_deletions.push({user_id:'user-a',attachment_id:rejected.id,deleted_at:'2026-11-05T00:00:00Z'});
    guarded.faults.remove=new Error('cleanup unavailable');
    await assert.rejects(uploadScreenshot(guarded,rejected,'user-a'),/cleanup unavailable/);
    assert.ok(guarded.objects.has('user-a/deleted-1'),'cleanup failure must preserve the object for retry');
    guarded.faults.remove=null;
    guarded.tables.study_attachment_deletions=[{user_id:'user-b',attachment_id:rejected.id,deleted_at:'2026-11-05T00:00:00Z'}];
    await assert.rejects(uploadScreenshot(guarded,rejected,'user-a'),error=>error.code==='23514');
    assert.ok(guarded.objects.has('user-a/deleted-1'),'another account marker must not authorize cleanup');
    guarded.tables.study_attachment_deletions=[{user_id:'user-a',attachment_id:rejected.id,deleted_at:'2026-11-05T00:00:00Z'}];
    let authReads=0;
    guarded.auth.getUser=async()=>({data:{user:{id:++authReads===1?'user-a':'user-b'}},error:null});
    await assert.rejects(uploadScreenshot(guarded,rejected,'user-a'),/账号已切换/);
    assert.ok(guarded.objects.has('user-a/deleted-1'),'account switch must stop cleanup');
  } finally {
    unlinkSync(runtimePath);
  }
});
