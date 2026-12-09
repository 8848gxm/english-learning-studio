// Verifies that deleting seeded demo resources persists across reloads.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');

const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5182/');
if (!['127.0.0.1', 'localhost', '[::1]'].includes(appUrl.hostname)) {
  throw new Error('Test server must be on loopback');
}

async function openUnit(page) {
  await page.locator('.recent-units button').filter({ hasText: 'The way we live' }).click();
  await page.locator('.resource-card').waitFor();
}

async function readResourceIds(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('english-learning-studio');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('resources', 'readonly');
      const read = transaction.objectStore('resources').getAll();
      transaction.oncomplete = () => {
        resolve(read.result.map(resource => resource.id).sort());
        db.close();
      };
      transaction.onerror = () => reject(transaction.error);
    };
  }));
}

(async () => {
  const browser = await chromium.launch({
    executablePath: process.env.ELS_TEST_BROWSER || '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    headless: true,
  });
  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('dialog', dialog => void dialog.accept());

    await page.goto(appUrl.href);
    await page.locator('.continue-card').waitFor();
    await openUnit(page);
    await page.locator('.resource-row').filter({ hasText: 'Unit 3 · Reading practice.pdf' }).waitFor();
    await page.locator('.resource-row').filter({ hasText: 'Unit 3 · A place to call home.wav' }).waitFor();
    assert.equal(await page.locator('.resource-row').count(), 2, 'fresh workspace should receive the two demo resources');

    for (const name of ['Unit 3 · Reading practice.pdf', 'Unit 3 · A place to call home.wav']) {
      const row = page.locator('.resource-row').filter({ hasText: name });
      await row.getByRole('button', { name: `删除 ${name}` }).click();
      await row.waitFor({ state: 'detached' });
    }
    await page.locator('.empty-resources').waitFor();
    assert.deepEqual(await readResourceIds(page), [], 'deleted demo copies should be removed from IndexedDB');

    await page.reload();
    await page.locator('.continue-card').waitFor();
    await openUnit(page);
    await page.locator('.empty-resources').waitFor();
    assert.equal(await page.locator('.resource-row').count(), 0, 'deleted demo resources must stay deleted after reload');
    assert.equal(await page.evaluate(() => localStorage.getItem('els.demoResourcesSeedState:device')), 'complete');
    assert.deepEqual(await readResourceIds(page), [], 'reload must not recreate the deleted records');

    const sourceStillAvailable = await page.evaluate(async () => {
      const response = await fetch('/examples/unit-03-reading.pdf');
      return response.ok && response.headers.get('content-type')?.includes('application/pdf');
    });
    assert.equal(sourceStillAvailable, true, 'removing an imported copy must not affect the bundled source asset');
    console.log('PASS: deleting both demo resources persists across reload; IndexedDB stays empty and the bundled PDF remains available.');
    await context.close();
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
