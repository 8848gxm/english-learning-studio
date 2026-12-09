// Run only against an isolated loopback dev server. This uses a fake API and fake account.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5182/');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(appUrl.hostname)) throw new Error('Test server must be on loopback');
const userId = '11111111-1111-4111-8111-111111111111';
const email = 'learner@example.invalid';
const user = {id:userId,email,aud:'authenticated',role:'authenticated',app_metadata:{provider:'email',providers:['email']},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
const otherUser = {...user,id:'22222222-2222-4222-8222-222222222222',email:'second@example.invalid'};
const jwtPart = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const tokenFor = account => jwtPart({alg:'none',typ:'JWT'})+'.'+jwtPart({sub:account.id,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600})+'.test';
const tables = {study_notes:[],unit_progress:[],study_books:[],study_attachments:[],study_attachment_deletions:[]};
const png = readFileSync(join(__dirname,'../../public/icon-192.png'));
const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x80\x00\x00\xff\xff\xff\x00\x00\x00!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;','binary');
const samplePdf = readFileSync(join(__dirname,'../../public/examples/unit-03-reading.pdf'));
const sampleWav = readFileSync(join(__dirname,'../../public/examples/unit-03-listening.wav'));
const objects = new Map();
let failUploads = false, failMetadata = false, rejectDeletedMetadata = false, failStorageDeletes = false, failNextNotesUpserts = [], uploadAttempts = 0, metadataAttempts = 0, notesUpsertAttempts = 0, storageDeleteAttempts = 0, markerReads = 0, noteReads = 0, failNextNotesRead = false, failLaterNotesPages = false, laterNoteFailures = 0;
const signupRedirects=[];
let noteRaceOnce=null,progressRaceOnce=null,missingProgressFunction=false;
const dialogs = {A:[],B:[]};
const headers = {'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET,POST,DELETE,PUT,PATCH,OPTIONS','access-control-expose-headers':'content-range','content-type':'application/json'};
async function routeHandler(route) {
  const req=route.request(), url=new URL(req.url()), path=url.pathname;
  const bearer=(req.headers().authorization || '').replace(/^Bearer /i,'');
  let account;
  try {const id=JSON.parse(Buffer.from(bearer.split('.')[1],'base64url').toString()).sub;account=[user,otherUser].find(item=>item.id===id)} catch {}
  let status=200, data=null, extraHeaders={};
  if (req.method()==='OPTIONS') status=204;
  else if (path==='/auth/v1/token') {
    const submitted=JSON.parse(req.postData()||'{}');
    const signedIn=[user,otherUser].find(item=>item.email===submitted.email);
    if(!signedIn) throw new Error('unknown mock account');
    data={access_token:tokenFor(signedIn),token_type:'bearer',expires_in:3600,refresh_token:'test-refresh',user:signedIn};
  }
  else if (path==='/auth/v1/signup' && req.method()==='POST') {
    const submitted=JSON.parse(req.postData()||'{}');
    signupRedirects.push(url.searchParams.get('redirect_to'));
    data={user:{...user,email:submitted.email},session:null};
  }
  else if (path==='/auth/v1/user') {if(!account)throw new Error('missing mock user');data=account}
  else if (path==='/auth/v1/logout' && req.method()==='POST') status=204;
  else if (path.startsWith('/rest/v1/')) {
    if(!account) throw new Error('missing mock REST user');
    const name=path.slice('/rest/v1/'.length);
    if(name==='rpc/mark_screenshot_deleted' && req.method()==='POST'){
      const {p_attachment_id}=JSON.parse(req.postData()||'{}');
      if(!tables.study_attachment_deletions.some(row=>row.user_id===account.id&&row.attachment_id===p_attachment_id))tables.study_attachment_deletions.push({user_id:account.id,attachment_id:p_attachment_id,deleted_at:new Date().toISOString()});
      await route.fulfill({status:204,headers,body:''});return;
    }
    if(name==='rpc/write_study_note_if_unchanged' && req.method()==='POST'){
      notesUpsertAttempts++;
      if(failNextNotesUpserts.length){const failure=failNextNotesUpserts.shift();if(failure==='network'){await route.abort('failed');return}status=failure==='deadlock'?409:503;data={code:failure==='deadlock'?'40P01':'PGRST000',message:'simulated transient failure'};}
      else{
        const p=JSON.parse(req.postData()||'{}'),row=tables.study_notes.find(item=>item.user_id===account.id&&item.unit_id===p.p_unit_id);
        if(row&&noteRaceOnce){Object.assign(row,noteRaceOnce);noteRaceOnce=null}
        const matches=p.p_expected_exists?row&&row.body===p.p_expected_body&&Date.parse(row.updated_at)===Date.parse(p.p_expected_updated_at):!row;
        if(p.p_expected_exists&&Date.parse(p.p_updated_at)<=Date.parse(p.p_expected_updated_at)){status=400;data={code:'22023',message:'non-advancing timestamp'}}
        else{data=Boolean(matches);if(matches){const next={id:`${account.id}:${p.p_unit_id}`,user_id:account.id,unit_id:p.p_unit_id,body:p.p_body,updated_at:p.p_updated_at};if(row)Object.assign(row,next);else tables.study_notes.push(next)}}
      }
      await route.fulfill({status,headers,body:JSON.stringify(data)});return;
    }
    if(name==='rpc/write_unit_progress_if_unchanged' && req.method()==='POST'){
      if(missingProgressFunction){await route.fulfill({status:404,headers,body:JSON.stringify({code:'PGRST202',message:'missing function'})});return}
      const p=JSON.parse(req.postData()||'{}'),row=tables.unit_progress.find(item=>item.user_id===account.id&&item.unit_id===p.p_unit_id);
      if(row&&progressRaceOnce){Object.assign(row,progressRaceOnce);progressRaceOnce=null}
      const matches=p.p_expected_exists?row&&row.percent===p.p_expected_percent&&row.page===p.p_expected_page&&Date.parse(row.last_studied)===Date.parse(p.p_expected_last_studied):!row;
      if(p.p_expected_exists&&Date.parse(p.p_last_studied)<=Date.parse(p.p_expected_last_studied)){status=400;data={code:'22023',message:'non-advancing timestamp'}}
      else{data=Boolean(matches);if(matches){const next={user_id:account.id,unit_id:p.p_unit_id,percent:p.p_percent,page:p.p_page,last_studied:p.p_last_studied};if(row)Object.assign(row,next);else tables.unit_progress.push(next)}}
      await route.fulfill({status,headers,body:JSON.stringify(data)});return;
    }
    if (!Object.hasOwn(tables,name)) throw new Error('unexpected table '+name);
    const matches=row=>row.user_id===account.id && [...url.searchParams].every(([field,value])=>!value.startsWith('eq.')||String(row[field])===value.slice(3));
    if (req.method()==='GET') {
      if(name==='study_notes'&&url.searchParams.has('order')){noteReads++;if(failLaterNotesPages&&url.searchParams.get('unit_id')?.startsWith('gt.')){laterNoteFailures++;await route.fulfill({status:503,headers,body:JSON.stringify({code:'PGRST000',message:'simulated later page failure'})});return}if(failNextNotesRead){failNextNotesRead=false;await route.fulfill({status:403,headers,body:JSON.stringify({code:'42501',message:'simulated permission failure'})});return}}
      data=tables[name].filter(matches);
      if(name!=='study_attachment_deletions'&&url.searchParams.has('order')){
        const key=url.searchParams.get('order').split('.')[0],after=url.searchParams.get(key);
        if(after?.startsWith('gt.'))data=data.filter(row=>String(row[key])>after.slice(3));
        data.sort((a,b)=>a[key]<b[key]?-1:a[key]>b[key]?1:0);const count=data.length;data=data.slice(0,Math.min(2,Number(url.searchParams.get('limit')||500)));extraHeaders['content-range']=`0-${Math.max(0,data.length-1)}/${count}`;
      }
      if(name==='study_attachment_deletions'&&url.searchParams.has('order')){
        markerReads++;
        data=data.filter(row=>row.deleted_at!=null);const after=url.searchParams.get('attachment_id');if(after?.startsWith('gt.'))data=data.filter(row=>row.attachment_id>after.slice(3));
        data.sort((a,b)=>a.attachment_id.localeCompare(b.attachment_id));const count=data.length;data=data.slice(0,Number(url.searchParams.get('limit')||500));extraHeaders['content-range']=`0-${Math.max(0,data.length-1)}/${count}`;
      }
    }
    else if (req.method()==='POST') {
      if(name==='study_notes') notesUpsertAttempts++;
      if(name==='study_attachments') metadataAttempts++;
      if(name==='study_notes'&&failNextNotesUpserts.length){const failure=failNextNotesUpserts.shift();if(failure==='network'){await route.abort('failed');return}if(failure==='deadlock'){status=409;data={code:'40P01',message:'simulated deadlock'};}else{status=503;data={code:'PGRST000',message:'simulated transient server failure'};}}
      else if(name==='study_attachments' && rejectDeletedMetadata) {
        const row=JSON.parse(req.postData()||'{}');
        tables.study_attachment_deletions.push({user_id:account.id,attachment_id:row.id,deleted_at:'2026-11-05T00:00:00Z'});
        status=409;data={code:'23514',message:'Screenshot was deleted'};
      } else if(name==='study_attachments' && failMetadata) {
        status=403;data={code:'42501',message:'simulated metadata failure'};
      } else {
        const rows=JSON.parse(req.postData()||'[]'), keys=(url.searchParams.get('on_conflict')||'id').split(',');
        for(const row of Array.isArray(rows)?rows:[rows]) {
          assert.equal(row.user_id,account.id,'mock service refuses cross-account writes');
          if(name==='study_attachments' && !row.created_at) row.created_at=new Date().toISOString();
          const found=tables[name].find(existing=>keys.every(key=>existing[key]===row[key]));
          if(found) Object.assign(found,row); else tables[name].push({...row});
        }
        status=201;
      }
    } else if(req.method()==='DELETE') {
      assert.ok(url.searchParams.has('id')&&url.searchParams.has('user_id'),'mock refuses an unscoped record deletion');
      tables[name]=tables[name].filter(row=>!matches(row));status=204;
    } else throw new Error('unexpected REST method '+req.method());
  } else if(path==='/storage/v1/object/study-screenshots' && req.method()==='DELETE') {
    if(!account) throw new Error('missing mock storage user');
    storageDeleteAttempts++;
    const {prefixes}=JSON.parse(req.postData()||'{}');
    assert.ok(Array.isArray(prefixes)&&prefixes.every(prefix=>typeof prefix==='string'&&prefix.startsWith(account.id+'/')),'mock refuses cross-account object deletion');
    if(failStorageDeletes){status=503;data={statusCode:'503',error:'Service Unavailable',message:'simulated storage delete failure'};}
    else {data=prefixes.filter(prefix=>objects.has(prefix)).map(name=>({name}));for(const prefix of prefixes)objects.delete(prefix);}
  } else if(path.startsWith('/storage/v1/object/study-screenshots/') && req.method()==='POST') {
    if(!account) throw new Error('missing mock storage user');
    uploadAttempts++;
    if(failUploads) {status=403;data={statusCode:'403',error:'Forbidden',message:'simulated storage failure'};}
    else {
      const body=req.postDataBuffer();
      assert.ok(body && body.includes(png),'multipart upload must contain the PNG bytes');
      const objectPath=decodeURIComponent(path.slice('/storage/v1/object/study-screenshots/'.length));
      assert.ok(objectPath.startsWith(account.id+'/'),'mock storage refuses cross-account upload');
      objects.set(objectPath,Buffer.from(png));
      data={Key:'study-screenshots/'+objectPath};
    }
  } else if(path.startsWith('/storage/v1/object/study-screenshots/') && req.method()==='GET') {
    if(!account) throw new Error('missing mock storage user');
    const objectPath=decodeURIComponent(path.slice('/storage/v1/object/study-screenshots/'.length));
    assert.ok(objectPath.startsWith(account.id+'/'),'mock storage refuses cross-account download');
    if(!objects.has(objectPath)) throw new Error('mock screenshot not found');
    await route.fulfill({status:200,headers:{...headers,'content-type':'image/png'},body:objects.get(objectPath)});
    return;
  } else throw new Error('unexpected request '+req.method()+' '+path);
  await route.fulfill({status,headers:{...headers,...extraHeaders},body:status===204?'':JSON.stringify(data)});
}
async function login(context, browserLabel, configureViaUI=false) {
  await context.route('https://els-test.invalid/**', routeHandler);
  if(!configureViaUI) await context.addInitScript(() => {
    localStorage.setItem('els.supabase.url','https://els-test.invalid');
    localStorage.setItem('els.supabase.key','fake-public-key');
  });
  await context.addInitScript(()=>{const original=window.setInterval.bind(window);window.setInterval=(handler,delay,...args)=>{if(delay===60000&&typeof handler==='function')window.__elsTestPoll=()=>handler(...args);return original(handler,delay,...args)}});
  const page=await context.newPage();
  page.on('dialog', dialog=>{dialogs[browserLabel].push(dialog.message());void dialog.accept()});
  page.on('pageerror', error=>console.error(browserLabel+' pageerror: '+error.message));
  await page.goto(appUrl.href);
  await page.locator('aside').getByRole('button',{name:'设置与同步'}).click();
  if(configureViaUI) {
    await page.getByPlaceholder('https://your-project.supabase.co').fill('https://els-test.invalid');
    await page.getByPlaceholder('sb_publishable_… 或 anon key').pressSequentially('fake-public-key',{delay:10});
    await page.getByRole('button',{name:'保存云端配置'}).click();
  }
  await page.getByPlaceholder('邮箱地址').fill(email);
  await page.getByPlaceholder('密码（至少 6 位）').fill('fake-pass-123');
  await page.getByRole('button',{name:'登录',exact:true}).click();
  await page.locator('.logged-in').waitFor({state:'visible',timeout:15000});
  await page.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('已同步'),null,{timeout:15000});
  return page;
}
async function readLocal(page, accountId=userId) {
  return page.evaluate(user => new Promise((resolve,reject)=>{
    const req=indexedDB.open(user==='device'?'english-learning-studio':'english-learning-studio-user-'+user);
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction(['notes','progress','outbox','resources'],'readonly');
      const n=tx.objectStore('notes').getAll(),p=tx.objectStore('progress').getAll(),q=tx.objectStore('outbox').getAll(),r=tx.objectStore('resources').getAll();
      tx.oncomplete=()=>{db.close();resolve({notes:n.result,progress:p.result,outbox:q.result,resources:r.result.map(row=>({id:row.id,unitId:row.unitId,name:row.name,size:row.blob.size,cloudConfirmed:row.cloudConfirmed}))})};
      tx.onerror=()=>reject(tx.error);
    };
  }),accountId);
}
async function readResourceBytes(page, name) {
  return page.evaluate(({user,name})=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('english-learning-studio-user-'+user);
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction('resources','readonly'),r=tx.objectStore('resources').getAll();
      tx.oncomplete=async()=>{try{const row=r.result.find(item=>item.name===name);if(!row)throw new Error('resource missing');resolve(Array.from(new Uint8Array(await row.blob.arrayBuffer())))}catch(error){reject(error)}finally{db.close()}};
      tx.onerror=()=>reject(tx.error);
    };
  }),{user:userId,name});
}
async function waitFor(fn, timeout=15000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) { if(await fn()) return; await new Promise(r=>setTimeout(r,100)); }
  throw new Error('timed out waiting for mock sync');
}
(async()=>{
  const {createBackupArchive}=await import('../../src/lib/backup-archive.mjs');
  const browser=await chromium.launch({executablePath:process.env.ELS_TEST_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',headless:true});
  try {
    const callbackContext=await browser.newContext();
    await callbackContext.route('https://els-test.invalid/**',routeHandler);
    await callbackContext.addInitScript(()=>{
      localStorage.setItem('els.supabase.url','https://els-test.invalid');
      localStorage.setItem('els.supabase.key','fake-public-key');
    });
    const callbackPage=await callbackContext.newPage();
    callbackPage.on('dialog',dialog=>void dialog.accept());
    const callbackHash=new URLSearchParams({access_token:tokenFor(user),refresh_token:'test-refresh',token_type:'bearer',expires_in:'3600',type:'signup'}).toString();
    await callbackPage.goto(`${appUrl.href}#${callbackHash}`);
    await callbackPage.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await callbackPage.locator('.logged-in').waitFor({timeout:15000});
    await waitFor(()=>callbackPage.locator('.sync-mini').textContent().then(text=>text.includes('已同步')));
    assert.ok((await callbackPage.locator('.logged-in').textContent()).includes(email),'email confirmation callback should activate the matching account');
    console.log('AUTH email confirmation callback restored the signed-in account and started initial sync');
    await callbackContext.close();
    const registration=await browser.newContext();
    await registration.route('https://els-test.invalid/**',routeHandler);
    const registrationPage=await registration.newPage();
    await registrationPage.goto(appUrl.href);
    await registrationPage.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await registrationPage.getByPlaceholder('https://your-project.supabase.co').fill('https://els-test.invalid');
    await registrationPage.getByPlaceholder('sb_publishable_… 或 anon key').fill('fake-public-key');
    await registrationPage.getByRole('button',{name:'保存云端配置'}).click();
    assert.ok((await registrationPage.locator('.cloud-explainer').textContent()).includes(appUrl.origin),'settings must show the redirect origin to allow in the Supabase dashboard');
    await registrationPage.getByPlaceholder('邮箱地址').fill('signup@example.invalid');
    const signupPassword=registrationPage.getByPlaceholder('密码（至少 6 位）');
    await signupPassword.fill('fake-pass-123');
    await registrationPage.getByRole('button',{name:'创建账号'}).click();
    await waitFor(()=>signupRedirects.length===1);
    assert.equal(signupRedirects[0],appUrl.origin,'email confirmation must return to the origin where the app was opened');
    await waitFor(async()=>await signupPassword.inputValue()==='');
    assert.equal(await signupPassword.inputValue(),'','successful signup must clear the password field');
    console.log('AUTH signup email confirmation uses the current app origin as its redirect target');
    await registration.close();
    const a=await browser.newContext(), pageA=await login(a,'A',true);
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.locator('textarea').waitFor();
    await pageA.locator('#resource-input').setInputFiles({name:'local-reference.gif',mimeType:'image/gif',buffer:gif});
    await pageA.locator('.resource-row').filter({hasText:'local-reference.gif'}).waitFor();
    await pageA.locator('.toast').waitFor();
    assert.match(await pageA.locator('.toast').textContent(),/仅保存在本机.*PNG、JPEG、WebP/,'unsupported cloud image formats must be identified as local-only');
    const localGif=(await readLocal(pageA)).resources.find(resource=>resource.name==='local-reference.gif');
    assert.ok(localGif,'GIF must remain available in the local study unit');
    assert.ok(!(await readLocal(pageA)).outbox.some(item=>item.id===`resource:${localGif.id}`),'GIF must not create a guaranteed-to-fail screenshot upload task');
    await a.setOffline(true);
    const restoredGif={id:'restored-local-gif',unitId:'unit-03',name:'restored-reference.gif',kind:'image',mime:'image/gif',blob:new Blob([gif],{type:'image/gif'}),createdAt:new Date().toISOString()};
    const archive=await createBackupArchive({books:[],notes:[{id:'restored-note',unitId:'unit-03',body:'restored note stays queued offline',updatedAt:new Date().toISOString()}],progress:[{unitId:'unit-03',percent:20,page:7,lastStudied:new Date().toISOString()}],resources:[restoredGif]});
    await pageA.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await pageA.locator('input[accept=".zip,application/zip"]').setInputFiles({name:'local-restore.zip',mimeType:'application/zip',buffer:Buffer.from(await archive.blob.arrayBuffer())});
    await pageA.waitForFunction(()=>document.querySelector('.toast')?.textContent?.includes('恢复完成'),null,{timeout:10000});
    const restored=(await readLocal(pageA));
    assert.ok(restored.resources.some(resource=>resource.id==='restored-local-gif'),'restored GIF must remain available locally');
    assert.ok(!restored.outbox.some(item=>item.id==='resource:restored-local-gif'),'restored GIF must not enter the cloud screenshot queue');
    assert.ok(restored.outbox.some(item=>item.id==='note:unit-03')&&restored.outbox.some(item=>item.id==='progress:unit-03'),'restored note and progress must remain queued offline');
    assert.ok((await pageA.locator('.sync-mini').textContent()).includes('待同步'),'restored cloud-capable records must show pending status');
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.locator('textarea').waitFor();
    console.log('BACKUP restore retained GIF locally without queueing it, while note/progress remained visibly pending offline');
    await pageA.locator('#resource-input').setInputFiles({name:'Unit 3 supplement.pdf',mimeType:'application/pdf',buffer:samplePdf});
    await pageA.locator('.resource-row').filter({hasText:'Unit 3 supplement.pdf'}).waitFor();
    await pageA.locator('.crumb-button').click();
    const b1Library=pageA.locator('.library-book').filter({hasText:'B1 · Intermediate'});
    await b1Library.locator('.unit-row').filter({hasText:'Travel and adventure'}).click();
    await pageA.locator('#resource-input').setInputFiles({name:'Unit 2 extra.wav',mimeType:'audio/wav',buffer:sampleWav});
    await pageA.locator('.resource-row').filter({hasText:'Unit 2 extra.wav'}).waitFor();
    await pageA.locator('.crumb-button').click();
    const a2Library=pageA.locator('.library-book').filter({hasText:'A2 · Pre-intermediate'});
    await a2Library.locator('.unit-row').filter({hasText:'People and places'}).click();
    await pageA.locator('#resource-input').setInputFiles({name:'Workbook audio.wav',mimeType:'audio/wav',buffer:sampleWav});
    await pageA.locator('.resource-row').filter({hasText:'Workbook audio.wav'}).waitFor();
    await pageA.locator('.crumb-button').click();
    await b1Library.locator('.unit-row').filter({hasText:'The way we live'}).click();
    const supplementRow=pageA.locator('.resource-row').filter({hasText:'Unit 3 supplement.pdf'});
    const confirmsBeforeRemoval=dialogs.A.length;
    await supplementRow.getByRole('button',{name:'删除 Unit 3 supplement.pdf'}).click();
    await supplementRow.waitFor({state:'detached'});
    assert.equal(dialogs.A.length,confirmsBeforeRemoval+1,'removing a resource must require its own confirmation');
    assert.match(dialogs.A.at(-1),/The way we live[\s\S]*Unit 3 supplement\.pdf[\s\S]*原始文件不会删除/,'confirmation must name the Unit and state that the original file is kept');
    const scopedResources=(await readLocal(pageA)).resources;
    assert.ok(!scopedResources.some(resource=>resource.name==='Unit 3 supplement.pdf'),'remove must delete the selected resource from Unit 3');
    assert.ok(scopedResources.some(resource=>resource.name==='Unit 2 extra.wav'&&resource.unitId==='unit-02'),'remove must preserve another Unit resource in the same book');
    assert.ok(scopedResources.some(resource=>resource.name==='Workbook audio.wav'&&resource.unitId==='wb-unit-01'),'remove must preserve resources in another textbook');
    assert.ok(scopedResources.some(resource=>resource.id==='sample-unit-03-reading'),'remove must preserve unrelated starter materials in the same Unit');
    assert.deepEqual(readFileSync(join(__dirname,'../../public/examples/unit-03-reading.pdf')),samplePdf,'removing an imported copy must not change its original source file');
    console.log('RESOURCE removal deleted only the selected Unit 3 copy and preserved other Units, books, and resources');
    await a.setOffline(true);
    const burst='rapid note input without duplicate local records';
    await pageA.evaluate(text=>{
      const element=document.querySelector('textarea');
      const setter=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;
      for(let index=1;index<=text.length;index++){
        setter.call(element,text.slice(0,index));
        element.dispatchEvent(new Event('input',{bubbles:true}));
      }
    },burst);
    await waitFor(async()=>(await readLocal(pageA)).notes.some(note=>note.body===burst));
    const burstNotes=(await readLocal(pageA)).notes.filter(note=>note.unitId==='unit-03');
    assert.equal(burstNotes.length,1,'rapid edits must not create duplicate notes for one unit');
    assert.equal(await pageA.locator('textarea').inputValue(),burst,'committed earlier edits must not replace newer typing');
    await pageA.locator('textarea').fill('offline study note from A');
    await pageA.locator('.page-input input').fill('42');
    await waitFor(async()=>{const x=await readLocal(pageA);return x.notes.some(n=>n.body==='offline study note from A')&&x.progress.some(p=>p.page===42)&&x.outbox.some(q=>q.kind==='note')&&x.outbox.some(q=>q.kind==='progress')});
    assert.equal(tables.study_notes.length,0);
    const offline=await readLocal(pageA);
    console.log('OFFLINE local note/page saved, queued items: '+offline.outbox.length+', mock cloud notes: 0');
    const previousNoteUpserts=notesUpsertAttempts;
    failNextNotesUpserts=['network','http503','deadlock'];
    await a.setOffline(false);
    await waitFor(()=>notesUpsertAttempts>=previousNoteUpserts+3,20000);
    assert.ok((await readLocal(pageA)).outbox.some(item=>item.kind==='note'),'note must remain queued after the deadlock until retry succeeds');
    await waitFor(()=>tables.study_notes.some(n=>n.body==='offline study note from A')&&tables.unit_progress.some(p=>p.page===42),25000);
    assert.equal(failNextNotesUpserts.length,0,'network, HTTP 503 and PostgreSQL deadlock failures must be retried while online');
    assert.ok(notesUpsertAttempts>=previousNoteUpserts+4,'all failed writes and the successful retry must reach the mock API');
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(q=>q.kind==='note'||q.kind==='progress'));
    console.log('ONLINE mock cloud note/page received and queue cleared');
    // A transient error on a later page must not discard an offline local edit.
    for(const unit of ['page-fixture-a','page-fixture-b','page-fixture-c'])tables.study_notes.push({id:`${userId}:${unit}`,user_id:userId,unit_id:unit,body:unit,updated_at:'2026-01-01T00:00:00.000Z'});
    await a.setOffline(true);
    await pageA.locator('textarea').fill('note survives paginated read failure');
    await waitFor(async()=>{const state=await readLocal(pageA);return state.notes.some(n=>n.body==='note survives paginated read failure')&&state.outbox.some(q=>q.id==='note:unit-03')});
    failLaterNotesPages=true;
    await a.setOffline(false);
    await waitFor(()=>laterNoteFailures>0);
    const duringPageFailure=await readLocal(pageA);
    assert.ok(duringPageFailure.notes.some(n=>n.body==='note survives paginated read failure'),'failed pagination must retain local note');
    assert.ok(duringPageFailure.outbox.some(q=>q.id==='note:unit-03'),'failed pagination must retain pending note');
    failLaterNotesPages=false;
    await waitFor(()=>tables.study_notes.some(n=>n.user_id===userId&&n.unit_id==='unit-03'&&n.body==='note survives paginated read failure'),15000);
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(q=>q.id==='note:unit-03'));
    await pageA.locator('textarea').fill('offline study note from A');
    await waitFor(()=>tables.study_notes.some(n=>n.user_id===userId&&n.unit_id==='unit-03'&&n.body==='offline study note from A'));
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(q=>q.id==='note:unit-03'));
    tables.study_notes=tables.study_notes.filter(n=>!n.unit_id.startsWith('page-fixture-'));
    console.log('PAGED READ FAILURE retained local note and queue; automatic retry synchronized it');
    const b=await browser.newContext(), pageB=await login(b,'B');
    await pageB.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageB.waitForFunction(()=>document.querySelector('textarea')?.value==='offline study note from A'&&document.querySelector('.page-input input')?.value==='42',null,{timeout:15000});
    console.log('SESSION B independent IndexedDB loaded note and page 42 from simulated API');

    failMetadata=true;
    const metadataBeforePartial=metadataAttempts;
    await pageA.locator('#resource-input').setInputFiles({name:'partial upload.png',mimeType:'image/png',buffer:png});
    await waitFor(()=>metadataAttempts>metadataBeforePartial);
    await pageA.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('同步失败'),null,{timeout:15000});
    const partial=(await readLocal(pageA)).resources.find(resource=>resource.name==='partial upload.png');
    assert.ok(partial,'partially uploaded image must remain on the device');
    const partialPath=`${userId}/${partial.id}`;
    assert.ok(objects.has(partialPath),'mock object should exist after metadata failure');
    assert.equal(tables.study_attachments.length,0);
    failMetadata=false;
    failStorageDeletes=true;
    const deletesBeforePartial=storageDeleteAttempts;
    const partialRow=pageA.locator('.resource-row').filter({hasText:'partial upload.png'});
    await partialRow.getByRole('button',{name:'删除 partial upload.png'}).click();
    await partialRow.waitFor({state:'detached'});
    await waitFor(()=>storageDeleteAttempts>deletesBeforePartial);
    await pageA.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('同步失败'),null,{timeout:15000});
    const pendingDeletion=(await readLocal(pageA)).outbox.find(item=>item.id===`delete-attachment:${partial.id}`);
    assert.equal(pendingDeletion?.resourceName,'partial upload.png','delete queue must retain the original name for orphan cleanup');
    assert.ok(objects.has(partialPath),'a failed storage delete must leave the object and queue for retry');
    failStorageDeletes=false;
    await pageA.locator('.sync-button').click();
    await waitFor(()=>!objects.has(partialPath));
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(item=>item.id===`delete-attachment:${partial.id}`));
    console.log('PARTIAL upload deletion retried and removed the orphaned object without metadata');

    const uploadsBeforeScreenshot=uploadAttempts,metadataBeforeScreenshot=metadataAttempts;
    failUploads=true;
    await pageA.locator('#resource-input').setInputFiles({name:'课堂截图.png',mimeType:'image/png',buffer:png});
    await waitFor(async()=>uploadAttempts>uploadsBeforeScreenshot&&(await readLocal(pageA)).outbox.some(q=>q.kind==='resource'));
    await pageA.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('同步失败'),null,{timeout:15000});
    const failed=await readLocal(pageA);
    assert.ok(failed.resources.some(r=>r.name==='课堂截图.png'),'screenshot must remain on device after failure');
    assert.equal(tables.study_attachments.length,0);
    console.log('FAILED upload retained local screenshot and pending queue');
    failUploads=false;
    failMetadata=true;
    await pageA.locator('.sync-button').click();
    await waitFor(()=>metadataAttempts>metadataBeforeScreenshot);
    await pageA.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('同步失败'),null,{timeout:15000});
    assert.equal(objects.size,1);
    assert.equal(tables.study_attachments.length,0);
    assert.ok((await readLocal(pageA)).outbox.some(q=>q.kind==='resource'));
    console.log('FAILED metadata after object upload retained queue for retry');
    failMetadata=false;
    await pageA.locator('.sync-button').click();
    await waitFor(()=>tables.study_attachments.length===1 && objects.size===1);
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(q=>q.kind==='resource'));
    const uploaded=(await readLocal(pageA)).resources.find(r=>r.name==='课堂截图.png');
    assert.equal(uploaded.cloudConfirmed,true,'successful upload must be confirmed locally');
    assert.ok(objects.has(`${userId}/${uploaded.id}`),'new screenshot object key must use the ASCII resource ID');
    assert.equal(tables.study_attachments[0].path,`${userId}/${uploaded.id}`);
    assert.equal(tables.study_attachments[0].name,'课堂截图.png','cloud metadata must preserve the original display name');
    await pageB.locator('.sync-button').click();
    const screenshot=pageB.locator('.resource-row').filter({hasText:'课堂截图.png'});
    await screenshot.waitFor({timeout:15000});
    assert.equal((await readLocal(pageB)).resources.find(r=>r.id===uploaded.id)?.cloudConfirmed,true,'newly downloaded screenshot must be confirmed locally');
    await screenshot.locator('.resource-name').click();
    await pageB.waitForFunction(()=>{const image=document.querySelector('img.image-preview');return image?.complete && image.naturalWidth===192},null,{timeout:15000});
    assert.deepEqual(Buffer.from(await readResourceBytes(pageB,'课堂截图.png')),png);
    assert.ok(uploadAttempts>=uploadsBeforeScreenshot+3 && metadataAttempts>=metadataBeforeScreenshot+2);
    console.log('RETRY kept one object and record; B downloaded identical bytes and rendered 192px image');

    await pageA.reload();
    await pageA.waitForFunction(email=>document.querySelector('.profile strong')?.textContent===email,email,{timeout:15000});
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.waitForFunction(()=>document.querySelector('textarea')?.value==='offline study note from A'&&document.querySelector('.page-input input')?.value==='42',null,{timeout:15000});
    await pageA.locator('.resource-row').filter({hasText:'课堂截图.png'}).waitFor({timeout:15000});
    console.log('RELOAD restored mocked session and account workspace');

    await pageA.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await pageA.getByRole('button',{name:'退出登录',exact:true}).click();
    await pageA.locator('.auth-panel').waitFor({state:'visible',timeout:15000});
    assert.equal(await pageA.getByPlaceholder('密码（至少 6 位）').inputValue(),'','password is cleared after successful sign-in');
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.waitForFunction(()=>document.querySelector('textarea')?.value==='',null,{timeout:15000});
    assert.equal(await pageA.locator('.resource-row').filter({hasText:'课堂截图.png'}).count(),0);
    await pageA.locator('#resource-input').setInputFiles({name:'device-only.png',mimeType:'image/png',buffer:png});
    await pageA.locator('.resource-row').filter({hasText:'device-only.png'}).waitFor({timeout:15000});
    console.log('LOGOUT restored separate device workspace without account note or screenshot');

    await pageA.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await pageA.getByPlaceholder('邮箱地址').fill(email);
    await pageA.getByPlaceholder('密码（至少 6 位）').fill('fake-pass-123');
    const dialogsBeforeAccountRelogin=dialogs.A.length;
    await pageA.getByRole('button',{name:'登录',exact:true}).click();
    await pageA.locator('.logged-in').waitFor({state:'visible',timeout:15000});
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.waitForFunction(()=>document.querySelector('textarea')?.value==='offline study note from A'&&document.querySelector('.page-input input')?.value==='42',null,{timeout:15000});
    await pageA.locator('.resource-row').filter({hasText:'课堂截图.png'}).waitFor({timeout:15000});
    assert.equal(await pageA.locator('.resource-row').filter({hasText:'device-only.png'}).count(),0,'completed import must not copy later device additions');
    assert.equal(dialogs.A.length,dialogsBeforeAccountRelogin,'completed device import should not request another import on relogin');
    console.log('RELOGIN retained account records without reimport prompt');

    await pageA.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await pageA.getByRole('button',{name:'退出登录',exact:true}).click();
    await pageA.locator('.auth-panel').waitFor({state:'visible',timeout:15000});
    await pageA.getByPlaceholder('邮箱地址').fill(otherUser.email);
    await pageA.getByPlaceholder('密码（至少 6 位）').fill('fake-pass-123');
    const dialogsBeforeOtherAccount=dialogs.A.length;
    await pageA.getByRole('button',{name:'登录',exact:true}).click();
    await pageA.waitForFunction(email=>document.querySelector('.profile strong')?.textContent===email,otherUser.email,{timeout:15000});
    await pageA.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('已同步'),null,{timeout:15000});
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.waitForFunction(()=>document.querySelector('textarea')?.value===''&&document.querySelector('.page-input input')?.value==='1',null,{timeout:15000});
    assert.equal(await pageA.locator('.resource-row').filter({hasText:'课堂截图.png'}).count(),0,'other account must not see account A screenshot');
    assert.equal(await pageA.locator('.resource-row').filter({hasText:'device-only.png'}).count(),0,'other account must not receive device owner data');
    await pageA.locator('textarea').fill('private study note from second account');
    await waitFor(()=>tables.study_notes.some(row=>row.user_id===otherUser.id&&row.body==='private study note from second account'));
    await waitFor(async()=>!(await readLocal(pageA,otherUser.id)).outbox.some(row=>row.kind==='note'));
    assert.equal(tables.study_notes.find(row=>row.user_id===userId).body,'offline study note from A');
    assert.equal(dialogs.A.length,dialogsBeforeOtherAccount,'other account must not be offered device owner data');
    console.log('ACCOUNT SWITCH second account saw neither first account nor device owner data');

    await pageA.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await pageA.getByRole('button',{name:'退出登录',exact:true}).click();
    await pageA.locator('.auth-panel').waitFor({state:'visible',timeout:15000});
    await pageA.getByPlaceholder('邮箱地址').fill(email);
    await pageA.getByPlaceholder('密码（至少 6 位）').fill('fake-pass-123');
    await pageA.getByRole('button',{name:'登录',exact:true}).click();
    await pageA.waitForFunction(email=>document.querySelector('.profile strong')?.textContent===email,email,{timeout:15000});
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.waitForFunction(()=>document.querySelector('textarea')?.value==='offline study note from A'&&document.querySelector('.page-input input')?.value==='42',null,{timeout:15000});
    await pageA.locator('.resource-row').filter({hasText:'课堂截图.png'}).waitFor({timeout:15000});
    console.log('ACCOUNT SWITCH back to first account retained its own note, page and screenshot');

    const priorNotes=(await readLocal(pageA)).notes.filter(note=>note.unitId==='unit-03');
    assert.equal(priorNotes.length,1);
    await pageB.locator('.media-modal-head button').click();
    await pageB.locator('textarea').fill('newer note from session B');
    await waitFor(()=>tables.study_notes.some(row=>row.user_id===userId&&row.body==='newer note from session B'));
    await waitFor(async()=>!(await readLocal(pageB)).outbox.some(row=>row.kind==='note'));
    // Exercise the real registered foreground interval without a minute-long wait.
    await pageA.waitForFunction(()=>typeof window.__elsTestPoll==='function');
    const beforeHidden=markerReads;
    await pageA.evaluate(()=>{window.__originalNow=Date.now;Date.now=()=>window.__originalNow()+61000;Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});window.__elsTestPoll()});
    await new Promise(r=>setTimeout(r,300));assert.equal(markerReads,beforeHidden,'hidden tabs must not poll');
    await pageA.evaluate(()=>{Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});Object.defineProperty(navigator,'onLine',{configurable:true,value:false});window.__elsTestPoll()});
    await new Promise(r=>setTimeout(r,300));assert.equal(markerReads,beforeHidden,'offline tabs must not poll');
    await pageA.evaluate(()=>{delete navigator.onLine;window.__elsTestPoll()});
    await pageA.waitForFunction(()=>document.querySelector('textarea')?.value==='newer note from session B',null,{timeout:15000});
    await pageA.evaluate(()=>{Date.now=window.__originalNow;delete document.visibilityState});
    const finalNotes=(await readLocal(pageA)).notes.filter(note=>note.unitId==='unit-03');
    assert.equal(finalNotes.length,1,'newer cloud note must not leave a second local note');
    assert.equal(finalNotes[0].id,priorNotes[0].id,'cloud merge must preserve the existing local note ID');
    console.log('AUTOMATIC PULL loaded B note without manual sync; hidden/offline polls skipped');
    failNextNotesRead=true;
    await pageA.evaluate(()=>{window.__originalNow=Date.now;Date.now=()=>window.__originalNow()+180000;window.__elsTestPoll()});
    await pageA.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('同步失败'),null,{timeout:15000});
    const attemptsAfterForbidden=noteReads;
    await pageA.evaluate(()=>{Date.now=()=>window.__originalNow()+360000;window.__elsTestPoll()});
    await new Promise(r=>setTimeout(r,400));assert.equal(noteReads,attemptsAfterForbidden,'permission failure must suspend background polling');
    await pageA.evaluate(()=>{Date.now=window.__originalNow});
    await pageA.locator('.sync-button').click();
    await pageA.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('已同步'),null,{timeout:15000});
    console.log('AUTOMATIC PULL stopped after 403 and manual sync recovered');
    // A edits offline, then B saves a different, newer version of the same note.
    await a.setOffline(true);
    await pageA.locator('textarea').fill('unsynced offline note from A');
    await waitFor(async()=>(await readLocal(pageA)).outbox.some(row=>row.id==='note:unit-03'));
    await pageB.locator('textarea').fill('newer conflicting note from B');
    await waitFor(()=>tables.study_notes.some(row=>row.user_id===userId&&row.body==='newer conflicting note from B'));
    await waitFor(async()=>!(await readLocal(pageB)).outbox.some(row=>row.id==='note:unit-03'));
    await a.setOffline(false);
    await pageA.getByText('笔记存在冲突',{exact:true}).waitFor({timeout:15000});
    assert.equal(await pageA.locator('textarea').first().inputValue(),'unsynced offline note from A');
    assert.ok((await readLocal(pageA)).outbox.some(row=>row.id==='note:unit-03'),'conflicting note must remain queued');
    assert.equal(tables.study_notes.find(row=>row.user_id===userId).body,'newer conflicting note from B');
    const conflictReads=markerReads;await new Promise(r=>setTimeout(r,2400));
    assert.equal(markerReads,conflictReads,'a note conflict must not cause a retry loop');
    await pageA.locator('.page-input input').fill('43');
    await waitFor(()=>tables.unit_progress.some(row=>row.user_id===userId&&row.page===43));
    assert.ok((await readLocal(pageA)).outbox.some(row=>row.id==='note:unit-03'),'progress sync must not discard the conflicting note');
    await pageA.locator('.notes-card > textarea').fill('merged note from A and B');
    await waitFor(async()=>(await readLocal(pageA)).notes.some(row=>row.body==='merged note from A and B'));
    await new Promise(r=>setTimeout(r,2200));
    assert.equal(tables.study_notes.find(row=>row.user_id===userId).body,'newer conflicting note from B','editing during a conflict must not overwrite cloud');
    await pageA.reload();
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.getByText('笔记存在冲突',{exact:true}).waitFor({timeout:15000});
    assert.equal(await pageA.locator('.notes-card > textarea').inputValue(),'merged note from A and B');
    assert.equal(await pageA.locator('.note-conflict textarea').inputValue(),'newer conflicting note from B');
    await pageA.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    const downloading=pageA.waitForEvent('download');
    await pageA.getByRole('button',{name:'下载完整备份'}).click();
    const backupDownload=await downloading,backupBytes=readFileSync(await backupDownload.path());
    const isolated=await browser.newContext(),restoredPage=await isolated.newPage();
    restoredPage.on('dialog',dialog=>void dialog.accept());
    await restoredPage.goto(appUrl.href);
    await restoredPage.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await restoredPage.locator('input[accept=".zip,application/zip"]').setInputFiles({name:'conflicted.zip',mimeType:'application/zip',buffer:backupBytes});
    await restoredPage.waitForFunction(()=>document.querySelector('.toast')?.textContent?.includes('恢复完成'),null,{timeout:15000});
    const restoredConflict=await readLocal(restoredPage,'device');
    assert.ok(restoredConflict.notes.some(note=>note.unitId==='unit-03'&&note.body==='merged note from A and B'));
    assert.equal(restoredConflict.outbox.find(item=>item.id==='note:unit-03')?.noteConflict?.body,'newer conflicting note from B');
    await restoredPage.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await restoredPage.getByText('笔记存在冲突',{exact:true}).waitFor({timeout:15000});
    assert.equal(await restoredPage.locator('.note-conflict textarea').inputValue(),'newer conflicting note from B');
    await restoredPage.reload();
    await restoredPage.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await restoredPage.getByText('笔记存在冲突',{exact:true}).waitFor({timeout:15000});
    await isolated.route('https://els-test.invalid/**',routeHandler);
    await restoredPage.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await restoredPage.getByPlaceholder('https://your-project.supabase.co').fill('https://els-test.invalid');
    await restoredPage.getByPlaceholder('sb_publishable_… 或 anon key').fill('fake-public-key');
    await restoredPage.getByRole('button',{name:'保存云端配置'}).click();
    await restoredPage.getByPlaceholder('邮箱地址').fill(email);
    await restoredPage.getByPlaceholder('密码（至少 6 位）').fill('fake-pass-123');
    await restoredPage.getByRole('button',{name:'登录',exact:true}).click();
    await restoredPage.locator('.logged-in').waitFor({timeout:15000});
    await waitFor(async()=>(await readLocal(restoredPage)).outbox.some(item=>item.id==='note:unit-03'&&item.noteConflict?.body==='newer conflicting note from B'));
    assert.ok((await readLocal(restoredPage)).notes.some(note=>note.body==='merged note from A and B'),'device import must keep the restored local version');
    await isolated.close();
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    console.log('BACKUP restored both conflict versions, displayed them after reload, and retained them when importing to an account');
    await pageA.getByRole('button',{name:'用本地笔记同步'}).click();
    await waitFor(()=>tables.study_notes.some(row=>row.user_id===userId&&row.body==='merged note from A and B'));
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(row=>row.id==='note:unit-03'));
    console.log('NOTE CONFLICT retained both versions through editing and reload, then synchronized the confirmed merge');
    await pageB.locator('.sync-button').click();
    await pageB.waitForFunction(()=>document.querySelector('textarea')?.value==='merged note from A and B',null,{timeout:15000});
    // The offline device clock is ahead: timestamp ordering alone would overwrite B.
    await a.setOffline(true);
    await pageA.evaluate(()=>{window.__conflictNow=Date.now;Date.now=()=>window.__conflictNow()+120000});
    await pageA.locator('.notes-card > textarea').fill('future clock offline note A');
    await waitFor(async()=>(await readLocal(pageA)).outbox.some(row=>row.id==='note:unit-03'));
    await pageA.evaluate(()=>{Date.now=window.__conflictNow});
    await pageB.locator('textarea').fill('independent newer cloud note B');
    await waitFor(()=>tables.study_notes.some(row=>row.user_id===userId&&row.body==='independent newer cloud note B'));
    await waitFor(async()=>!(await readLocal(pageB)).outbox.some(row=>row.id==='note:unit-03'));
    await a.setOffline(false);
    await pageA.getByText('笔记存在冲突',{exact:true}).waitFor({timeout:15000});
    assert.equal(await pageA.locator('.notes-card > textarea').inputValue(),'future clock offline note A');
    assert.equal(await pageA.locator('.note-conflict textarea').inputValue(),'independent newer cloud note B');
    assert.equal(tables.study_notes.find(row=>row.user_id===userId).body,'independent newer cloud note B','a fast local clock must not overwrite an independently changed cloud note');
    await pageA.getByRole('button',{name:'用本地笔记同步'}).click();
    await waitFor(()=>tables.study_notes.some(row=>row.user_id===userId&&row.body==='future clock offline note A'));
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(row=>row.id==='note:unit-03'));
    await pageB.locator('.sync-button').click();
    await pageB.waitForFunction(()=>document.querySelector('textarea')?.value==='future clock offline note A',null,{timeout:15000});
    console.log('NOTE CONFLICT detected divergent edits even when the offline device clock was ahead');
    noteRaceOnce={body:'remote changed during write',updated_at:'2100-01-01T00:00:00.000Z'};
    await pageA.locator('.notes-card > textarea').fill('local edit during write race');
    await pageA.getByText('笔记存在冲突',{exact:true}).waitFor({timeout:15000});
    assert.equal(await pageA.locator('.notes-card > textarea').inputValue(),'local edit during write race');
    assert.equal(await pageA.locator('.note-conflict textarea').inputValue(),'remote changed during write');
    assert.ok((await readLocal(pageA)).outbox.some(row=>row.id==='note:unit-03'));
    assert.equal(tables.study_notes.find(row=>row.user_id===userId).body,'remote changed during write');
    await pageA.getByRole('button',{name:'用本地笔记同步'}).click();
    await waitFor(()=>tables.study_notes.some(row=>row.user_id===userId&&row.body==='local edit during write race'));
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(row=>row.id==='note:unit-03'));
    await pageB.locator('.sync-button').click();
    await pageB.waitForFunction(()=>document.querySelector('textarea')?.value==='local edit during write race',null,{timeout:15000});
    console.log('CAS RACE kept concurrent cloud edit and local pending note; confirmed merge synchronized');
    await a.setOffline(true);
    await pageA.locator('.page-input input').fill('45');
    await waitFor(async()=>(await readLocal(pageA)).outbox.some(item=>item.id==='progress:unit-03'));
    const offlineProgressTime=(await readLocal(pageA)).progress.find(item=>item.unitId==='unit-03').lastStudied;
    await pageB.locator('.page-input input').fill('47');
    await waitFor(()=>tables.unit_progress.some(row=>row.user_id===userId&&row.unit_id==='unit-03'&&row.page===47));
    await waitFor(async()=>!(await readLocal(pageB)).outbox.some(item=>item.id==='progress:unit-03'));
    assert.ok(Date.parse(offlineProgressTime)>Date.parse(tables.unit_progress.find(row=>row.user_id===userId&&row.unit_id==='unit-03').last_studied),'test requires the offline device clock to be ahead');
    await a.setOffline(false);
    await pageA.getByText('学习进度存在冲突',{exact:true}).waitFor({timeout:15000});
    assert.equal(await pageA.locator('.page-input input').inputValue(),'45');
    assert.ok((await readLocal(pageA)).outbox.some(item=>item.id==='progress:unit-03'&&item.progressConflict?.page===47));
    await pageA.locator('.notes-card > textarea').fill('note while progress is held');
    await waitFor(()=>tables.study_notes.some(row=>row.user_id===userId&&row.body==='note while progress is held'));
    assert.ok((await readLocal(pageA)).outbox.some(item=>item.id==='progress:unit-03'),'note sync must not discard the progress conflict');
    const progressReads=markerReads;await new Promise(resolve=>setTimeout(resolve,2400));
    assert.equal(markerReads,progressReads,'retained progress conflict must not cause a retry loop');
    await pageA.reload();
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.getByText('学习进度存在冲突',{exact:true}).waitFor({timeout:15000});
    assert.equal(await pageA.locator('.page-input input').inputValue(),'45');
    await pageA.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    const progressDownloadPromise=pageA.waitForEvent('download');
    await pageA.getByRole('button',{name:'下载完整备份'}).click();
    const progressZip=readFileSync(await (await progressDownloadPromise).path());
    const progressContext=await browser.newContext(),progressPage=await progressContext.newPage();
    progressPage.on('dialog',dialog=>void dialog.accept());
    await progressPage.goto(appUrl.href);
    await progressPage.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await progressPage.locator('input[accept=".zip,application/zip"]').setInputFiles({name:'progress-conflict.zip',mimeType:'application/zip',buffer:progressZip});
    await progressPage.waitForFunction(()=>document.querySelector('.toast')?.textContent?.includes('恢复完成'),null,{timeout:15000});
    const restoredProgress=await readLocal(progressPage,'device');
    assert.ok(restoredProgress.progress.some(item=>item.unitId==='unit-03'&&item.page===45));
    assert.equal(restoredProgress.outbox.find(item=>item.id==='progress:unit-03')?.progressConflict?.page,47);
    await progressPage.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await progressPage.getByText('学习进度存在冲突',{exact:true}).waitFor({timeout:15000});
    await progressContext.close();
    await pageA.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await pageA.getByRole('button',{name:'用本地进度同步'}).click();
    await waitFor(()=>tables.unit_progress.some(row=>row.user_id===userId&&row.unit_id==='unit-03'&&row.page===45));
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(item=>item.id==='progress:unit-03'));
    console.log('PROGRESS CONFLICT retained both pages across reload and backup; confirmed local page synchronized');
    progressRaceOnce={page:71,last_studied:'2101-01-01T00:00:00.000Z'};
    await pageA.locator('.page-input input').fill('68');
    await pageA.getByText('学习进度存在冲突',{exact:true}).waitFor({timeout:15000});
    assert.equal(await pageA.locator('.page-input input').inputValue(),'68');
    assert.ok((await readLocal(pageA)).outbox.some(item=>item.id==='progress:unit-03'&&item.progressConflict?.page===71));
    assert.equal(tables.unit_progress.find(row=>row.user_id===userId&&row.unit_id==='unit-03').page,71,'concurrent cloud progress must not be overwritten');
    await pageA.getByRole('button',{name:'用本地进度同步'}).click();
    await waitFor(()=>tables.unit_progress.some(row=>row.user_id===userId&&row.unit_id==='unit-03'&&row.page===68));
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(item=>item.id==='progress:unit-03'));
    console.log('PROGRESS CAS RACE kept concurrent cloud progress and the local queue until confirmed');
    missingProgressFunction=true;
    await pageA.locator('.page-input input').fill('69');
    await pageA.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('同步失败'),null,{timeout:15000});
    assert.ok((await readLocal(pageA)).outbox.some(item=>item.id==='progress:unit-03'),'missing migration must retain pending progress');
    assert.ok((await readLocal(pageA)).progress.some(item=>item.unitId==='unit-03'&&item.page===69));
    assert.equal(tables.unit_progress.find(row=>row.user_id===userId&&row.unit_id==='unit-03').page,68,'missing migration must not cause a direct fallback write');
    missingProgressFunction=false;
    await pageA.locator('.sync-button').click();
    await waitFor(()=>tables.unit_progress.some(row=>row.user_id===userId&&row.unit_id==='unit-03'&&row.page===69));
    await waitFor(async()=>!(await readLocal(pageA)).outbox.some(item=>item.id==='progress:unit-03'));
    console.log('PROGRESS MIGRATION failure retained local page and recovered without unsafe fallback');
    {
      await pageA.locator('.resource-row').filter({hasText:'课堂截图.png'}).getByRole('button',{name:'删除 课堂截图.png'}).click();
      await waitFor(()=>!tables.study_attachments.some(row=>row.id===uploaded.id));
      await waitFor(async()=>!(await readLocal(pageA)).outbox.some(row=>row.id===`delete-attachment:${uploaded.id}`));
      // Simulate a local edit queued while another device deletes the same screenshot.
      await pageB.evaluate(({user,id})=>new Promise((resolve,reject)=>{const req=indexedDB.open('english-learning-studio-user-'+user);req.onsuccess=()=>{const db=req.result,tx=db.transaction('outbox','readwrite');tx.objectStore('outbox').put({id:`resource:${id}`,kind:'resource',unitId:'unit-03',updatedAt:new Date().toISOString(),revision:'offline-conflict'});tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)};req.onerror=()=>reject(req.error)}),{user:userId,id:uploaded.id});
      await pageB.locator('.sync-button').click();
      await pageB.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('待同步'),null,{timeout:15000});
      let conflict=await readLocal(pageB);
      assert.ok(conflict.resources.some(resource=>resource.id===uploaded.id),'a pending local screenshot must survive a remote deletion');
      assert.ok(conflict.outbox.some(row=>row.id===`resource:${uploaded.id}`),'conflicting upload must stay queued');
      const readsBeforeWait=markerReads;await new Promise(r=>setTimeout(r,2400));assert.equal(markerReads,readsBeforeWait,'a retained conflict must not trigger an automatic sync loop');
      await pageB.locator('textarea').fill('note syncs despite screenshot conflict');
      await waitFor(()=>tables.study_notes.some(row=>row.user_id===userId&&row.body==='note syncs despite screenshot conflict'));
      assert.ok((await readLocal(pageB)).outbox.some(row=>row.id===`resource:${uploaded.id}`),'syncing a note must not discard the screenshot conflict');
      // Remove only the synthetic pending edit to test the confirmed-copy case.
      await pageB.evaluate(({user,id})=>new Promise((resolve,reject)=>{const req=indexedDB.open('english-learning-studio-user-'+user);req.onsuccess=()=>{const db=req.result,tx=db.transaction('outbox','readwrite');tx.objectStore('outbox').delete(`resource:${id}`);tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)};req.onerror=()=>reject(req.error)}),{user:userId,id:uploaded.id});
      const fetched=pageB.waitForResponse(response=>response.url().includes('/rest/v1/study_attachments?')&&response.request().method()==='GET');
      await pageB.locator('.sync-button').click();
      await fetched;
      await pageB.waitForFunction(()=>document.querySelector('.sync-mini')?.textContent?.includes('已同步'),null,{timeout:15000});
      const bResources=(await readLocal(pageB)).resources;
      assert.ok(!bResources.some(resource=>resource.id===uploaded.id),'a cloud-deleted screenshot should disappear from the second device after sync');
      console.log('DELETION propagation removed confirmed copy; conflict and outbox survived, notes synced, no automatic retry loop');
      // A retained conflict can be preserved as a new screenshot entirely in the UI.
      const conflictId='99999999-9999-4999-8999-999999999999';
      tables.study_attachment_deletions.push({user_id:userId,attachment_id:conflictId,deleted_at:new Date().toISOString()});
      await pageB.evaluate(({user,id,bytes})=>new Promise((resolve,reject)=>{const req=indexedDB.open('english-learning-studio-user-'+user);req.onsuccess=()=>{const db=req.result,tx=db.transaction(['resources','outbox'],'readwrite');tx.objectStore('resources').add({id,unitId:'unit-03',name:'保留的截图.png',kind:'image',mime:'image/png',blob:new Blob([new Uint8Array(bytes)],{type:'image/png'}),createdAt:new Date().toISOString(),cloudConfirmed:true});tx.objectStore('outbox').add({id:`resource:${id}`,kind:'resource',unitId:'unit-03',updatedAt:new Date().toISOString(),revision:'preserve-test'});tx.oncomplete=()=>{db.close();resolve()};tx.onerror=()=>reject(tx.error)};req.onerror=()=>reject(req.error)}),{user:userId,id:conflictId,bytes:[...png]});
      await pageB.reload();
      await pageB.locator('.recent-units button').filter({hasText:'The way we live'}).click();
      const retainedRow=pageB.locator('.resource-row').filter({hasText:'保留的截图.png'});
      await retainedRow.getByRole('button',{name:'保留并重新同步'}).waitFor({timeout:15000});
      await retainedRow.getByRole('button',{name:'保留并重新同步'}).click();
      await waitFor(()=>tables.study_attachments.some(row=>row.user_id===userId&&row.name==='保留的截图.png'&&row.id!==conflictId));
      const copy=tables.study_attachments.find(row=>row.user_id===userId&&row.name==='保留的截图.png');
      await waitFor(async()=>!(await readLocal(pageB)).outbox.some(row=>row.id===`resource:${copy.id}`));
      const saved=await readLocal(pageB);assert.ok(!saved.resources.some(row=>row.id===conflictId));assert.ok(saved.resources.some(row=>row.id===copy.id&&row.cloudConfirmed));
      assert.deepEqual(await readResourceBytes(pageB,'保留的截图.png'),[...png]);
      console.log('CONFLICT UI kept identical bytes as a new screenshot and synchronized it');
    }
    rejectDeletedMetadata=true;
    const deletesBeforeRejected=storageDeleteAttempts;
    await pageA.locator('#resource-input').setInputFiles({name:'rejected-after-delete.png',mimeType:'image/png',buffer:png});
    await waitFor(()=>storageDeleteAttempts>deletesBeforeRejected);
    const afterRejected=await readLocal(pageA);
    const rejected=afterRejected.resources.find(resource=>resource.name==='rejected-after-delete.png');
    assert.ok(rejected,'local screenshot must survive rejected metadata');
    assert.ok(afterRejected.outbox.some(item=>item.id===`resource:${rejected.id}`),'rejected screenshot must remain queued');
    assert.equal(objects.has(`${userId}/${rejected.id}`),false,'confirmed tombstone should trigger cleanup of the uploaded orphan');

    console.log('DELETED MARKER: rejected upload cleaned only its orphan; local screenshot and queue remained');
    await b.close();await a.close();
  } finally { await browser.close(); }
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
