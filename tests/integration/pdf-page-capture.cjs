// Requires the production preview on loopback; uses a disposable browser context.
const { chromium } = require(process.env.ELS_TEST_PLAYWRIGHT || 'playwright');
const assert = require('node:assert/strict');

const appUrl = new URL(process.env.ELS_TEST_APP_URL || 'http://127.0.0.1:5182/');
const viewport = process.env.ELS_TEST_VIEWPORT ? (() => {
  const match = /^(\d+)x(\d+)$/.exec(process.env.ELS_TEST_VIEWPORT);
  if (!match) throw new Error('ELS_TEST_VIEWPORT must use WIDTHxHEIGHT');
  return { width: Number(match[1]), height: Number(match[2]) };
})() : { width: 1368, height: 912 };
if (!['127.0.0.1', 'localhost', '[::1]'].includes(appUrl.hostname)) {
  throw new Error('Test server must be on loopback');
}

async function readScreenshotState(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('english-learning-studio');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction(['resources', 'outbox'], 'readonly');
      const resources = transaction.objectStore('resources').getAll();
      const outbox = transaction.objectStore('outbox').getAll();
      transaction.oncomplete = async () => {
        const screenshot = resources.result.find(item => item.name.includes('第1页') && item.kind === 'image');
        const upload = screenshot && outbox.result.find(item => item.id === `resource:${screenshot.id}`);
        if (!screenshot) resolve(null);
        else {
          const signature = Array.from(new Uint8Array(await screenshot.blob.slice(0, 8).arrayBuffer()));
          resolve({ screenshot: { id: screenshot.id, unitId: screenshot.unitId, mime: screenshot.mime, size: screenshot.blob.size, signature }, upload });
        }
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
    const context = await browser.newContext({ viewport });
    const page = await context.newPage();
    await page.goto(appUrl.href);
    await page.locator('.continue-card').waitFor();
    await page.locator('.continue-info .primary-button').click();
    await page.locator('.resource-row').filter({ hasText: 'Reading practice.pdf' }).locator('.resource-name').click();
    await page.waitForFunction(() => document.querySelector('.pdf-page-area canvas')?.getAttribute('data-rendered-page') === '1', null, { timeout: 15000 });

    const initialWidth = await page.locator('.pdf-page-area canvas').first().evaluate(canvas => canvas.width);
    await page.getByRole('button', { name: '放大 PDF' }).click();
    await page.waitForFunction(width => document.querySelector('.pdf-page-area canvas[data-rendered-page="1"]')?.width > width, initialWidth);
    await page.getByRole('button', { name: '缩小 PDF' }).click();
    await page.waitForFunction(width => document.querySelector('.pdf-page-area canvas[data-rendered-page="1"]')?.width === width, initialWidth);

    await page.getByRole('button', { name: '开始标注' }).click();
    const annotation = page.locator('.pdf-annotation-canvas');
    const box = await annotation.boundingBox();
    assert.ok(box && box.width > 100 && box.height > 100, 'annotation canvas should overlay the rendered PDF page');
    const area = await page.locator('.pdf-page-area').boundingBox();
    const visibleTop = Math.max(box.y, area.y), visibleBottom = Math.min(box.y + box.height, area.y + area.height);
    assert.ok(visibleBottom > visibleTop + 30, 'part of the PDF page should be visible in the reader');
    const drawY = visibleTop + (visibleBottom - visibleTop) * 0.55;
    await annotation.evaluate(canvas => {
      for (const type of ['pointerdown', 'pointermove', 'pointerup']) canvas.addEventListener(type, () => {
        canvas.dataset[`seen${type}`] = String(Number(canvas.dataset[`seen${type}`] || '0') + 1);
      }, true);
    });
    const hitTarget = await page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return { x, y, node: element?.nodeName, className: typeof element?.className === 'string' ? element.className : '' };
    }, { x: box.x + box.width * 0.5, y: drawY });
    await page.mouse.move(box.x + box.width * 0.2, drawY);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.78, drawY, { steps: 12 });
    await page.mouse.up();
    const overlayRedPixels = await annotation.evaluate((canvas, hitTarget) => {
      const context = canvas.getContext('2d'), pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 150 && pixels[i + 1] < 130 && pixels[i + 2] < 130 && pixels[i + 3] > 200) count++;
      return { count, width: canvas.width, height: canvas.height, active: canvas.classList.contains('active'), down: canvas.dataset.seenpointerdown, move: canvas.dataset.seenpointermove, up: canvas.dataset.seenpointerup, hitTarget };
    }, hitTarget);
    assert.ok(overlayRedPixels.count > 0, `pointer drawing should leave pixels on the annotation layer (${JSON.stringify({ ...overlayRedPixels, box })})`);
    let warningSeen = false;
    page.once('dialog', async dialog => { warningSeen = dialog.message().includes('标注'); await dialog.dismiss(); });
    await page.getByRole('button', { name: '关闭阅读器' }).click();
    assert.ok(warningSeen, 'closing with unsaved annotations must warn');
    assert.equal(await page.locator('.pdf-reader').count(), 1, 'cancelling keeps the reader open');
    await page.setViewportSize({ width: 650, height: 800 });
    await page.waitForFunction(previousWidth => {
      const canvas = document.querySelector('.pdf-annotation-canvas');
      if (!canvas || canvas.width === previousWidth || !document.querySelector('.pdf-page-area canvas[data-rendered-page="1"]')) return false;
      const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i] > 150 && pixels[i + 1] < 130 && pixels[i + 2] < 130 && pixels[i + 3] > 200) return true;
      return false;
    }, overlayRedPixels.width, { timeout: 15000 });
    await page.getByRole('button', { name: '保存本页截图' }).click();
    await page.locator('.resource-row').filter({ hasText: '第1页' }).waitFor({ timeout: 10000 });

    const saved = await readScreenshotState(page);
    assert.ok(saved?.screenshot, 'captured page should be stored as a local image resource');
    assert.equal(saved.screenshot.unitId, 'unit-03');
    assert.equal(saved.screenshot.mime, 'image/png');
    assert.ok(saved.screenshot.size > 100, `screenshot should contain encoded PNG data (${saved.screenshot.size} bytes)`);
    assert.deepEqual(saved.screenshot.signature, [137, 80, 78, 71, 13, 10, 26, 10], 'captured resource should be a valid PNG');
    assert.equal(saved.upload?.kind, 'resource', 'cloud-eligible screenshot should be queued for later sync');
    const markedPixels = await page.evaluate(async id => {
      const record = await new Promise((resolve, reject) => {
        const request = indexedDB.open('english-learning-studio');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result, transaction = db.transaction('resources', 'readonly');
          const read = transaction.objectStore('resources').get(id);
          transaction.oncomplete = () => { resolve(read.result); db.close(); };
          transaction.onerror = () => reject(transaction.error);
        };
      });
      const image = await createImageBitmap(record.blob);
      const canvas = document.createElement('canvas');
      canvas.width = image.width; canvas.height = image.height;
      const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      let red = false, dark = false;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > 150 && pixels[i + 1] < 130 && pixels[i + 2] < 130 && pixels[i + 3] > 200) red = true;
        if (pixels[i] < 90 && pixels[i + 1] < 90 && pixels[i + 2] < 90 && pixels[i + 3] > 200) dark = true;
        if (red && dark) return { red, dark };
      }
      return { red, dark };
    }, saved.screenshot.id);
    assert.equal(markedPixels.red, true, 'saved screenshot should include the drawn annotation');
    assert.equal(markedPixels.dark, true, 'saved screenshot should include the PDF page content');

    await page.reload();
    await page.locator('.continue-card').waitFor();
    await page.locator('.continue-info .primary-button').click();
    await page.locator('.resource-row').filter({ hasText: '第1页' }).waitFor();
    console.log('PASS: PDF page annotation was composited into a PNG, saved to its Unit in IndexedDB, queued for cloud upload, and retained after reload.');
    await context.close();
  } finally {
    await browser.close();
  }
})().catch(error => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
