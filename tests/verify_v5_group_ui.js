/**
 * Headless Chrome visual & functional verification for Personal CRM v5 Phase A (Group Nudges)
 * Viewports: 390x844 (iPhone 14) and 375x812 (iPhone SE/mini) on ?demo=1 (synthetic EXAMPLE data only).
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { chromium } = require('/node_modules/playwright-core');

const ROOT = path.resolve(__dirname, '..');
const SCREENS = process.env.SCREENS_DIR || '/workspace/build-team/projects/personal-crm/v5-phaseA-screens';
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
  assert.ok(res.scrollW <= res.innerW, label + ': horizontal overflow detected (' + res.scrollW + ' > ' + res.innerW + ')');
}

async function runViewport(browser, baseUrl, width, height, tag) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await context.newPage();
  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));
  page.on('requestfailed', (req) => failedRequests.push(req.url() + ' ' + (req.failure() ? req.failure().errorText : '')));

  await page.goto(baseUrl + '/?demo=1', { waitUntil: 'networkidle' });
  await page.waitForSelector('.bottom-nav');
  await checkNoOverflow(page, tag + ' today-initial');

  // Switch to Contacts tab and filter by BYU football
  await page.click('.bottom-nav button[data-nav="contacts"]');
  await page.waitForSelector('[data-contact-tag="BYU football"]');
  await page.click('[data-contact-tag="BYU football"]');
  await page.waitForSelector('[data-open-group-nudge="BYU football"]');
  await checkNoOverflow(page, tag + ' contacts-tag-filter');

  // Check Group nudge entry button height >= 44px
  const entryBox = await page.locator('[data-open-group-nudge="BYU football"]').boundingBox();
  assert.ok(entryBox && entryBox.height >= 44, tag + ' entry btn height < 44: ' + (entryBox && entryBox.height));

  if (tag === '390') {
    await page.screenshot({ path: path.join(SCREENS, '01-contacts-tag-filter-390.png') });
  }

  // Open Group nudge composer
  await page.click('[data-open-group-nudge="BYU football"]');
  await page.waitForSelector('#group-nudge-form');
  await page.waitForSelector('[data-gn-member]');

  // Type optional line "28-24 over Utah" and expand Skipped
  await page.fill('#gn-line', '28-24 over Utah');
  await page.waitForTimeout(250);
  await page.click('.group-skipped-details summary');
  await page.waitForSelector('[data-gn-add-back="P-007"]');
  await checkNoOverflow(page, tag + ' group-composer');

  // Check input font-size >= 16px (prevents iOS Safari zoom)
  const fontSizes = await page.evaluate(() => {
    const els = ['#gn-tag', '#gn-line', '#gn-template'];
    return els.map((s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize));
  });
  fontSizes.forEach((fsz, idx) => {
    assert.ok(fsz >= 16, tag + ' composer input #' + idx + ' font-size < 16: ' + fsz);
  });

  if (tag === '390') {
    await page.screenshot({ path: path.join(SCREENS, '02-group-composer-390.png') });
  }

  // Tap Add on EXAMPLE Drew Carter (P-007, touched 2d ago)
  await page.click('[data-gn-add-back="P-007"]');
  await page.waitForSelector('[data-gn-added="P-007"]');

  // Queue drafts
  await page.click('#gn-submit-btn');
  await page.waitForSelector('.group-nudge-card');
  await page.waitForSelector('.group-member-card');
  await checkNoOverflow(page, tag + ' today-group-expanded');

  // Verify every iMessage link is single-recipient sms:+... with zero commas
  const smsHrefs = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.group-member-card a[data-action="open-imessage"]')).map((a) => a.getAttribute('href'))
  );
  assert.ok(smsHrefs.length >= 2, tag + ' expected >=2 individual sms links, got ' + smsHrefs.length);
  smsHrefs.forEach((h) => {
    assert.ok(h.startsWith('sms:+'), tag + ' sms href must start with sms:+ : ' + h);
    const recip = h.split('&')[0];
    assert.ok(!recip.includes(','), tag + ' multi-recipient sms link forbidden: ' + h);
  });

  // Inline edit first iMessage group member draft and confirm live sms href updates
  const firstSmsCard = page.locator('.group-member-card:has(a[data-action="open-imessage"])').first();
  await firstSmsCard.locator('.draft-inline-input').fill('Cougs!! What a 4th quarter comeback!');
  await page.waitForTimeout(100);
  const updatedHref = await firstSmsCard.locator('a[data-action="open-imessage"]').getAttribute('href');
  assert.ok(updatedHref.includes(encodeURIComponent('Cougs!! What a 4th quarter comeback!')), tag + ' live sms href did not update');

  if (tag === '390') {
    await page.screenshot({ path: path.join(SCREENS, '03-today-group-expanded-390.png') });
  } else {
    await page.screenshot({ path: path.join(SCREENS, '05-today-group-375.png') });
  }

  // Collapse group card and screenshot
  await page.click('.group-nudge-header');
  await page.waitForTimeout(100);
  assert.strictEqual(await page.locator('.group-member-card').count(), 0, tag + ' group card did not collapse');
  await checkNoOverflow(page, tag + ' today-group-collapsed');

  if (tag === '390') {
    await page.screenshot({ path: path.join(SCREENS, '04-today-group-collapsed-390.png') });
  }

  assert.strictEqual(consoleErrors.length, 0, tag + ' console errors: ' + consoleErrors.join('; '));
  assert.strictEqual(pageErrors.length, 0, tag + ' page errors: ' + pageErrors.join('; '));
  assert.strictEqual(failedRequests.length, 0, tag + ' failed requests: ' + failedRequests.join('; '));

  await context.close();
  console.log('PASS viewport ' + width + 'x' + height + ' (0 console/page/network errors, 0px overflow, ' + smsHrefs.length + ' individual sms: drafts)');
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
    console.log('All v5 Phase A browser tests PASSED!');
  } finally {
    await browser.close();
    server.close();
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
