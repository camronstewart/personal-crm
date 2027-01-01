/**
 * Headless Chrome visual & functional verification for Personal CRM v5 Phase B (Life Events)
 * + regression checks for CRM-QA-v5-01 (Skipped summary >= 44px) and CRM-QA-v5-02 (demo 1-card-per-person).
 * Viewports: 390x844 and 375x812 on ?demo=1 (synthetic EXAMPLE data only).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('/node_modules/playwright-core');

const ROOT = path.resolve(__dirname, '..');
const SCREENS = process.env.SCREENS_DIR || '/workspace/build-team/projects/personal-crm/v5-phaseB-screens';
fs.mkdirSync(SCREENS, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml'
};

function startServer() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const cleanUrl = (req.url || '/').split('?')[0];
      const rel = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
      const full = path.join(ROOT, rel);
      if (!full.startsWith(ROOT) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        res.writeHead(404);
        res.end('Not found');
        return;
      }
      const ext = path.extname(full);
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      fs.createReadStream(full).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, url: 'http://127.0.0.1:' + addr.port });
    });
  });
}

async function checkNoOverflow(page, label) {
  const res = await page.evaluate(() => ({
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth
  }));
  assert.ok(res.scrollW <= res.innerW, label + ': horizontal overflow (' + res.scrollW + ' > ' + res.innerW + ')');
}

async function runViewport(browser, baseUrl, width, height, tag) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('requestfailed', (req) => failedRequests.push(req.url()));

  // 1. Today tab: verify Life Event card renders cleanly
  await page.goto(baseUrl + '/?demo=1', { waitUntil: 'networkidle' });
  await page.waitForSelector('.trigger-badge.is-life-event');
  await checkNoOverflow(page, tag + ' today-life-card');

  const lifeCard = page.locator('article.queue-card:has(.trigger-badge.is-life-event)').first();
  await lifeCard.scrollIntoViewIfNeeded();
  const doneBox = await lifeCard.locator('[data-action="life-done"]').boundingBox();
  assert.ok(doneBox && doneBox.height >= 44, tag + ' life-done height < 44: ' + (doneBox && doneBox.height));

  if (tag === '390') {
    await page.screenshot({ path: path.join(SCREENS, '01-today-life-card-390.png') });
  } else {
    await page.screenshot({ path: path.join(SCREENS, '05-today-life-card-375.png') });
  }

  // 2. Contacts tab -> open EXAMPLE Casey Morgan -> verify Life events section & + Add event
  await page.click('.bottom-nav button[data-nav="contacts"]');
  await page.waitForSelector('[data-open-contact="P-003"]');
  await page.click('[data-open-contact="P-003"]');
  await page.waitForSelector('.life-events-section');
  await checkNoOverflow(page, tag + ' contact-life-events');

  await page.locator('.life-events-section').scrollIntoViewIfNeeded();
  if (tag === '390') {
    await page.screenshot({ path: path.join(SCREENS, '02-contact-life-events-390.png') });
  }

  // 3. Tap + Add event -> verify Life Event form (Mission Elder/Sister, editable check-ins, >=16px inputs)
  await page.click('#ce-add-life-event-btn');
  await page.waitForSelector('#life-event-form');
  await checkNoOverflow(page, tag + ' life-event-form');

  const leFonts = await page.evaluate(() => {
    return ['#le-kind', '#le-label', '#le-date'].map((s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize));
  });
  leFonts.forEach((f, idx) => assert.ok(f >= 16, tag + ' life form input #' + idx + ' font-size < 16: ' + f));

  if (tag === '390') {
    await page.screenshot({ path: path.join(SCREENS, '03-life-event-form-390.png') });
  }

  // Test gentle tone notice on loss & save a new life event
  await page.selectOption('#le-kind', 'loss');
  await page.waitForSelector('#le-gentle-note', { state: 'visible' });
  await page.fill('#le-label', 'EXAMPLE Passing of uncle');
  await page.click('#le-submit-btn');
  await page.waitForSelector('.life-events-section');
  const evCount = await page.locator('.life-event-row').count();
  assert.ok(evCount >= 2, tag + ' expected >=2 life events after save, got ' + evCount);

  // Close contact sheet
  await page.click('button[aria-label="Close"]');
  await page.waitForTimeout(100);

  // 4. Regression CRM-QA-v5-01 & CRM-QA-v5-02:
  // Filter BYU football -> Group nudge -> check Skipped summary height >= 44px -> Add EXAMPLE Alex Rivera (birthday today) -> Queue -> verify ONLY 1 card for Alex on Today!
  await page.click('[data-contact-tag="BYU football"]');
  await page.waitForSelector('[data-open-group-nudge="BYU football"]');
  await page.click('[data-open-group-nudge="BYU football"]');
  await page.waitForSelector('.group-skipped-details summary');

  const skipSummaryBox = await page.locator('.group-skipped-details summary').boundingBox();
  assert.ok(skipSummaryBox && skipSummaryBox.height >= 44, tag + ' CRM-QA-v5-01 Skipped summary height < 44: ' + (skipSummaryBox && skipSummaryBox.height));

  await page.click('.group-skipped-details summary');
  await page.waitForSelector('[data-gn-add-back="P-001"]');
  await page.click('[data-gn-add-back="P-001"]');
  await page.click('#gn-submit-btn');
  await page.waitForSelector('.group-nudge-card');
  await checkNoOverflow(page, tag + ' today-after-addback');

  // Verify EXAMPLE Alex Rivera (P-001) appears ONLY ONCE on Today (birthday wins over group!)
  const alexCards = await page.evaluate(() => {
    const names = Array.from(document.querySelectorAll('.card-contact-name, .group-member-name')).map((el) => el.textContent.trim());
    return names.filter((n) => n === 'EXAMPLE Alex Rivera');
  });
  assert.strictEqual(alexCards.length, 1, tag + ' CRM-QA-v5-02 failed: expected 1 card for EXAMPLE Alex Rivera on Today, got ' + alexCards.length);

  if (tag === '390') {
    await page.screenshot({ path: path.join(SCREENS, '04-demo-one-card-priority-390.png') });
  }

  assert.strictEqual(consoleErrors.length, 0, tag + ' console errors: ' + consoleErrors.join('; '));
  assert.strictEqual(pageErrors.length, 0, tag + ' page errors: ' + pageErrors.join('; '));
  assert.strictEqual(failedRequests.length, 0, tag + ' failed requests: ' + failedRequests.join('; '));

  await context.close();
  console.log('PASS Phase B viewport ' + width + 'x' + height + ' (0 errors, 0px overflow, CRM-QA-v5-01=' + Math.round(skipSummaryBox.height) + 'px, CRM-QA-v5-02=1 card)');
}

(async () => {
  const { server, url } = await startServer();
  const browser = await chromium.launch({
    executablePath: '/usr/bin/google-chrome',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  try {
    await runViewport(browser, url, 390, 844, '390');
    await runViewport(browser, url, 375, 812, '375');
    console.log('All v5 Phase B browser tests PASSED!');
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
