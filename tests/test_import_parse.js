#!/usr/bin/env node
/* Line / vCard import parser tests. Synthetic names, phones, and emails only. */
"use strict";

const assert = require("assert");
const parse = require("../import-parse");

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log("  PASS:", name);
  } catch (err) {
    console.error("  FAIL:", name);
    console.error(err);
    process.exitCode = 1;
  }
}

console.log("=== Contact import parser tests ===");

test("names only: one contact per line", () => {
  const rows = parse.parseImportText("Alex Rivera\nJordan Lee\nCasey Morgan");
  assert.strictEqual(rows.length, 3);
  assert.deepStrictEqual(rows.map((r) => r.name), ["Alex Rivera", "Jordan Lee", "Casey Morgan"]);
  assert.ok(rows.every((r) => !r.phone && !r.email && !r.note));
});

test("blank lines are ignored", () => {
  const rows = parse.parseImportText("\nAlex Rivera\n\n  \nJordan Lee\n");
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].name, "Alex Rivera");
  assert.strictEqual(rows[1].name, "Jordan Lee");
});

test("name plus phone", () => {
  const rows = parse.parseImportText("Alex Rivera 801-555-0142\nJordan Lee, (801) 555-0143");
  assert.strictEqual(rows[0].name, "Alex Rivera");
  assert.strictEqual(rows[0].phone.replace(/\D/g, ""), "8015550142");
  assert.strictEqual(rows[1].name, "Jordan Lee");
  assert.strictEqual(rows[1].phone.replace(/\D/g, ""), "8015550143");
});

test("name plus email", () => {
  const rows = parse.parseImportText("Alex Rivera alex.rivera@example.com\nJordan Lee <jordan.lee@example.com>");
  assert.strictEqual(rows[0].name, "Alex Rivera");
  assert.strictEqual(rows[0].email, "alex.rivera@example.com");
  assert.strictEqual(rows[1].name, "Jordan Lee");
  assert.strictEqual(rows[1].email, "jordan.lee@example.com");
});

test("notes and context such as from Company", () => {
  const rows = parse.parseImportText(
    "Casey Morgan from ExampleCorp\n" +
    "Riley Chen — met at conference\n" +
    "Sam Taylor (college friend)\n" +
    "Avery Quinn, 801-555-0199, avery@example.com, hiking buddy"
  );
  assert.strictEqual(rows[0].name, "Casey Morgan");
  assert.strictEqual(rows[0].note, "from ExampleCorp");
  assert.strictEqual(rows[1].name, "Riley Chen");
  assert.strictEqual(rows[1].note, "met at conference");
  assert.strictEqual(rows[2].name, "Sam Taylor");
  assert.strictEqual(rows[2].note, "college friend");
  assert.strictEqual(rows[3].name, "Avery Quinn");
  assert.strictEqual(rows[3].phone.replace(/\D/g, ""), "8015550199");
  assert.strictEqual(rows[3].email, "avery@example.com");
  assert.strictEqual(rows[3].note, "hiking buddy");
});

test("household-style bare name stays intact", () => {
  const rows = parse.parseImportText("the Exampletons");
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(rows[0].name, "the Exampletons");
  assert.strictEqual(rows[0].note, "");
});

test("duplicates against existing contacts and within the paste", () => {
  const parsed = parse.parseImportText(
    "Alex Rivera\n" +
    "Jordan Lee 801-555-0143\n" +
    "casey.morgan@example.com Casey Extra\n" +
    "New Person\n" +
    "New Person"
  );
  const existing = [
    { contact_id: "P-001", name: "Alex Rivera", email: "", phone_e164: "" },
    { contact_id: "P-002", name: "Someone Else", email: "", phone_e164: "+18015550143" },
    { contact_id: "P-003", name: "Casey Morgan", email: "casey.morgan@example.com", phone_e164: "" }
  ];
  const flagged = parse.flagDuplicates(parsed, existing);
  assert.strictEqual(flagged[0].duplicate, true);
  assert.strictEqual(flagged[0].duplicate_reason, "name");
  assert.strictEqual(flagged[1].duplicate, true);
  assert.strictEqual(flagged[1].duplicate_reason, "phone");
  assert.strictEqual(flagged[2].duplicate, true);
  assert.strictEqual(flagged[2].duplicate_reason, "email");
  assert.strictEqual(flagged[3].duplicate, false);
  assert.strictEqual(flagged[4].duplicate, true);
  assert.strictEqual(flagged[4].duplicate_reason, "batch");
});

test("vCard paste extracts FN, TEL, EMAIL, NOTE, and ORG", () => {
  const vcf = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "FN:Alex Rivera",
    "N:Rivera;Alex;;;",
    "TEL;TYPE=CELL:+1-801-555-0142",
    "EMAIL:alex.rivera@example.com",
    "NOTE:college roommate",
    "END:VCARD",
    "BEGIN:VCARD",
    "VERSION:3.0",
    "N:Lee;Jordan;;;",
    "ORG:ExampleCorp",
    "END:VCARD"
  ].join("\n");
  const rows = parse.parseImportText(vcf);
  assert.strictEqual(rows.length, 2);
  assert.strictEqual(rows[0].name, "Alex Rivera");
  assert.strictEqual(rows[0].phone.replace(/\D/g, ""), "18015550142");
  assert.strictEqual(rows[0].email, "alex.rivera@example.com");
  assert.strictEqual(rows[0].note, "college roommate");
  assert.strictEqual(rows[0].source, "vcard");
  assert.strictEqual(rows[1].name, "Jordan Lee");
  assert.strictEqual(rows[1].note, "from ExampleCorp");
});

console.log("\nTotal parser tests passed: " + passed);
