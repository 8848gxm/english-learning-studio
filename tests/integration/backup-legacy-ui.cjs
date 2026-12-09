// Runs on an isolated loopback server with disposable browser contexts.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5183/');
const viewport = process.env.ELS_TEST_VIEWPORT ? (() => {
  const match = /^(\d+)x(\d+)$/.exec(process.env.ELS_TEST_VIEWPORT);
  if (!match) throw new Error('ELS_TEST_VIEWPORT must use WIDTHxHEIGHT');
  return {width:Number(match[1]),height:Number(match[2])};
})() : undefined;
if (!['127.0.0.1','localhost','[::1]'].includes(appUrl.hostname)) throw new Error('Test server must be on loopback');
const pdf=readFileSync(process.env.ELS_TEST_PDF || join(__dirname,'../../public/examples/unit-03-reading.pdf'));
const wav=readFileSync(join(__dirname,'../../public/examples/unit-03-listening.wav'));
const savedPage=Number(process.env.ELS_TEST_PAGE || 42);
if(!Number.isInteger(savedPage)||savedPage<1)throw new Error('ELS_TEST_PAGE must be a positive integer');
const notes=[
  {id:'legacy-old',unitId:'unit-03',body:'historical note',updatedAt:'2026-10-27T00:00:00.000Z'},
  {id:'legacy-new',unitId:'unit-03',body:'latest note',updatedAt:'2026-10-28T00:00:00.000Z'},
];
async function writeFixture(page,items=notes) {
  await page.evaluate(items=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('english-learning-studio');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction('notes','readwrite');
      for(const item of items) tx.objectStore('notes').put(item);
      tx.oncomplete=()=>{db.close();resolve()};
      tx.onerror=()=>reject(tx.error);
    };
  }),items);
}
async function clearIsolatedData(page) {
  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('english-learning-studio');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction(['books','resources','notes','progress','outbox'],'readwrite');
      for(const name of ['books','resources','notes','progress','outbox'])tx.objectStore(name).clear();
      tx.oncomplete=()=>{db.close();resolve()};
      tx.onerror=()=>reject(tx.error);
    };
  }));
}
async function readRecords(page) {
  return page.evaluate(()=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('english-learning-studio');
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{
      const db=req.result,tx=db.transaction(['books','resources','notes','progress'],'readonly');
      const b=tx.objectStore('books').getAll(),r=tx.objectStore('resources').getAll(),n=tx.objectStore('notes').getAll(),p=tx.objectStore('progress').getAll();
      tx.oncomplete=async()=>{
        try {
          const resources=[];
          for(const item of r.result)resources.push({name:item.name,bytes:Array.from(new Uint8Array(await item.blob.arrayBuffer()))});
          resolve({books:b.result,resources,notes:n.result,progress:p.result});
        }catch(error){reject(error)}finally{db.close()}
      };
      tx.onerror=()=>reject(tx.error);
    };
  }));
}
async function openUnit(page) {
  await page.locator('.recent-units button').filter({hasText:'The way we live'}).click();
  await page.locator('textarea').waitFor();
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.ELS_TEST_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',headless:true,args:['--autoplay-policy=no-user-gesture-required']});
  try {
    const a=await browser.newContext({acceptDownloads:true,viewport}),pageA=await a.newPage();
    await pageA.goto(appUrl.href);
    await pageA.locator('.continue-card').waitFor();
    await openUnit(pageA);
    await pageA.locator('#resource-input').setInputFiles([
      {name:'answers.csv',mimeType:'text/csv',buffer:Buffer.from('question,answer')},
      {name:'backup-test.pdf',mimeType:'application/pdf',buffer:pdf},
      {name:'backup-test.wav',mimeType:'audio/wav',buffer:wav},
    ]);
    await pageA.getByText('导入完成：成功 2 个；未导入 1 个（answers.csv 格式暂不支持）',{exact:true}).waitFor();
    assert.equal(await pageA.locator('.resource-row').filter({hasText:'answers.csv'}).count(),0,'unsupported file must not be saved as an image');
    await pageA.locator('.resource-row').filter({hasText:'backup-test.pdf'}).waitFor();
    await pageA.locator('.resource-row').filter({hasText:'backup-test.wav'}).waitFor();
    if(savedPage===1){
      await pageA.locator('.mark-done').click();
      await pageA.waitForFunction(()=>document.querySelector('.progress-ring-label')?.textContent==='100%');
    }
    await pageA.locator('.page-input input').fill(String(savedPage));
    await writeFixture(pageA);
    await pageA.reload();
    await openUnit(pageA);
    await pageA.waitForFunction(page=>document.querySelector('textarea')?.value==='latest note'&&document.querySelector('.page-input input')?.value===String(page),savedPage,{timeout:15000});
    const source=await readRecords(pageA);
    assert.equal(source.notes.length,2);
    await pageA.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    // Delay one Blob read to verify repeated clicks cannot start another export
    // or a restore while the first operation is still running.
    await pageA.evaluate(()=>{const original=Blob.prototype.stream;window.__originalBlobStream=original;let delayed=false;Blob.prototype.stream=function(){const reader=original.call(this).getReader();const wait=!delayed;delayed=true;let first=true;return new ReadableStream({async pull(controller){if(first&&wait){first=false;await new Promise(resolve=>setTimeout(resolve,1000))}const {value,done}=await reader.read();if(done)controller.close();else controller.enqueue(value)},cancel(){return reader.cancel()}})}});
    let downloads=0;pageA.on('download',()=>downloads++);
    const pendingDownload=pageA.waitForEvent('download');
    await pageA.getByRole('button',{name:'下载完整备份'}).click();
    const busyButton=pageA.getByRole('button',{name:'正在生成备份…'});
    await busyButton.waitFor();assert.equal(await busyButton.isDisabled(),true);
    assert.equal(await pageA.locator('input[accept=".zip,application/zip"]').isDisabled(),true,'restore must be disabled during export');
    await busyButton.evaluate(button=>button.click());
    const download=await pendingDownload;
    await pageA.getByRole('button',{name:'下载完整备份'}).waitFor();
    await pageA.evaluate(()=>{Blob.prototype.stream=window.__originalBlobStream});
    assert.equal(downloads,1,'repeated export must produce only one download');
    const backupPath=await download.path();
    assert.ok(backupPath,'backup must be downloaded');

    const b=await browser.newContext({viewport}),pageB=await b.newPage();
    pageB.on('dialog',dialog=>void dialog.accept());
    await pageB.goto(appUrl.href);
    await pageB.locator('.continue-card').waitFor();
    await openUnit(pageB);
    await pageB.locator('.resource-row').first().waitFor();
    await clearIsolatedData(pageB);
    await pageB.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await pageB.locator('input[accept=".zip,application/zip"]').setInputFiles({name:'invalid.zip',mimeType:'application/zip',buffer:Buffer.from('broken backup')});
    await pageB.getByText('备份无效或恢复失败', {exact:false}).waitFor();
    assert.equal(await pageB.getByRole('button',{name:'下载完整备份'}).isEnabled(),true,'failed restore must release the backup controls');
    await pageB.locator('input[accept=".zip,application/zip"]').setInputFiles(backupPath);
    const restoreToast=pageB.getByText('恢复完成', {exact:false});
    await restoreToast.waitFor({timeout:15000});
    const restoreSummary=await restoreToast.innerText();
    assert.match(restoreSummary,/教材 2 本（单元 6），笔记 2 条，进度 1 条，文件 4 个；跳过重复 0 项/,`restore summary should report every restored category and duplicate count; got: ${restoreSummary}`);
    const restored=await readRecords(pageB);
    assert.deepEqual(restored.books.map(book=>book.id).sort(),['empower-a2','empower-b1']);
    assert.deepEqual(restored.notes.map(n=>({id:n.id,body:n.body})).sort((x,y)=>x.id.localeCompare(y.id)),notes.map(n=>({id:n.id,body:n.body})).sort((x,y)=>x.id.localeCompare(y.id)));
    assert.equal(restored.progress.find(p=>p.unitId==='unit-03').page,savedPage);
    assert.deepEqual(Buffer.from(restored.resources.find(r=>r.name==='backup-test.pdf').bytes),pdf);
    assert.deepEqual(Buffer.from(restored.resources.find(r=>r.name==='backup-test.wav').bytes),wav);
    const editedNote={...notes[1],body:'local edit must survive duplicate restore',updatedAt:'2026-10-30T00:00:00.000Z'};
    await writeFixture(pageB,[editedNote]);
    assert.equal((await readRecords(pageB)).notes.find(n=>n.id==='legacy-new')?.body,editedNote.body,'test fixture must write the local edit before duplicate restore');
    const restoreInput=pageB.locator('input[accept=".zip,application/zip"]');
    await restoreInput.setInputFiles(backupPath);
    const duplicateToast=pageB.getByText(/跳过重复 15 项/);
    await duplicateToast.waitFor({timeout:15000});
    const duplicateRestore=await readRecords(pageB);
    assert.equal(duplicateRestore.notes.find(n=>n.id==='legacy-new')?.body,editedNote.body,'duplicate restore must preserve an existing local edit');
    await openUnit(pageB);
    await pageB.waitForFunction(({page,body})=>document.querySelector('textarea')?.value===body&&document.querySelector('.page-input input')?.value===String(page),{page:savedPage,body:editedNote.body},{timeout:15000});
    await pageB.locator('.resource-row').filter({hasText:'backup-test.pdf'}).locator('.resource-name').click();
    const expectedPage = process.env.ELS_TEST_PDF ? savedPage : 1;
    await pageB.waitForFunction(page=>document.querySelector('.pdf-page-area canvas')?.getAttribute('data-rendered-page')===String(page),expectedPage,{timeout:15000});
    assert.ok(await pageB.locator('.pdf-page-area canvas[data-rendered-page]').evaluate(canvas=>{
      const image=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
      for(let i=0;i<image.length;i+=4)if(image[i]<150&&image[i+1]<150&&image[i+2]<150&&image[i+3]>0)return true;
      return false;
    }),'PDF canvas must contain visible content');
    if(process.env.ELS_TEST_PDF_SCREENSHOT){
      await pageB.waitForTimeout(5000);
      await pageB.screenshot({path:process.env.ELS_TEST_PDF_SCREENSHOT});
    }
    if(process.env.ELS_TEST_PDF && savedPage===2){
      await pageB.getByRole('button',{name:'下一页'}).click();
      await pageB.waitForFunction(()=>document.querySelector('.pdf-page-area canvas')?.getAttribute('data-rendered-page')==='3',null,{timeout:15000});
      await pageB.locator('.media-modal-head button').click();
      await pageB.waitForFunction(()=>document.querySelector('.page-input input')?.value==='3',null,{timeout:15000});
      await pageB.locator('.resource-row').filter({hasText:'backup-test.pdf'}).locator('.resource-name').click();
      await pageB.waitForFunction(()=>document.querySelector('.pdf-page-area canvas')?.getAttribute('data-rendered-page')==='3',null,{timeout:15000});
      await pageB.getByLabel('PDF 页码').fill('1');
      await pageB.getByLabel('PDF 页码').press('Enter');
      await pageB.waitForFunction(()=>document.querySelector('.pdf-page-area canvas')?.getAttribute('data-rendered-page')==='1',null,{timeout:15000});
    }
    await pageB.locator('.media-modal-head button').click();
    await pageB.locator('.resource-row').filter({hasText:'backup-test.wav'}).locator('.resource-name').click();
    await pageB.waitForFunction(()=>{const audio=document.querySelector('audio');return audio && audio.duration>0 && audio.currentTime>0.1},null,{timeout:15000});
    console.log(`PASS: UI ZIP restore retained both notes, page ${savedPage}, exact PDF/WAV bytes; duplicate restore skipped 15 items without overwriting an edited note; PDF rendered and audio advanced.`);
    await b.close();await a.close();
  } finally { await browser.close(); }
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
