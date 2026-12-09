// Verify user-created catalog records survive a real page reload in isolated profiles.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5182/');
if (!['127.0.0.1','localhost','[::1]'].includes(appUrl.hostname)) throw new Error('Test server must be on loopback');
const browserPath = process.env.ELS_TEST_BROWSER;
(async()=>{
  const browser=await chromium.launch({headless:true,...(browserPath?{executablePath:browserPath}:{})});
  try {
    for(const viewport of [{width:1368,height:912},{width:912,height:1368},{width:390,height:844}]){
      const context=await browser.newContext({viewport});
      if(process.env.ELS_TEST_NO_RANDOM_UUID==='1')await context.addInitScript(()=>Object.defineProperty(Crypto.prototype,'randomUUID',{value:undefined,configurable:true}));
      const page=await context.newPage();
      await page.goto(appUrl.href,{waitUntil:'networkidle'});
      await page.locator('.add-button').click();
      await page.getByPlaceholder('例如：English Grammar in Use').fill('My Durable Catalog');
      await page.getByRole('button',{name:/创建教材/}).click();
      await page.getByLabel('新单元名称').fill('Custom Unit 7');
      await page.getByLabel('新单元名称').press('Enter');
      await page.locator('.library-book').filter({hasText:'My Durable Catalog'}).getByRole('button',{name:/Custom Unit 7/}).waitFor({timeout:10000});
      const before=await page.evaluate(()=>new Promise((resolve,reject)=>{
        const request=indexedDB.open('english-learning-studio');
        request.onerror=()=>reject(request.error);
        request.onsuccess=()=>{const db=request.result,tx=db.transaction(['books','outbox'],'readonly');const books=tx.objectStore('books').getAll(),outbox=tx.objectStore('outbox').get('catalog');tx.oncomplete=()=>{db.close();resolve({books:books.result,outbox:outbox.result})};tx.onerror=()=>reject(tx.error)};
      }));
      const book=before.books.find(item=>item.title==='My Durable Catalog');
      assert.ok(book,'custom book must persist in IndexedDB');
      assert.ok(book.units.some(unit=>unit.title==='Custom Unit 7'),'custom unit must persist in IndexedDB');
      assert.equal(before.outbox?.kind,'catalog','catalog changes must remain queued for cloud sync');
      await page.reload({waitUntil:'networkidle'});
      if(viewport.width<=760){await page.locator('.mobile-menu').click();await page.locator('aside').getByRole('button').filter({hasText:'我的教材'}).click()}
      else await page.locator('aside').getByRole('button').filter({hasText:'我的教材'}).click();
      await page.locator('.library-book').filter({hasText:'My Durable Catalog'}).getByRole('button',{name:/Custom Unit 7/}).waitFor({timeout:10000});
      console.log(`PASS: custom book and Unit persisted after reload at ${viewport.width}x${viewport.height}, with catalog sync queued.`);
      await context.close();
    }
  } finally { await browser.close(); }
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
