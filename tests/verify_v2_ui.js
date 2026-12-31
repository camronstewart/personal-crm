#!/usr/bin/env node
/**
 * Headless browser verification for Personal CRM v2 UI.
 * Uses EXAMPLE placeholder data only — no real names, emails, phones, or snippets.
 *
 *   node tests/verify_v2_ui.js
 *
 * Requires puppeteer-core and a local Chrome/Chromium binary.
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const ROOT = path.resolve(__dirname, "..");
const PORT = Number(process.env.CRM_VERIFY_PORT || 4177);
const XSS_SNIPPET = 'EXAMPLE snippet <img src=x onerror="window.__xss=1"> & more';
const XSS_SUBJECT = 'EXAMPLE <script>window.__xss=1</script> subject';

function loadPuppeteer() {
  try {
    return require("puppeteer-core");
  } catch (_) {
    throw new Error("puppeteer-core is required. Install it in a temp dir and set NODE_PATH.");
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

function exampleTodayItems() {
  return [
    {
      queue_id: "Q-EX-AI",
      contact_id: "P-EX-1",
      name: "EXAMPLE Avery",
      first_name: "EXAMPLE",
      trigger_type: "overdue",
      badge: "Overdue",
      days_overdue: 4,
      channel: "iMessage",
      phone_e164: "+15555550100",
      email: "",
      draft_text: "EXAMPLE AI draft for Avery",
      draft_subject: "",
      draft_source: "ai_bot",
      status: "pending",
      context_note: "EXAMPLE context note",
      recent_context: [
        {
          channel: "iMessage",
          direction: "in",
          timestamp_iso: "2026-12-22T18:14:00-07:00",
          snippet: XSS_SNIPPET,
          subject: ""
        },
        {
          channel: "Gmail",
          direction: "out",
          timestamp_iso: "2026-12-18T09:00:00-07:00",
          snippet: "EXAMPLE outbound email snippet",
          subject: XSS_SUBJECT
        }
      ]
    },
    {
      queue_id: "Q-EX-MANUAL",
      contact_id: "P-EX-2",
      name: "EXAMPLE Blake",
      first_name: "EXAMPLE",
      trigger_type: "birthday",
      badge: "Birthday",
      days_overdue: 0,
      channel: "Gmail",
      phone_e164: "",
      email: "example.blake@example.com",
      draft_text: "EXAMPLE manually edited draft",
      draft_subject: "EXAMPLE subject",
      draft_source: "manual",
      status: "pending",
      context_note: "",
      recent_context: []
    },
    {
      queue_id: "Q-EX-TEMPLATE",
      contact_id: "P-EX-3",
      name: "EXAMPLE Casey",
      first_name: "EXAMPLE",
      trigger_type: "holiday",
      badge: "Holiday",
      days_overdue: 0,
      channel: "iMessage",
      phone_e164: "+15555550101",
      email: "",
      draft_text: "EXAMPLE warm template draft",
      draft_subject: "",
      draft_source: "template",
      status: "pending",
      context_note: ""
    }
  ];
}

function mockApiState() {
  return {
    items: exampleTodayItems(),
    contacts: [
      {
        contact_id: "P-EX-1",
        name: "EXAMPLE Avery",
        first_name: "EXAMPLE",
        phone_raw: "555-0100",
        phone_e164: "+15555550100",
        alt_phones_e164: "",
        email: "",
        alt_emails: "",
        preferred_channel: "iMessage",
        tier: "Inner Circle",
        cadence_days_override: "",
        birthday: "",
        spouse_kids: "",
        context_note: "EXAMPLE context note",
        holiday_override: "",
        muted: false,
        last_touched_at: "2026-12-01T10:00:00-07:00",
        days_since: 24,
        overdue: true
      }
    ]
  };
}

function jsonOk(data) {
  return { ok: true, data: data };
}

async function measureTap(page, selector) {
  return page.$eval(selector, (el) => {
    const r = el.getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
}

async function overflowPx(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    return Math.max(0, doc.scrollWidth - doc.clientWidth, document.body.scrollWidth - window.innerWidth);
  });
}

async function runViewport(browser, viewport, label) {
  const page = await browser.newPage();
  const consoleErrors = [];
  page.on("pageerror", (err) => consoleErrors.push(String(err && err.message ? err.message : err)));
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });

  const api = mockApiState();
  await page.setViewport(viewport);
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url.indexOf("script.google.com") !== -1 && req.method() === "POST") {
      let body = {};
      try { body = JSON.parse(req.postData() || "{}"); } catch (_) {}
      const action = body.action;
      let payload;
      if (action === "today.get") {
        payload = jsonOk({
          items: api.items,
          summary: { mac_sync_stale: false, last_mac_sync_at: "", last_gmail_sync_at: "", birthdays_next_7d: 1 }
        });
      } else if (action === "queue.reset_draft") {
        const item = api.items.find((it) => it.queue_id === body.queue_id);
        if (item) {
          item.draft_text = "EXAMPLE warm template draft restored";
          item.draft_subject = item.channel === "Gmail" ? "EXAMPLE restored subject" : "";
          item.draft_source = "template";
          payload = jsonOk({
            queue_id: item.queue_id,
            draft_text: item.draft_text,
            draft_subject: item.draft_subject,
            draft_source: "template"
          });
        } else {
          payload = { ok: false, error: { code: "NOT_FOUND", message: "EXAMPLE missing queue item" } };
        }
      } else if (action === "contacts.list") {
        payload = jsonOk({ contacts: api.contacts, count: api.contacts.length });
      } else if (action === "contact.get") {
        const contact = Object.assign({}, api.contacts[0], {
          recent_context: exampleTodayItems()[0].recent_context
        });
        payload = jsonOk({ contact: contact, recent_touches: [] });
      } else if (action === "queue.edit_draft") {
        const item = api.items.find((it) => it.queue_id === body.queue_id);
        if (item) {
          item.draft_text = body.draft_text;
          if (body.draft_subject !== undefined) item.draft_subject = body.draft_subject;
          item.draft_source = "manual";
        }
        payload = jsonOk({ queue_id: body.queue_id, draft_source: "manual" });
      } else {
        payload = jsonOk({});
      }
      req.respond({
        status: 200,
        contentType: "application/json",
        headers: { "Access-Control-Allow-Origin": "*" },
        body: JSON.stringify(payload)
      });
      return;
    }
    req.continue();
  });

  await page.goto("http://127.0.0.1:" + PORT + "/index.html", { waitUntil: "domcontentloaded" });
  await page.evaluate(() => {
    localStorage.setItem("crm_session_v1", JSON.stringify({
      token: "EXAMPLE_SESSION_TOKEN",
      device_id: "dev_example",
      label: "EXAMPLE device"
    }));
  });
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(".queue-card", { timeout: 8000 });

  const overflow = await overflowPx(page);
  if (overflow > 0) {
    throw new Error(label + ": horizontal overflow of " + overflow + "px");
  }

  const aiCard = await page.$('.queue-card[data-qid="Q-EX-AI"]');
  if (!aiCard) throw new Error(label + ": missing EXAMPLE AI card");

  const aiBadge = await page.$eval('.queue-card[data-qid="Q-EX-AI"]', (card) => {
    const badge = card.querySelector(".draft-source-badge.is-ai");
    return badge ? badge.textContent.trim() : "";
  });
  if (aiBadge !== "AI draft") throw new Error(label + ": AI draft badge missing");

  const editedBadge = await page.$eval('.queue-card[data-qid="Q-EX-MANUAL"]', (card) => {
    const badge = card.querySelector(".draft-source-badge.is-edited");
    return badge ? badge.textContent.trim() : "";
  });
  if (editedBadge !== "Edited") throw new Error(label + ": Edited badge missing");

  const templateBadgeCount = await page.$eval('.queue-card[data-qid="Q-EX-TEMPLATE"]', (card) => {
    return card.querySelectorAll(".draft-source-badge").length;
  });
  if (templateBadgeCount !== 0) throw new Error(label + ": template card should have no source badge");

  const templateResetCount = await page.$eval('.queue-card[data-qid="Q-EX-TEMPLATE"]', (card) => {
    return card.querySelectorAll('[data-action="reset-draft"]').length;
  });
  if (templateResetCount !== 0) throw new Error(label + ": template card should hide Reset to template");

  const caseyHasContext = await page.$eval('.queue-card[data-qid="Q-EX-TEMPLATE"]', (card) => {
    return Boolean(card.querySelector(".recent-context-toggle"));
  });
  if (caseyHasContext) throw new Error(label + ": missing recent_context should omit the strip");

  const toggleSel = '.queue-card[data-qid="Q-EX-AI"] .recent-context-toggle';
  const toggleBox = await measureTap(page, toggleSel);
  if (toggleBox.height < 44) throw new Error(label + ": context toggle height " + toggleBox.height);

  const collapsedHidden = await page.$eval('.queue-card[data-qid="Q-EX-AI"] [data-context-panel]', (el) => el.hasAttribute("hidden"));
  if (!collapsedHidden) throw new Error(label + ": context strip should start collapsed");

  await page.click(toggleSel);
  const expandedHidden = await page.$eval('.queue-card[data-qid="Q-EX-AI"] [data-context-panel]', (el) => el.hasAttribute("hidden"));
  if (expandedHidden) throw new Error(label + ": context strip did not expand");

  if (fs.existsSync("/opt/cursor/artifacts")) {
    await page.screenshot({
      path: "/opt/cursor/artifacts/crm-v2-" + label.replace(/[^a-z0-9]+/gi, "-").toLowerCase() + "-today.png",
      fullPage: true
    });
  }

  const xssSafe = await page.evaluate((snippet, subject) => {
    const card = document.querySelector('.queue-card[data-qid="Q-EX-AI"]');
    const html = card.innerHTML;
    const text = card.textContent;
    return {
      injectedImg: Boolean(card.querySelector("img")),
      injectedScript: Boolean(card.querySelector(".recent-context-panel script")),
      hasEscapedSnippet: text.indexOf(snippet) !== -1,
      hasEscapedSubject: text.indexOf(subject) !== -1,
      rawImgInHtml: html.indexOf("<img src=x") !== -1,
      xssFlag: window.__xss === 1
    };
  }, XSS_SNIPPET, XSS_SUBJECT);
  if (xssSafe.injectedImg || xssSafe.injectedScript || xssSafe.rawImgInHtml || xssSafe.xssFlag) {
    throw new Error(label + ": recent_context HTML was not escaped safely");
  }
  if (!xssSafe.hasEscapedSnippet || !xssSafe.hasEscapedSubject) {
    throw new Error(label + ": escaped snippet/subject text missing");
  }

  const resetSel = '.queue-card[data-qid="Q-EX-AI"] [data-action="reset-draft"]';
  const resetBox = await measureTap(page, resetSel);
  if (resetBox.height < 44) throw new Error(label + ": reset button height " + resetBox.height);

  const manualResetBox = await measureTap(page, '.queue-card[data-qid="Q-EX-MANUAL"] [data-action="reset-draft"]');
  if (manualResetBox.height < 44) throw new Error(label + ": manual reset button height " + manualResetBox.height);

  await page.$eval(resetSel, (el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
  await page.click(resetSel);
  await page.waitForFunction(() => {
    const card = document.querySelector('.queue-card[data-qid="Q-EX-AI"]');
    return card && !card.querySelector(".draft-source-badge.is-ai") && !card.querySelector('[data-action="reset-draft"]');
  }, { timeout: 5000 });

  const restoredText = await page.$eval('.queue-card[data-qid="Q-EX-AI"] textarea.draft-inline-input', (el) => el.value);
  if (restoredText.indexOf("EXAMPLE warm template draft restored") === -1) {
    throw new Error(label + ": reset did not update draft text in place");
  }

  const overflowAfter = await overflowPx(page);
  if (overflowAfter > 0) throw new Error(label + ": overflow after interactions: " + overflowAfter);

  // Contact detail strip
  await page.click('[data-nav="contacts"]');
  await page.waitForSelector("[data-open-contact]", { timeout: 5000 });
  await page.click('[data-open-contact="P-EX-1"]');
  await page.waitForSelector("#sheet-body .recent-context-toggle", { timeout: 5000 });
  const contactToggleBox = await measureTap(page, "#sheet-body .recent-context-toggle");
  if (contactToggleBox.height < 44) throw new Error(label + ": contact context toggle height " + contactToggleBox.height);
  await page.click("#sheet-body .recent-context-toggle");
  const contactExpanded = await page.$eval("#sheet-body [data-context-panel]", (el) => !el.hasAttribute("hidden"));
  if (!contactExpanded) throw new Error(label + ": contact detail context did not expand");

  const artifactsDir = "/opt/cursor/artifacts";
  const shotBase = "crm-v2-" + label.replace(/[^a-z0-9]+/gi, "-").toLowerCase();
  if (fs.existsSync(artifactsDir)) {
    await page.screenshot({ path: path.join(artifactsDir, shotBase + "-contact.png"), fullPage: true });
  }

  if (consoleErrors.length) {
    throw new Error(label + ": console errors: " + consoleErrors.join(" | "));
  }

  await page.close();
  return { label: label, overflow: overflow, consoleErrors: 0 };
}

async function main() {
  const puppeteer = loadPuppeteer();
  const server = await startStaticServer();
  const browser = await puppeteer.launch({
    executablePath: chromePath(),
    headless: "new",
    args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage"]
  });

  const results = [];
  try {
    results.push(await runViewport(browser, { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, "iphone-390"));
    results.push(await runViewport(browser, { width: 375, height: 812, deviceScaleFactor: 2, isMobile: true, hasTouch: true }, "iphone-375"));
    results.push(await runViewport(browser, { width: 1440, height: 900, deviceScaleFactor: 1 }, "desktop-1440"));
  } finally {
    await browser.close();
    server.close();
  }

  console.log("v2 UI verification passed:");
  for (const r of results) {
    console.log("  PASS:", r.label, "overflow=" + r.overflow, "consoleErrors=" + r.consoleErrors);
  }
}

main().catch((err) => {
  console.error("v2 UI verification failed:", err && err.stack ? err.stack : err);
  process.exit(1);
});
