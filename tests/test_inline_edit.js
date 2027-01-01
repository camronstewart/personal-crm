#!/usr/bin/env node
/* CB-17 verification: inline draft editing + cache self-healing. EXAMPLE demo data only (?demo=1).
   Usage: node tests/test_inline_edit.js [baseUrl]   (default: local static server) */
"use strict";
const http = require("http");
const fs = require("fs");
const path = require("path");
let puppeteer;
try {
  puppeteer = require("puppeteer-core");
} catch (_) {
  console.log("SKIP: puppeteer-core is not installed in this environment. Use tests/verify_v5_group_ui.js or tests/verify_v5_life_ui.js (playwright-core) instead.");
  process.exit(0);
}

const ROOT = path.resolve(__dirname, "..");
const MIME = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };

function serve() {
  return new Promise((resolve) => {
    const srv = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
      if (p.endsWith("/")) p += "index.html";
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end("nf"); }
      res.writeHead(200, { "Content-Type": MIME[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-cache" });
      res.end(fs.readFileSync(f));
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}

let fails = 0;
function check(name, ok, detail) {
  if (!ok) fails++;
  console.log((ok ? "PASS " : "FAIL ") + name + (ok || detail === undefined ? "" : "  -> " + JSON.stringify(detail)));
}

(async () => {
  let srv = null;
  let base = process.argv[2];
  if (!base) { srv = await serve(); base = "http://127.0.0.1:" + srv.address().port + "/"; }
  const browser = await puppeteer.launch({ executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", headless: "new", args: ["--no-sandbox"] });
  try {
    for (const vp of [{ width: 390, height: 844 }, { width: 375, height: 812 }]) {
      const page = await browser.newPage();
      const errors = [], failed = [];
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      page.on("pageerror", (e) => errors.push(String(e.message || e)));
      page.on("requestfailed", (r) => failed.push(r.url() + " " + (r.failure() && r.failure().errorText)));
      page.on("response", (r) => { if (r.status() >= 400) failed.push(r.url() + " " + r.status()); });
      await page.setViewport(vp);
      await page.goto(base + (base.includes("?") ? "&" : "?") + "demo=1", { waitUntil: "networkidle0" });
      await page.waitForSelector("textarea.draft-inline-input");
      const tag = vp.width + "x" + vp.height;

      const info = await page.evaluate(() => {
        const ta = document.querySelector('article[data-qid="Q-demo1"] textarea.draft-inline-input');
        const a = document.querySelector('article[data-qid="Q-demo1"] a[data-action="open-imessage"]');
        const cs = getComputedStyle(ta);
        return { font: parseFloat(cs.fontSize), h: ta.clientHeight, href: a && a.getAttribute("href"), editBtns: document.querySelectorAll('[data-action="start-edit"],[data-action="save-edit"]').length, scrollH: ta.scrollHeight };
      });
      check(tag + " inline textarea present, no Edit/Save buttons", info.editBtns === 0);
      check(tag + " textarea font-size >= 16px", info.font >= 16, info.font);
      check(tag + " initial sms href", /^sms:\+18015550101&body=Happy%20Birthday/.test(info.href || ""), info.href);

      const taSel = 'article[data-qid="Q-demo1"] textarea.draft-inline-input';
      await page.click(taSel);
      const before = await page.$eval(taSel, (el) => el.getBoundingClientRect().height);
      await page.type(taSel, "\nAdding a few extra lines to the draft.\nLine two of the addition.\nLine three of the addition.\nLine four.");
      const after = await page.evaluate((sel) => {
        const ta = document.querySelector(sel);
        const a = document.querySelector('article[data-qid="Q-demo1"] a[data-action="open-imessage"]');
        return { focused: document.activeElement === ta, href: a.getAttribute("href"), h: ta.getBoundingClientRect().height, val: ta.value, item: null };
      }, taSel);
      check(tag + " focus stays in textarea while typing", after.focused);
      check(tag + " href updates live without Save", after.href === "sms:+18015550101&body=" + encodeURIComponent(after.val) && after.href.includes("Line%20four"), after.href);
      check(tag + " textarea auto-grows", after.h > before + 20, { before, after: after.h });

      // background save after debounce: status pill Saved, badge Edited, no focus loss
      await new Promise((r) => setTimeout(r, 1400));
      const saved = await page.evaluate((sel) => {
        const card = document.querySelector('article[data-qid="Q-demo1"]');
        return { status: card.querySelector("[data-draft-status]").textContent, badge: card.querySelector("[data-draft-badge]").textContent, focused: document.activeElement === document.querySelector(sel), resetHidden: card.querySelector('[data-action="reset-draft"]').hidden };
      }, taSel);
      check(tag + " debounced save shows Saved", /Saved/.test(saved.status), saved);
      check(tag + " badge becomes Edited", saved.badge === "Edited", saved);
      check(tag + " reset button appears after edit", saved.resetHidden === false, saved);
      check(tag + " still focused after background save", saved.focused);

      const overflow = await page.evaluate(() => Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth));
      check(tag + " 0px horizontal overflow", overflow === 0, overflow);
      const nav = await page.evaluate(() => {
        const n = document.querySelector(".bottom-nav");
        const cs = getComputedStyle(n);
        const btns = Array.from(n.querySelectorAll(".nav-btn")).map((b) => Math.round(b.getBoundingClientRect().height));
        return { position: cs.position, display: cs.display, bottom: Math.round(window.innerHeight - n.getBoundingClientRect().bottom), minBtn: Math.min(...btns) };
      });
      check(tag + " bottom nav is a fixed bottom bar", nav.position === "fixed" && nav.display === "grid" && nav.bottom === 0, nav);
      check(tag + " bottom nav buttons >= 44px", nav.minBtn >= 44, nav);
      const modalStyled = await page.evaluate(() => getComputedStyle(document.getElementById("modal-root")).position);
      check(tag + " modal root styled (fixed)", modalStyled === "fixed", modalStyled);

      // Settings
      await page.click('[data-nav="settings"]');
      await page.waitForSelector("#refresh-app-btn");
      const st = await page.evaluate(() => {
        const b = document.getElementById("refresh-app-btn");
        const l = document.getElementById("build-label");
        const r = b.getBoundingClientRect();
        return { label: l && l.textContent, h: r.height, w: r.width, text: b.textContent, overflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth) };
      });
      check(tag + " Settings shows Build v4.4", st.label === "Build v4.4", st);
      check(tag + " Refresh app button >= 44px", st.h >= 44 && st.text === "Refresh app", st);
      check(tag + " settings 0px overflow", st.overflow === 0, st.overflow);
      check(tag + " 0 console/page errors", errors.length === 0, errors);
      check(tag + " 0 failed requests", failed.length === 0, failed);
      await page.close();
    }

    // Reset to template updates the inline textarea + sms href in place (mocked API, EXAMPLE data)
    {
      const page = await browser.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(String(e.message || e)));
      page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
      await page.setViewport({ width: 390, height: 844 });
      await page.evaluateOnNewDocument(() => {
        localStorage.setItem("crm_session_v1", JSON.stringify({ token: "EXAMPLE", device_id: "EXAMPLE" }));
      });
      await page.setRequestInterception(true);
      const calls = [];
      page.on("request", (req) => {
        if (req.url().includes("script.google.com") && req.method() === "POST") {
          let body = {};
          try { body = JSON.parse(req.postData() || "{}"); } catch (_) {}
          calls.push(body.action);
          let data = {};
          if (body.action === "today.get") data = { items: [{ queue_id: "Q-EX-AI", contact_id: "P-EX-1", name: "EXAMPLE Avery", channel: "iMessage", phone_e164: "+18015550101", draft_text: "EXAMPLE AI drafted note", draft_source: "ai_bot", status: "pending", trigger_type: "overdue", badge: "Overdue" }], summary: {} };
          else if (body.action === "queue.reset_draft") data = { queue_id: "Q-EX-AI", draft_text: "EXAMPLE warm template draft restored", draft_subject: "", draft_source: "template" };
          else if (body.action === "queue.edit_draft") data = { queue_id: "Q-EX-AI", draft_source: "manual" };
          req.respond({ status: 200, contentType: "application/json", headers: { "Access-Control-Allow-Origin": "*" }, body: JSON.stringify({ ok: true, data }) });
          return;
        }
        if (req.url().includes("script.google.com")) { req.respond({ status: 200, headers: { "Access-Control-Allow-Origin": "*" }, body: "{}" }); return; }
        req.continue();
      });
      await page.goto(base, { waitUntil: "networkidle0" });
      await page.waitForSelector("textarea.draft-inline-input");
      const sel = 'article[data-qid="Q-EX-AI"] textarea.draft-inline-input';
      await page.click(sel);
      await page.type(sel, " Edited by hand.");
      await new Promise((r) => setTimeout(r, 1300));
      check("reset: edit saved via queue.edit_draft", calls.includes("queue.edit_draft"), calls);
      await page.click('article[data-qid="Q-EX-AI"] [data-action="reset-draft"]');
      await page.waitForFunction((s) => document.querySelector(s).value.includes("warm template draft restored"), { timeout: 5000 }, sel);
      const r = await page.evaluate((s) => {
        const card = document.querySelector('article[data-qid="Q-EX-AI"]');
        return { val: document.querySelector(s).value, href: card.querySelector('a[data-action="open-imessage"]').getAttribute("href"), reset: Boolean(card.querySelector('[data-action="reset-draft"]')), badge: card.querySelector("[data-draft-badge]").textContent };
      }, sel);
      check("reset: textarea shows template", r.val === "EXAMPLE warm template draft restored", r);
      check("reset: sms href updated to template", r.href === "sms:+18015550101&body=" + encodeURIComponent(r.val), r);
      check("reset: reset button removed + badge cleared", !r.reset && r.badge === "", r);
      check("reset: 0 errors", errors.length === 0, errors);
      await page.close();
    }

    // Service worker: v7 cache installed, old caches purged
    const page = await browser.newPage();
    await page.goto(base + (base.includes("?") ? "&" : "?") + "demo=1", { waitUntil: "networkidle0" });
    await page.evaluate(async () => { await navigator.serviceWorker.ready; });
    await new Promise((r) => setTimeout(r, 800));
    const sw = await page.evaluate(async () => ({ keys: await caches.keys(), controlled: Boolean(navigator.serviceWorker.controller) }));
    check("sw cache is personal-crm-shell-v8 only", sw.keys.length === 1 && sw.keys[0] === "personal-crm-shell-v8", sw);
    await page.close();
  } finally {
    await browser.close();
    if (srv) srv.close();
  }
  console.log(fails ? fails + " failed" : "all passed");
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
