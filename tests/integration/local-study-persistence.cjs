// Verify the no-cloud learning loop persists notes and reading position locally.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5182/');
if (!['127.0.0.1','localhost','[::1]'].includes(appUrl.hostname)&&!(process.env.ELS_TEST_INSECURE_ALIAS==='1'&&appUrl.hostname==='els-insecure.test')) throw new Error('Test server must be on loopback');
(async()=>{
  const browser=await chromium.launch({headless:true,...(process.env.ELS_TEST_BROWSER?{executablePath:process.env.ELS_TEST_BROWSER}:{}),...(process.env.ELS_TEST_INSECURE_ALIAS==='1'?{args:['--host-resolver-rules=MAP els-insecure.test 127.0.0.1','--no-proxy-server']}:{})});
  try{
    const context=await browser.newContext({viewport:{width:1368,height:912}}),page=await context.newPage();
    if(process.env.ELS_TEST_NO_RANDOM_UUID==='1')await context.addInitScript(()=>Object.defineProperty(Crypto.prototype,'randomUUID',{value:undefined,configurable:true}));
    await page.goto(appUrl.href,{waitUntil:'networkidle'});
    if(process.env.ELS_TEST_INSECURE_ALIAS==='1')assert.deepEqual(await page.evaluate(()=>({secure:isSecureContext,native:typeof crypto.randomUUID,random:typeof crypto.getRandomValues})),{secure:false,native:'undefined',random:'function'});
    await page.locator('.continue-info .primary-button').click();
    await page.locator('textarea').fill('Local-only note survives reload.');
    await page.locator('.page-input input').fill('17');
    await page.locator('.page-input input').press('Enter');
    const saved=await page.evaluate(()=>new Promise((resolve,reject)=>{
      const request=indexedDB.open('english-learning-studio');request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{const db=request.result,tx=db.transaction(['notes','progress','outbox'],'readonly');const notes=tx.objectStore('notes').getAll(),progress=tx.objectStore('progress').get('unit-03'),noteQueue=tx.objectStore('outbox').get('note:unit-03'),progressQueue=tx.objectStore('outbox').get('progress:unit-03');tx.oncomplete=()=>{db.close();resolve({notes:notes.result,progress:progress.result,noteQueue:noteQueue.result,progressQueue:progressQueue.result})};tx.onerror=()=>reject(tx.error)};
    }));
    assert.equal(saved.notes.find(note=>note.unitId==='unit-03')?.body,'Local-only note survives reload.');
    assert.equal(saved.progress?.page,17);
    assert.equal(saved.noteQueue?.kind,'note');assert.equal(saved.progressQueue?.kind,'progress');
    await page.reload({waitUntil:'networkidle'});
    await page.locator('.continue-info .primary-button').click();
    await page.waitForFunction(()=>document.querySelector('textarea')?.value==='Local-only note survives reload.'&&document.querySelector('.page-input input')?.value==='17',null,{timeout:10000});
    console.log('PASS: local-only note and PDF page 17 persisted in IndexedDB, queued for sync, and restored after reload without cloud configuration.');
    await context.close();
  }finally{await browser.close()}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
