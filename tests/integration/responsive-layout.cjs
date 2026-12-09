// Run against an isolated loopback production preview; no account or cloud service is used.
const {chromium}=require(process.env.ELS_TEST_PLAYWRIGHT||'playwright');
const assert=require('node:assert/strict');
const appUrl=process.env.ELS_TEST_APP_URL||'http://127.0.0.1:5184/';
if(!['127.0.0.1','localhost'].includes(new URL(appUrl).hostname))throw new Error('Test server must be on loopback');

(async()=>{
  const browser=await chromium.launch({executablePath:process.env.ELS_TEST_BROWSER||'/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',headless:true});
  try{
    for(const viewport of [{name:'phone',width:390,height:844},{name:'tablet-portrait',width:800,height:1280},{name:'tablet-landscape',width:1280,height:800},{name:'desktop',width:1440,height:900}]){
      const page=await browser.newPage({viewport:{width:viewport.width,height:viewport.height}});
      await page.goto(appUrl);await page.locator('.book-grid').waitFor();
      const mobile=viewport.width<=900,sidebar=page.locator('.sidebar');
      if(mobile){
        await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=0);
        await page.locator('.mobile-menu').click();
        await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right>0);
        await page.locator('.sidebar-hide').click();
        await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=0);
      }else assert.ok((await sidebar.boundingBox()).width>0,'desktop sidebar should remain visible');
      async function assertPage(label){
        const state=await page.evaluate(()=>({overflow:document.documentElement.scrollWidth>innerWidth+1,viewport:innerWidth,main:document.querySelector('.main-area').getBoundingClientRect().width}));
        assert.equal(state.overflow,false,`${viewport.name} ${label} must not overflow horizontally`);
        assert.ok(state.main>0,`${viewport.name} ${label} main area must be visible`);
        if(mobile)assert.ok(Math.abs(state.main-state.viewport)<=1,`${viewport.name} ${label} must use the full width beside its hidden drawer`);
      }
      async function openNav(){if(mobile&&await sidebar.evaluate(element=>element.getBoundingClientRect().right<=0))await page.locator('.mobile-menu').click()}
      async function navigate(target){await openNav();await target.click();if(mobile)await page.waitForFunction(()=>document.querySelector('.sidebar').getBoundingClientRect().right<=0)}
      await assertPage('home');
      await navigate(page.locator('.primary-nav button').nth(1));await page.locator('.library-book').first().waitFor();
      await assertPage('library');
      await navigate(page.locator('.recent-units button').nth(2));await page.locator('.resource-card').waitFor();
      await assertPage('unit');
      await navigate(page.locator('.primary-nav button').nth(2));await page.locator('.page-intro h1').filter({hasText:'学习笔记'}).waitFor();
      await assertPage('notes');
      await navigate(page.locator('.sidebar-bottom>button'));await page.locator('.local-settings').waitFor();
      await assertPage('settings');
      if(viewport.name==='phone'){
        await page.evaluate(()=>{const event=new Event('beforeinstallprompt',{cancelable:true});Object.defineProperties(event,{prompt:{value:async()=>{window.__installPrompted=true}},userChoice:{value:Promise.resolve({outcome:'accepted'})}});window.dispatchEvent(event)});
        await page.getByRole('button',{name:'安装应用'}).click();
        await page.waitForFunction(()=>window.__installPrompted===true);
        assert.match(await page.locator('.toast').textContent(),/已接受安装提示/,'PWA install prompt acceptance must be reported');
        await page.locator('.install-help summary').click();
        assert.match(await page.locator('.install-help').textContent(),/Android 平板[\s\S]*Mac[\s\S]*iPhone \/ iPad/,'manual PWA install instructions must cover target platforms');
      }
      console.log(`PASS: ${viewport.name} ${viewport.width}x${viewport.height}; all five pages fit and navigation works`);
      await page.close();
    }
  }finally{await browser.close()}
})().catch(error=>{console.error(error);process.exit(1)});
