// Run only against this machine's own explicit private IPv4 preview address.
// Uses a disposable browser context, never the user's existing browser profile.
const {networkInterfaces}=require('node:os');
const assert=require('node:assert/strict');
const {chromium}=require(process.env.ELS_TEST_PLAYWRIGHT||'playwright');
const url=new URL(process.env.ELS_TEST_LAN_URL||'http://127.0.0.1:5174/');
const own=Object.values(networkInterfaces()).flat().some(item=>item&&item.family==='IPv4'&&item.address===url.hostname);
if(url.protocol!=='http:'||!['5174','5186'].includes(url.port)||!own||url.hostname.startsWith('127.')||!(/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(url.hostname)))throw new Error('Only this machine’s private IPv4 preview on preview ports 5174 or 5186 is allowed');
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-proxy-server'],...(process.env.ELS_TEST_BROWSER?{executablePath:process.env.ELS_TEST_BROWSER}:{})});
 try{
  const context=await browser.newContext({viewport:{width:1280,height:800}});
  let authRequests=0;await context.route('https://els-test.invalid/**',route=>{authRequests++;return route.abort()});
  await context.addInitScript(()=>{localStorage.setItem('els.supabase.url','https://els-test.invalid');localStorage.setItem('els.supabase.key','fake-public-key')});
  const page=await context.newPage();
  await page.goto(url.href,{waitUntil:'networkidle'});
  assert.deepEqual(await page.evaluate(()=>({secure:isSecureContext,native:typeof crypto.randomUUID,random:typeof crypto.getRandomValues})),{secure:false,native:'undefined',random:'function'});
  await page.locator('aside').getByRole('button',{name:'设置与同步'}).click();
  assert.equal(await page.getByRole('button',{name:'保存云端配置'}).isDisabled(),true);
  assert.equal(await page.getByPlaceholder('https://your-project.supabase.co').isDisabled(),true);
  await page.getByText('当前是 HTTP 局域网预览。云账号仅能通过 HTTPS 或本机 localhost 使用，本地学习仍可继续。').waitFor();
  assert.equal(authRequests,0,'insecure preview must not initialize the configured cloud client');
  await page.locator('aside').getByRole('button',{name:'首页'}).click();
  await page.locator('.continue-info .primary-button').click();
  await page.locator('textarea').fill('isolated LAN preview test');
  await page.locator('.page-input input').fill('3');
  await page.waitForFunction(()=>document.querySelector('textarea')?.value==='isolated LAN preview test');
  await page.reload({waitUntil:'networkidle'});await page.locator('.continue-info .primary-button').click();
  await page.waitForFunction(()=>document.querySelector('textarea')?.value==='isolated LAN preview test'&&document.querySelector('.page-input input')?.value==='3',{},{timeout:10000});
  await page.locator('.resource-row').filter({hasText:'Reading practice.pdf'}).locator('.resource-name').click();
  await page.waitForFunction(()=>document.querySelector('.pdf-page-area canvas[data-rendered-page]'),null,{timeout:15000});
  console.log('PASS: own-LAN HTTP preview blocked cloud client; local note/page persisted, PDF rendered.');
  await context.close();
 }finally{await browser.close()}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
