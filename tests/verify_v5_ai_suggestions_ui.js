#!/usr/bin/env node
const http = require("http");
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { chromium } = require('/node_modules/playwright-core');

const ROOT = path.resolve(__dirname, "..");
const SCREEN_DIR = "/workspace/build-team/projects/personal-crm/v5-phaseC-fix-screens";
fs.mkdirSync(SCREEN_DIR, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png"
};

function startServer() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      const cleanUrl = (req.url || "/").split("?")[0];
      let rel = cleanUrl === "/" ? "/index.html" : cleanUrl;
      const fp = path.join(ROOT, rel);
      if (!fp.startsWith(ROOT) || !fs.existsSync(fp) || fs.statSync(fp).isDirectory()) {
        res.writeHead(404); res.end("Not found"); return;
      }
      res.writeHead(200, { "Content-Type": MIME[path.extname(fp)] || "application/octet-stream" });
      fs.createReadStream(fp).pipe(res);
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

async function verifyViewport(browser, baseUrl, width, height) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
  page.on("requestfailed", (r) => errors.push("net: " + r.url()));

  await page.goto(baseUrl + "/?demo=1", { waitUntil: "networkidle" });
  await page.waitForSelector(".life-suggestions-card");

  // 1. Check 0px horizontal overflow
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.strictEqual(overflow <= 0, true, width + " horizontal overflow: " + overflow);

  // 2. Check Today sync line nowrap (every .sync-chunk is strictly 1 line)
  const syncChunks = await page.evaluate(() => {
    return Array.from(document.querySelectorAll(".sync-pill .sync-chunk")).map((el) => ({
      text: el.textContent.trim(),
      whiteSpace: getComputedStyle(el).whiteSpace,
      rects: el.getClientRects().length
    }));
  });
  assert.ok(syncChunks.length >= 3, width + " expected >=3 sync chunks");
  for (const ch of syncChunks) {
    assert.strictEqual(ch.whiteSpace, "nowrap", width + " sync chunk nowrap: " + ch.text);
    assert.strictEqual(ch.rects, 1, width + " sync chunk wrapped mid-date: " + ch.text);
  }

  // 3. Check natural life-event draft wording on Today
  const lifeDraftText = await page.evaluate(() => {
    const tas = Array.from(document.querySelectorAll("textarea.draft-inline-input"));
    return tas.map((t) => t.value).find((v) => v.includes("Brazil")) || "";
  });
  assert.ok(lifeDraftText.includes("can't believe it's been 3 months since Josh left for Brazil"), width + " natural draft: " + lifeDraftText);

  // 4. Check Accept & Dismiss button heights >= 44px
  const sugBtnHeights = await page.evaluate(() => {
    return Array.from(document.querySelectorAll(".life-suggestion-actions .btn")).map((b) => Math.round(b.getBoundingClientRect().height));
  });
  assert.ok(sugBtnHeights.length >= 2 && sugBtnHeights.every((h) => h >= 44), width + " sug button heights: " + JSON.stringify(sugBtnHeights));

  if (width === 390) {
    await page.screenshot({ path: path.join(SCREEN_DIR, "01-today-sync-and-suggestions-390.png") });
    // Scroll to life-event card for clear shot of natural draft
    await page.locator(".trigger-badge.is-life-event").first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(SCREEN_DIR, "03-today-life-card-natural-390.png") });
    await page.evaluate(() => window.scrollTo(0, 0));

    // AC-C1: Tap Accept -> opens prefilled Life Event form; Close without Save -> suggestion still pending!
    await page.click('button[data-action="life-sug-accept"]');
    await page.waitForSelector("#le-kind");
    const prefilled = await page.evaluate(() => ({
      kind: document.getElementById("le-kind").value,
      date: document.getElementById("le-date").value,
      label: document.getElementById("le-label").value,
      inputFont: parseFloat(getComputedStyle(document.getElementById("le-label")).fontSize)
    }));
    assert.strictEqual(prefilled.kind, "job");
    assert.strictEqual(prefilled.date, "2027-01-01");
    assert.ok(prefilled.label.includes("Wasatch Tech"));
    assert.ok(prefilled.inputFont >= 16, "input font >=16px");
    const ciDates = await page.evaluate(() => Array.from(document.querySelectorAll("[data-le-ci-date]")).map((i) => i.value));
    const ciTags = await page.evaluate(() => Array.from(document.querySelectorAll(".life-checkin-tag")).map((i) => i.textContent.trim()));
    console.log(width + " Accept form check-ins:", JSON.stringify(ciDates), JSON.stringify(ciTags));
    assert.deepStrictEqual(ciDates, ["2027-01-15", "2027-04-01"], "suggestion offsets prefilled (+2w, +3mo)");
    await page.screenshot({ path: path.join(SCREEN_DIR, "02-accept-prefilled-checkins-390.png") });

    // Close WITHOUT Save -> suggestion must still be there (nothing created!)
    await page.click('button[aria-label="Close"]');
    await page.waitForSelector(".life-suggestions-card");
    const stillThere = await page.locator(".life-suggestion-row").count();
    assert.strictEqual(stillThere, 1, "Closing form without Save must keep suggestion pending");

    // Tap Accept again and Save -> suggestion resolved!
    await page.click('button[data-action="life-sug-accept"]');
    await page.waitForSelector("#le-submit-btn");
    await page.click("#le-submit-btn");
    await page.waitForTimeout(300);
    const afterSave = await page.locator(".life-suggestion-row").count();
    assert.strictEqual(afterSave, 0, "Saving prefilled form resolves suggestion");
  } else {
    await page.screenshot({ path: path.join(SCREEN_DIR, "04-today-sync-and-suggestions-375.png") });
    await page.click('button[data-action="life-sug-accept"]');
    await page.waitForSelector("#le-kind");
    const ci375 = await page.evaluate(() => Array.from(document.querySelectorAll("[data-le-ci-date]")).map((i) => i.value));
    assert.deepStrictEqual(ci375, ["2027-01-15", "2027-04-01"], "375 suggestion offsets prefilled");
    await page.screenshot({ path: path.join(SCREEN_DIR, "05-accept-prefilled-checkins-375.png") });
    await page.click('button[aria-label="Close"]');
  }

  assert.strictEqual(errors.length, 0, width + " errors: " + errors.join("; "));
  await ctx.close();
}

(async () => {
  const srv = await startServer();
  const baseUrl = "http://127.0.0.1:" + srv.address().port;
  const browser = await chromium.launch({ headless: true, executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  try {
    await verifyViewport(browser, baseUrl, 390, 844);
    await verifyViewport(browser, baseUrl, 375, 812);
    console.log("PASS: v5 Phase C AI suggestions, Today sync-line nowrap, and natural life-event draft UI verified at 390x844 & 375x812 (0 errors, 0px overflow)");
  } finally {
    await browser.close();
    srv.close();
  }
})().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
