// Requires the production preview on loopback; uses a disposable browser context.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');
const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5186/');
if (!['127.0.0.1','localhost','[::1]'].includes(appUrl.hostname)) throw new Error('Test server must be on loopback');
(async () => {
  const browser = await chromium.launch({ executablePath: process.env.ELS_TEST_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge', headless: true });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', error => console.error('Page error:', error.message));
    page.on('requestfailed', request => console.error('Request failed:', new URL(request.url()).pathname, request.failure()?.errorText));
    await page.goto(appUrl.href);
    await page.locator('.continue-card').waitFor();
    await page.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await page.locator('.resource-row').filter({hasText:'Reading practice.pdf'}).waitFor();
    await page.waitForFunction(async () => {
      const cache = await caches.open('english-studio-shell-v1');
      const entries = (await cache.keys()).map(request => new URL(request.url).pathname);
      return entries.some(path => /pdf\.worker\.min-.*\.mjs$/.test(path)) && entries.some(path => /index-.*\.js$/.test(path)) && entries.some(path => /index-.*\.css$/.test(path)) && entries.some(path => /pdf-.*\.js$/.test(path));
    }, null, { timeout: 20000 });
    await context.setOffline(true);
    const response = await page.reload();
    try { await page.locator('.continue-card').waitFor({timeout:15000}); }
    catch (error) { console.error('Offline reload:', response?.status(), 'body:', (await page.locator('body').innerText()).slice(0,300)); throw error; }
    await page.locator('.recent-units button').filter({hasText:'The way we live'}).click();
    await page.locator('.resource-row').filter({hasText:'Reading practice.pdf'}).locator('.resource-name').click();
    await page.waitForFunction(() => document.querySelector('.pdf-page-area canvas')?.getAttribute('data-rendered-page') === '1', null, {timeout:15000});
    assert.equal(await page.locator('[role="alert"]').count(), 0);
    console.log('PASS: production app reloads offline and renders the local example PDF with cached PDF worker.');
    await context.close();
  } finally { await browser.close(); }
})().catch(error => { console.error(error.stack || error); process.exitCode = 1; });
