// Exercises configuration entry in a disposable browser, using no real account.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5184/');
if (!['127.0.0.1','localhost','[::1]'].includes(appUrl.hostname)) throw new Error('Test server must be on loopback');
const expectedSetupSql=readFileSync(path.join(__dirname,'../../public/supabase-setup.sql'),'utf8');
const fakeUrl='https://els-test.invalid', fakeKey='fake-public-key';
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.ELS_TEST_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',headless:true});
  try {
    const context=await browser.newContext(),page=await context.newPage();
    await context.route('https://els-test.invalid/**',route=>route.fulfill({status:200,headers:{'access-control-allow-origin':'*','content-type':'application/json'},body:'{}'}));
    await page.goto(appUrl.href);
    await page.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    const setupLink=page.getByRole('link',{name:'下载完整初始化 SQL'});
    assert.equal(await setupLink.getAttribute('download'),'english-learning-studio-supabase-setup.sql');
    const [setupDownload]=await Promise.all([page.waitForEvent('download'),setupLink.click()]);
    assert.equal(setupDownload.suggestedFilename(),'english-learning-studio-supabase-setup.sql');
    assert.equal(readFileSync(await setupDownload.path(),'utf8'),expectedSetupSql,'settings download must contain the complete current migration SQL');
    await page.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    const url=page.getByPlaceholder('https://your-project.supabase.co');
    const key=page.getByPlaceholder('sb_publishable_… 或 anon key');
    await url.fill(fakeUrl);
    await key.pressSequentially(fakeKey,{delay:25});
    assert.equal(await key.inputValue(),fakeKey,'typing must not be interrupted');
    assert.equal(await page.locator('.auth-panel').count(),0,'client must not start before save');
    assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('els.supabase.url'),localStorage.getItem('els.supabase.key')]),[null,null]);
    await page.getByRole('button',{name:'保存云端配置'}).click();
    await page.locator('.auth-panel').waitFor({timeout:15000});
    assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('els.supabase.url'),localStorage.getItem('els.supabase.key')]),[fakeUrl,fakeKey]);
    await page.reload();
    await page.locator('aside').getByRole('button',{name:'设置与同步'}).click();
    await page.locator('.auth-panel').waitFor({timeout:15000});
    assert.equal(await page.getByPlaceholder('https://your-project.supabase.co').inputValue(),fakeUrl);
    await page.getByPlaceholder('https://your-project.supabase.co').fill('ftp://bad.invalid');
    await page.getByPlaceholder('sb_publishable_… 或 anon key').fill('another-fake-key');
    await page.getByRole('button',{name:'保存云端配置'}).click();
    assert.deepEqual(await page.evaluate(()=>[localStorage.getItem('els.supabase.url'),localStorage.getItem('els.supabase.key')]),[fakeUrl,fakeKey],'invalid configuration must not replace saved values');
    console.log('PASS: settings downloads the exact combined migration SQL; typing stays intact, saved config restores, and an invalid URL does not overwrite it.');
    await context.close();
  } finally {await browser.close()}
})().catch(error=>{console.error(error.stack||error);process.exitCode=1});
