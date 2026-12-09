// Ensure stale tabs merge catalog writes instead of replacing newer IndexedDB rows.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5182/');
if (!['127.0.0.1','localhost','[::1]'].includes(appUrl.hostname)) throw new Error('Test server must be on loopback');
const browserPath = process.env.ELS_TEST_BROWSER;

(async()=>{
  const browser=await chromium.launch({headless:true,...(browserPath?{executablePath:browserPath}:{})});
  const context=await browser.newContext({viewport:{width:1368,height:912}});
  try {
    const first=await context.newPage(),second=await context.newPage();
    await Promise.all([first.goto(appUrl.href,{waitUntil:'networkidle'}),second.goto(appUrl.href,{waitUntil:'networkidle'})]);

    async function addBook(page,title){
      await page.locator('.add-button').click();
      await page.getByPlaceholder('例如：English Grammar in Use').fill(title);
      await page.getByRole('button',{name:/创建教材/}).click();
      await page.locator('.library-book').filter({hasText:title}).waitFor({timeout:10000});
    }
    await addBook(first,'Parallel Catalog A');
    await addBook(second,'Parallel Catalog B');

    async function addUnit(page,title){
      const starter=page.locator('.library-book').filter({hasText:'B1 · Intermediate'});
      await starter.locator('.unit-add').click();
      await page.getByLabel('新单元名称').fill(title);
      await page.getByLabel('新单元名称').press('Enter');
      await starter.getByRole('button',{name:new RegExp(title)}).waitFor({timeout:10000});
    }
    await addUnit(first,'Parallel Unit A');
    await addUnit(second,'Parallel Unit B');

    const state=await first.evaluate(()=>new Promise((resolve,reject)=>{
      const request=indexedDB.open('english-learning-studio');
      request.onerror=()=>reject(request.error);
      request.onsuccess=()=>{
        const db=request.result,tx=db.transaction(['books','outbox'],'readonly');
        const books=tx.objectStore('books').getAll(),catalog=tx.objectStore('outbox').get('catalog');
        tx.oncomplete=()=>{db.close();resolve({books:books.result,catalog:catalog.result})};
        tx.onerror=()=>reject(tx.error);
      };
    }));
    assert.ok(state.books.some(book=>book.title==='Parallel Catalog A'),'first tab book must remain in IndexedDB');
    assert.ok(state.books.some(book=>book.title==='Parallel Catalog B'),'second stale tab must not replace the first tab book');
    const starter=state.books.find(book=>book.id==='empower-b1');
    assert.ok(starter.units.some(unit=>unit.title==='Parallel Unit A'),'first tab unit must remain in IndexedDB');
    assert.ok(starter.units.some(unit=>unit.title==='Parallel Unit B'),'second stale tab must not replace the first tab unit');
    assert.equal(state.catalog?.kind,'catalog','catalog changes must stay queued for cloud sync');
    await first.reload({waitUntil:'networkidle'});
    await first.locator('aside').getByRole('button').filter({hasText:'我的教材'}).click();
    await first.locator('.library-book').filter({hasText:'Parallel Catalog A'}).waitFor({timeout:10000});
    await first.locator('.library-book').filter({hasText:'Parallel Catalog B'}).waitFor({timeout:10000});
    const starterRow=first.locator('.library-book').filter({hasText:'B1 · Intermediate'});
    await starterRow.getByRole('button',{name:/Parallel Unit A/}).waitFor({timeout:10000});
    await starterRow.getByRole('button',{name:/Parallel Unit B/}).waitFor({timeout:10000});
    console.log('PASS: stale tabs retained both added books and both units in one atomic catalog/outbox update.');
  } finally {
    await context.close();
    await browser.close();
  }
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
