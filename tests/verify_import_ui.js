#!/usr/bin/env node
/**
 * Headless iPhone-width verification for contact quick-import.
 * Uses EXAMPLE / demo placeholder data only.
 *
 *   node tests/verify_import_ui.js
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.CRM_IMPORT_PORT || 4178);
const ARTIFACTS = "/opt/cursor/artifacts";

function loadPuppeteer() {
  try {
    return require("puppeteer-core");
  } catch (_) {
    throw new Error("puppeteer-core is required. Install it and set NODE_PATH.");
  }
}

function chromePath() {
  const candidates = [
    process.env.CHROME_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/local/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean);
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error("Chrome/Chromium not found");
}

function contentType(filePath) {
  if (filePath.endsWith(".html")) return "text/html; charset=utf-8";
  if (filePath.endsWith(".js")) return "application/javascript; charset=utf-8";
  if (filePath.endsWith(".css")) return "text/css; charset=utf-8";
  if (filePath.endsWith(".webmanifest")) return "application/manifest+json";
  if (filePath.endsWith(".png")) return "image/png";
  return "application/octet-stream";
}

function startStaticServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/") rel = "/index.html";
    const filePath = path.normalize(path.join(ROOT, rel));
    if (!filePath.startsWith(ROOT)) {
      res.writeHead(403);
      res.end("forbidden");
      return;
    }
    fs.readFile(filePath, (err, buf) => {
      if (err) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      res.writeHead(200, { "Content-Type": contentType(filePath) });
      res.end(buf);
    });
  });
  return new Promise((resolve) => {
    server.listen(PORT, "127.0.0.1", () => resolve(server));
  });
}

async function overflowPx(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    return Math.max(0, doc.scrollWidth - doc.clientWidth, document.body.scrollWidth - window.innerWidth);
  });
}

async function tapHeight(page, selector) {
  return page.$eval(selector, (el) => el.getBoundingClientRect().height);
}

async function shot(page, name) {
  if (!fs.existsSync(ARTIFACTS)) return;
  await page.screenshot({ path: path.join(ARTIFACTS, name), fullPage: false });
}

async function main() {
  const puppeteer = loadPuppeteer();
  const server = await startStaticServer();
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: "new",
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
  });

  const page = await browser.newPage();
  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(String(err && err.message ? err.message : err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  try {
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto("http://127.0.0.1:" + PORT + "/index.html?demo=1", { waitUntil: "networkidle0" });
    await page.waitForSelector("[data-nav='contacts']", { timeout: 8000 });
    await page.click("[data-nav='contacts']");
    await page.waitForSelector("#import-contacts-tab-btn", { timeout: 5000 });

    const overflowContacts = await overflowPx(page);
    if (overflowContacts > 0) throw new Error("contacts tab overflow " + overflowContacts);
    const importTap = await tapHeight(page, "#import-contacts-tab-btn");
    if (importTap < 44) throw new Error("Import contacts tap height " + importTap);
    await shot(page, "import_contacts_entry_v2_iphone.png");

    await page.click("#import-contacts-tab-btn");
    await page.waitForSelector("#import-paste", { timeout: 5000 });
    await shot(page, "import_paste_sheet_v2_iphone.png");

    const paste = [
      "EXAMPLE Alex Rivera",
      "Riley Chen",
      "Sam Taylor 801-555-0188",
      "Avery Quinn avery.quinn@example.com",
      "Morgan Blake from ExampleCorp",
      "the Exampletons",
      "",
      "Riley Chen"
    ].join("\n");
    await page.click("#import-paste");
    await page.type("#import-paste", paste, { delay: 0 });
    await page.waitForSelector(".import-preview-row", { timeout: 5000 });

    const preview = await page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll(".import-preview-row")).map((row) => ({
        name: row.querySelector('[data-import-field="name"]').value,
        phone: row.querySelector('[data-import-field="phone"]').value,
        email: row.querySelector('[data-import-field="email"]').value,
        note: row.querySelector('[data-import-field="note"]').value,
        dup: row.classList.contains("is-dup"),
        flag: (row.querySelector(".import-dup-flag") || {}).textContent || ""
      }));
      return {
        rows: rows,
        saveLabel: document.getElementById("import-save-btn").textContent,
        overflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth)
      };
    });

    if (preview.rows.length !== 7) throw new Error("expected 7 preview rows, got " + preview.rows.length);
    if (!preview.rows[0].dup) throw new Error("existing EXAMPLE Alex Rivera should be flagged duplicate");
    if (preview.rows[1].name !== "Riley Chen" || preview.rows[1].dup) throw new Error("Riley Chen should be a new contact");
    if (preview.rows[2].phone.replace(/\D/g, "") !== "8015550188") throw new Error("phone not parsed");
    if (preview.rows[3].email !== "avery.quinn@example.com") throw new Error("email not parsed");
    if (preview.rows[4].note !== "from ExampleCorp") throw new Error("note not parsed");
    if (preview.rows[5].name !== "the Exampletons") throw new Error("household name not kept");
    if (!preview.rows[6].dup) throw new Error("repeated Riley Chen should be flagged");
    if (preview.saveLabel.indexOf("Save 5") === -1) throw new Error("save button should skip 2 duplicates, got " + preview.saveLabel);
    if (preview.overflow > 0) throw new Error("preview overflow " + preview.overflow);

    const saveTap = await tapHeight(page, "#import-save-btn");
    if (saveTap < 44) throw new Error("save tap height " + saveTap);
    await page.$eval(".import-preview-row.is-dup", (el) => el.scrollIntoView({ block: "center" }));
    await shot(page, "import_preview_duplicates_v2_iphone.png");
    await page.$eval('[data-import-idx="2"]', (el) => el.scrollIntoView({ block: "center" }));
    await shot(page, "import_preview_parsed_fields_v2_iphone.png");

    await page.click('[data-import-remove="5"]');
    await page.waitForFunction(() => document.querySelectorAll(".import-preview-row").length === 6);
    await page.$eval("#imp-note-1", (el) => { el.value = "EXAMPLE edited note"; el.dispatchEvent(new Event("change", { bubbles: true })); });
    await page.waitForFunction(() => {
      const input = document.querySelector("#imp-note-1");
      return input && input.value === "EXAMPLE edited note";
    });

    await page.click("#import-save-btn");
    await page.waitForFunction(() => !document.getElementById("import-contacts-form"), { timeout: 8000 });
    await page.waitForSelector("[data-open-contact]", { timeout: 5000 });

    const names = await page.$$eval(".contact-row-name", (els) => els.map((el) => el.textContent));
    for (const expected of ["Riley Chen", "Sam Taylor", "Avery Quinn", "Morgan Blake"]) {
      if (!names.includes(expected)) throw new Error("missing imported contact " + expected + " in " + names.join(", "));
    }
    if (names.includes("the Exampletons")) throw new Error("removed row should not have been saved");
    if (names.filter((n) => n === "Riley Chen").length !== 1) throw new Error("duplicate Riley should have been skipped");

    await shot(page, "import_saved_contacts_v2_iphone.png");

    if (consoleErrors.length) throw new Error("console errors: " + consoleErrors.join(" | "));
    console.log("import UI verification passed");
    console.log("  contacts:", names.join(" | "));
  } finally {
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error("import UI verification failed:", err && err.stack ? err.stack : err);
  process.exit(1);
});
