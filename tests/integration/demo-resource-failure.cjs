// Isolated browser test: simulate failure to store the bundled example Blobs.
const {chromium}=require(process.env.ELS_TEST_PLAYWRIGHT||'playwright');
const assert=require('node:assert/strict');
const appUrl=new URL(process.env.ELS_TEST_APP_URL||'http://127.0.0.1:5195/');
if(!['127.0.0.1','localhost','[::1]'].includes(appUrl.hostname))throw new Error('Test server must be on loopback');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.ELS_TEST_BROWSER||'/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',headless:true});
 try{
  const context=await browser.newContext(),page=await context.newPage();
  await page.addInitScript(()=>{
   const put=IDBObjectStore.prototype.put;
   IDBObjectStore.prototype.put=function(value,...args){
    if(sessionStorage.getItem('els.test.allowDemo')!=='yes'&&this.name==='resources'&&String(value?.id).startsWith('sample-unit-03-'))throw new DOMException('simulated Blob storage failure','UnknownError');
    return put.call(this,value,...args);
   };
  });
  await page.goto(appUrl.href);
  await page.locator('.recent-units button').filter({hasText:'The way we live'}).click();
  await page.getByText('示例资料暂时无法加载或保存，请检查浏览器存储后刷新重试。',{exact:true}).waitFor({timeout:15000});
  assert.equal(await page.locator('.resource-row').count(),0);
  assert.equal(await page.evaluate(()=>localStorage.getItem('els.demoResourcesSeedState:device')),'pending');
  await page.locator('.notes-card > textarea').fill('note survives example failure');
  await page.evaluate(()=>sessionStorage.setItem('els.test.allowDemo','yes'));
  await page.reload();
  await page.locator('.recent-units button').filter({hasText:'The way we live'}).click();
  await page.locator('.resource-row').filter({hasText:'Reading practice.pdf'}).waitFor({timeout:15000});
  await page.locator('.resource-row').filter({hasText:'A place to call home.wav'}).waitFor({timeout:15000});
  await page.waitForFunction(()=>document.querySelector('.notes-card > textarea')?.value==='note survives example failure');
  assert.equal(await page.locator('.resource-warning').count(),0);
  assert.equal(await page.evaluate(()=>localStorage.getItem('els.demoResourcesSeedState:device')),'complete');
  console.log('PASS: failed example storage is visible; retry on reload restores both examples and retains the note.');
  await context.close();
 }finally{await browser.close()}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
