#!/usr/bin/env node
/* Unit tests for buildSmsHref. EXAMPLE numbers only (555-01xx). */
"use strict";
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const src = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8");
const start = src.indexOf("function normalizeSmsPhone");
const end = src.indexOf("async function copyToClipboard");
if (start < 0 || end < 0) throw new Error("helpers not found");
const ctx = {};
vm.createContext(ctx);
vm.runInContext(src.slice(start, end) + "\nthis.buildSmsHref = buildSmsHref; this.normalizeSmsPhone = normalizeSmsPhone; this.itemSmsPhone = itemSmsPhone;", ctx);
let fails = 0;
function eq(name, actual, expected) {
  const ok = actual === expected;
  if (!ok) fails++;
  console.log((ok ? "PASS " : "FAIL ") + name + (ok ? "" : "\n  got:      " + actual + "\n  expected: " + expected));
}
const body = "Merry Christmas!\nHope you & the kids are well — it's been a while 🙂";
const enc = encodeURIComponent(body);
eq("E.164 keeps literal +", ctx.buildSmsHref("+18015551234", "Hi"), "sms:+18015551234&body=Hi");
eq("formatted phone_raw fallback", ctx.buildSmsHref("(801) 555-1234", "Hi"), "sms:+18015551234&body=Hi");
eq("dashes", ctx.buildSmsHref("801-555-1234", "Hi"), "sms:+18015551234&body=Hi");
eq("dots", ctx.buildSmsHref("801.555.1234", "Hi"), "sms:+18015551234&body=Hi");
eq("11 digit leading 1", ctx.buildSmsHref("18015551234", "Hi"), "sms:+18015551234&body=Hi");
eq("+1 formatted", ctx.buildSmsHref("+1 (801) 555-1234", "Hi"), "sms:+18015551234&body=Hi");
eq("international keeps +", ctx.buildSmsHref("+44 20 7946 0958", "Hi"), "sms:+442079460958&body=Hi");
eq("multiline body encoded", ctx.buildSmsHref("+18015551234", body), "sms:+18015551234&body=" + enc);
const href = ctx.buildSmsHref("+18015551234", body);
eq("no %2B", href.includes("%2B"), false);
eq("no sms://", href.startsWith("sms://"), false);
eq("starts sms:+", href.startsWith("sms:+1"), true);
eq("apostrophe encoded", decodeURIComponent(href.split("&body=")[1]), body);
eq("blank phone", ctx.buildSmsHref("", "Hi"), "");
eq("fallback order e164 first", ctx.itemSmsPhone({ phone_e164: "+18015551234", phone_raw: "(801) 555-9999" }), "+18015551234");
eq("fallback to phone_raw", ctx.itemSmsPhone({ phone_e164: "", phone_raw: "(801) 555-1234" }), "(801) 555-1234");
eq("fallback to phone", ctx.itemSmsPhone({ phone_e164: "", phone: "8015551234", phone_raw: "" }), "8015551234");
eq("old broken regex is gone", src.includes("/[^d+]/g"), false);
console.log(fails ? fails + " failed" : "all passed");
process.exit(fails ? 1 : 0);
