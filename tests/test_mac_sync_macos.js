#!/usr/bin/env node
/**
 * Personal CRM Stage 1 — Mac sync tests for the 0 MB built-in macOS implementation
 * (zsh + /usr/bin/sqlite3 + osascript JXA + curl). Replaces the old Python test_mac_sync.py.
 *
 * Runs the real crm_mac_sync.sh end-to-end against real SQLite fixtures (chat.db,
 * CallHistory.storedata, AddressBook-v22.abcddb) created with node:sqlite.
 * On this Linux box, JXA is emulated with Node (CRM_NODE_BIN) because osascript only
 * exists on macOS; curl is replaced by a mock that records argv, config perms and payloads.
 * Q-09 / Q-10 query the fixtures with the exact SQL text extracted from crm_mac_sync.sh.
 *
 *   node stage1/tests/test_mac_sync_macos.js
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync, spawn } = require("child_process");
const { DatabaseSync } = require("node:sqlite");

const STAGE1 = path.resolve(__dirname, "..");
const MAC = path.join(STAGE1, "mac");
const CORE = require(path.join(MAC, "crm_core.js"));
const SH = fs.readFileSync(path.join(MAC, "crm_mac_sync.sh"), "utf8");
const APPLE = 978307200;

let passed = 0, failed = 0;
const failures = [];
function check(cond, msg) {
  if (cond) { passed++; } else { failed++; failures.push(msg); console.log("    ASSERT FAIL: " + msg); }
}
function eq(a, b, msg) { check(JSON.stringify(a) === JSON.stringify(b), msg + " (got " + JSON.stringify(a) + ", want " + JSON.stringify(b) + ")"); }
function suite(name, fn) {
  const before = failed;
  try { fn(); } catch (e) { failed++; failures.push(name + ": " + (e && e.stack || e)); console.log("    EXCEPTION: " + (e && e.stack || e)); }
  console.log((failed === before ? "  PASS: " : "  FAIL: ") + name);
}

function which(bin) {
  for (const d of (process.env.PATH || "").split(":")) {
    const p = path.join(d, bin);
    if (fs.existsSync(p)) return p;
  }
  return null;
}
const ZSH = which("zsh");
const SQLITE = which("sqlite3");
const SHELL_BIN = ZSH || "/bin/bash";

function extractShellSql(varName) {
  const re = new RegExp("^" + varName + "='([\\s\\S]*?)'", "m");
  const m = SH.match(re);
  if (!m) throw new Error("SQL constant " + varName + " not found in crm_mac_sync.sh");
  return m[1];
}
function extractCallSql() {
  const m = SH.match(/SQL_CALLS="([\s\S]*?)"/);
  if (!m) throw new Error("SQL_CALLS not found");
  return m[1];
}
function normSql(s) { return s.replace(/\s+/g, " ").trim(); }

function sqliteJson(db, sql) {
  const out = execFileSync(SQLITE, ["-readonly", "-json", db, "PRAGMA query_only = ON; " + sql], { encoding: "utf8" });
  return out.trim() ? JSON.parse(out) : [];
}

const utc = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h, mi || 0) / 1000;

function makeChatDb(p) {
  const db = new DatabaseSync(p);
  db.exec(`
    CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, service TEXT);
    CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, style INTEGER);
    CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
    CREATE TABLE message (ROWID INTEGER PRIMARY KEY, date INTEGER, is_from_me INTEGER, service TEXT,
      handle_id INTEGER, item_type INTEGER, associated_message_type INTEGER, text TEXT, attributedBody BLOB, subject TEXT, guid TEXT);
    CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
    CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT);
  `);
  const ins = (sql, rows) => { const st = db.prepare(sql); for (const r of rows) st.run(...r); };
  ins("INSERT INTO handle VALUES (?,?,?)", [
    [1, "(801) 555-0142", "iMessage"], [2, "Alice@Example.COM", "iMessage"],
    [3, "+18015559999", "iMessage"], [4, "+44 20 7946 0958", "iMessage"]]);
  // 1 = 1:1 h1, 2 = group (style 43) h1+h3, 3 = 1:1 h2, 4 = 1:1 h3, 5 = 1:1 h4
  ins("INSERT INTO chat VALUES (?,?)", [[1, 45], [2, 43], [3, 45], [4, 45], [5, 45]]);
  ins("INSERT INTO chat_handle_join VALUES (?,?)", [[1, 1], [2, 1], [2, 3], [3, 2], [4, 3], [5, 4]]);
  const n18 = Math.round((utc(2026, 12, 18, 19) - APPLE) * 1e9);
  const n19 = Math.round((utc(2026, 12, 19, 19) - APPLE) * 1e9);
  const s17 = Math.round(utc(2026, 12, 17, 19) - APPLE);
  ins("INSERT INTO message VALUES (?,?,?,?,?,?,?,?,NULL,NULL,NULL)", [
    [1, n18, 1, "iMessage", 1, 0, 0, "PRIVATE BODY MUST NEVER BE READ"],
    [2, n19, 0, "iMessage", 1, 0, 0, "GROUP CHAT MUST BE IGNORED"],
    [3, n19, 0, "iMessage", 2, 0, 2001, "TAPBACK COUNTS"],
    [4, n19, 0, "iMessage", 2, 0, 3001, "REMOVED TAPBACK IGNORED"],
    [5, n19, 1, "iMessage", 1, 1, 0, "SYSTEM ROW IGNORED"],
    [6, n19, 1, "iMessage", 3, 0, 0, "NON-CURATED IGNORED"],
    [7, s17, 0, "SMS", 4, 0, 0, "LEGACY SECONDS UK"]]);
  ins("INSERT INTO chat_message_join VALUES (?,?)", [[1, 1], [2, 2], [3, 3], [3, 4], [1, 5], [4, 6], [5, 7]]);
  db.close();
}

function makeCallDb(p) {
  const db = new DatabaseSync(p);
  db.exec(`CREATE TABLE ZCALLRECORD (Z_PK INTEGER PRIMARY KEY, ZADDRESS BLOB, ZDATE REAL, ZDURATION REAL,
    ZORIGINATED INTEGER, ZANSWERED INTEGER, ZCALLTYPE INTEGER, ZSERVICE_PROVIDER TEXT, ZNAME TEXT, ZLOCATION TEXT);`);
  const t = utc(2026, 12, 19, 20) - APPLE;
  const st = db.prepare("INSERT INTO ZCALLRECORD VALUES (?,?,?,?,?,?,?,?,?,?)");
  const rows = [
    [1, Buffer.from("801.555.0142"), t, 125.5, 1, 0, 1, "com.apple.Telephony", "PRIVATE CALL NAME", "PRIVATE LOC"],
    [2, "1-801-555-0142", t + 60, 0.0, 0, 0, 1, "com.apple.Telephony", null, null],
    [3, "+18015550142", t + 120, 0.0, 1, 0, 1, "com.apple.Telephony", null, null],
    [4, "alice@example.com", t + 180, 300.0, 0, 1, 8, "com.apple.FaceTime", null, null],
    [5, "alice@example.com", t + 240, 45.0, 1, 1, 16, "com.apple.FaceTime", null, null],
    [6, "+18015550142", t + 300, 90.0, 1, 1, 1, "net.whatsapp.WhatsApp", null, null]];
  for (const r of rows) st.run(...r);
  db.close();
}

function makeAbDb(p, extra) {
  const db = new DatabaseSync(p);
  db.exec(`
    CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZFIRSTNAME TEXT, ZLASTNAME TEXT,
      ZORGANIZATION TEXT, ZBIRTHDAY REAL, ZUNIQUEID TEXT, ZLINKID TEXT);
    CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT);
    CREATE TABLE ZABCDEMAILADDRESS (ZOWNER INTEGER, ZADDRESSNORMALIZED TEXT);
    CREATE TABLE ZABCDRELATEDNAME (ZOWNER INTEGER, ZLABEL TEXT, ZNAME TEXT);
    CREATE TABLE ZABCDNOTE (ZOWNER INTEGER, ZTEXT TEXT);
  `);
  const b = utc(1604, 5, 14, 12) - APPLE;
  const st = db.prepare("INSERT INTO ZABCDRECORD VALUES (?,22,?,?,?,?,?,?)");
  [[1, "Mom", "Stewart", "", b, "UID-1", 10],
   [2, "Mom", "Stewart", "", null, "UID-1B", 10],
   [3, "", "", "Acme Corp", null, "UID-CO", null],
   [4, "NoContact", "Info", "", null, "UID-NO", null],
   [5, "Alice", "Jones", "TechCo", null, "UID-2", null]].forEach((r) => st.run(...r));
  db.prepare("INSERT INTO ZABCDPHONENUMBER VALUES (?,?)").run(1, "(801) 555-0142");
  db.prepare("INSERT INTO ZABCDPHONENUMBER VALUES (?,?)").run(2, "+18015550142");
  db.prepare("INSERT INTO ZABCDEMAILADDRESS VALUES (?,?)").run(1, "mom@example.com");
  db.prepare("INSERT INTO ZABCDEMAILADDRESS VALUES (?,?)").run(5, "alice@example.com");
  db.prepare("INSERT INTO ZABCDRELATEDNAME VALUES (?,?,?)").run(1, "_$!<Spouse>!$_", "Dad");
  db.prepare("INSERT INTO ZABCDNOTE VALUES (1, 'PRIVATE APPLE NOTE MUST NEVER BE READ')").run();
  for (let i = 0; i < (extra || 0); i++) {
    const pk = 100 + i;
    st.run(pk, "Friend" + i, "Test", "", null, "UID-X" + i, null);
    db.prepare("INSERT INTO ZABCDPHONENUMBER VALUES (?,?)").run(pk, "+1801555" + String(1000 + i).padStart(4, "0"));
  }
  db.close();
}

const LOOKUP = {
  ok: true,
  data: {
    last_mac_sync_at: "",
    contacts: [
      { contact_id: "P-001", phone_e164: "+18015550142", alt_phones_e164: "", email: "", alt_emails: "" },
      { contact_id: "P-002", phone_e164: "+18015550142", alt_phones_e164: "", email: "", alt_emails: "" },
      { contact_id: "P-003", phone_e164: "", alt_phones_e164: "", email: "alice@example.com", alt_emails: "" },
      { contact_id: "P-004", phone_e164: "+442079460958", alt_phones_e164: "", email: "", alt_emails: "" }
    ]
  }
};

const MOCK_CURL = `#!/bin/bash
cfg=""; out=""; prev=""
for a in "$@"; do
  case "$prev" in -K) cfg="$a";; -o) out="$a";; esac
  prev="$a"
done
payload=$(sed -n 's/^data-binary = "@\\(.*\\)"$/\\1/p' "$cfg")
node -e '
const fs=require("fs");
const [log, argv, cfg, payload] = process.argv.slice(1);
const mode = (p) => { try { return (fs.statSync(p).mode & 0o777).toString(8); } catch (e) { return "?"; } };
const dir = (p) => p.replace(/\\/[^\\/]*$/, "");
fs.appendFileSync(log, JSON.stringify({ argv, cfg, cfgMode: mode(cfg), cfgDir: dir(cfg), cfgDirMode: mode(dir(cfg)),
  cfgText: fs.readFileSync(cfg, "utf8"), payloadMode: mode(payload), body: JSON.parse(fs.readFileSync(payload, "utf8")) }) + "\\n");
' "$MOCK_LOG" "$*" "$cfg" "$payload"
action=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).action)' "$payload")
if [ "$action" = "sync.lookup" ]; then cat "$MOCK_LOOKUP" > "$out"; else echo '{"ok":true,"data":{"received":0}}' > "$out"; fi
printf '200'
`;

const SQLITE_WRAP = `#!/bin/bash
{ printf 'ARGS:'; for a in "$@"; do printf ' [%s]' "$a"; done; printf '\\n'; } >> "$SQLITE_LOG"
db=""
for a in "$@"; do case "$a" in -*) ;; *) db="$a"; break;; esac; done
printf 'DBMODE: %s DIRMODE: %s\\n' "$(stat -c %a "$db" 2>/dev/null)" "$(stat -c %a "$(dirname "$db")" 2>/dev/null)" >> "$SQLITE_LOG"
exec "\${SQLITE_REAL}" "$@"
`;

function sandbox(opts) {
  opts = opts || {};
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "crmtest_"));
  const home = path.join(root, "home");
  const msgDir = path.join(home, "Library", "Messages");
  const callDir = path.join(home, "Library", "Application Support", "CallHistoryDB");
  const abRoot = path.join(home, "Library", "Application Support", "AddressBook");
  for (const d of [msgDir, callDir, abRoot, path.join(root, "tmp"), path.join(root, "bin"), path.join(home, "PersonalCRM")]) fs.mkdirSync(d, { recursive: true });
  makeChatDb(path.join(msgDir, "chat.db"));
  makeCallDb(path.join(callDir, "CallHistory.storedata"));
  makeAbDb(path.join(abRoot, "AddressBook-v22.abcddb"), opts.extraContacts === undefined ? 120 : opts.extraContacts);
  const cfg = path.join(home, "PersonalCRM", "config.json");
  fs.writeFileSync(cfg, JSON.stringify({
    web_app_url: "https://example.invalid/exec", sync_key: "SECRETKEY123",
    chat_db: "~/Library/Messages/chat.db",
    call_db: "~/Library/Application Support/CallHistoryDB/CallHistory.storedata",
    addressbook_root: "~/Library/Application Support/AddressBook",
    log_dir: "~/PersonalCRM/logs"
  }, null, 2));
  fs.chmodSync(cfg, 0o600);
  fs.writeFileSync(path.join(root, "lookup.json"), JSON.stringify(opts.lookup || LOOKUP));
  fs.writeFileSync(path.join(root, "bin", "mockcurl"), MOCK_CURL, { mode: 0o755 });
  fs.writeFileSync(path.join(root, "bin", "sqlite3wrap"), SQLITE_WRAP, { mode: 0o755 });
  return {
    root, home, cfg,
    msgDir, chat: path.join(msgDir, "chat.db"),
    appSupport: path.join(home, "Library", "Application Support"),
    call: path.join(callDir, "CallHistory.storedata"),
    abRoot, ab: path.join(abRoot, "AddressBook-v22.abcddb"),
    tmp: path.join(root, "tmp"),
    curlLog: path.join(root, "curl.jsonl"),
    sqliteLog: path.join(root, "sqlite.log"),
    log: path.join(home, "PersonalCRM", "logs", "sync.log")
  };
}

function runMac(sb, args, extraEnv) {
  const env = Object.assign({}, process.env, {
    HOME: sb.home,
    CRM_NODE_BIN: process.execPath,
    CRM_TMP_ROOT: sb.tmp,
    CRM_CURL_BIN: path.join(sb.root, "bin", "mockcurl"),
    CRM_SQLITE3_BIN: path.join(sb.root, "bin", "sqlite3wrap"),
    SQLITE_REAL: SQLITE,
    SQLITE_LOG: sb.sqliteLog,
    MOCK_LOG: sb.curlLog,
    MOCK_LOOKUP: path.join(sb.root, "lookup.json")
  }, extraEnv || {});
  const r = spawnSync(SHELL_BIN, [path.join(MAC, "crm_mac_sync.sh")].concat(args, ["--config", sb.cfg]), { env, encoding: "utf8" });
  return { code: r.status, stdout: r.stdout || "", stderr: r.stderr || "" };
}
function curlCalls(sb) {
  if (!fs.existsSync(sb.curlLog)) return [];
  return fs.readFileSync(sb.curlLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
}
function tmpEntries(sb) { return fs.readdirSync(sb.tmp).filter((n) => n.startsWith("crm_")); }
function cleanup(sb) {
  spawnSync("chmod", ["-R", "u+rwx", sb.root]);
  fs.rmSync(sb.root, { recursive: true, force: true });
}
function snapshot(paths) {
  return paths.map((p) => { try { const s = fs.statSync(p); return [s.mtimeMs, s.size, s.mode]; } catch (e) { return null; } });
}

// ---------------------------------------------------------------------------
console.log("=== Personal CRM Stage 1 Mac Sync Tests (0 MB built-in macOS: zsh + sqlite3 + JXA + curl) ===");
console.log("  shell=" + SHELL_BIN + (ZSH ? " (zsh)" : " (bash fallback)") + " sqlite3=" + SQLITE + " node=" + process.version);

suite("Syntax: zsh -n on crm_mac_sync.sh and Sync Personal CRM.command; node --check on JS; LaunchAgent Sun/Wed 09:00", () => {
  for (const f of ["crm_mac_sync.sh", "Sync Personal CRM.command"]) {
    if (ZSH) eq(spawnSync(ZSH, ["-n", path.join(MAC, f)]).status, 0, "zsh -n " + f);
    eq(spawnSync("/bin/bash", ["-n", path.join(MAC, f)]).status, 0, "bash -n " + f);
  }
  for (const f of ["crm_core.js", "crm_jxa.js"]) eq(spawnSync(process.execPath, ["--check", path.join(MAC, f)]).status, 0, "node --check " + f);
  check(SH.startsWith("#!/bin/zsh"), "crm_mac_sync.sh uses /bin/zsh");
  const plist = fs.readFileSync(path.join(MAC, "com.camron.personalcrm.sync.plist"), "utf8");
  check(/<string>\/bin\/zsh<\/string>/.test(plist), "LaunchAgent runs /bin/zsh");
  check(/<key>Weekday<\/key>\s*<integer>0<\/integer>/.test(plist) && /<key>Weekday<\/key>\s*<integer>3<\/integer>/.test(plist), "LaunchAgent Sun(0) & Wed(3)");
  check((plist.match(/<key>Hour<\/key>\s*<integer>9<\/integer>/g) || []).length === 2, "LaunchAgent 09:00 both days");
  const cmd = fs.readFileSync(path.join(MAC, "Sync Personal CRM.command"), "utf8");
  check(!/python/i.test(SH + plist + cmd), "no python dependency");
  check(fs.readdirSync(MAC).every((f) => !f.endsWith(".py")), "no .py files left in stage1/mac");
});

suite("Q-03: SQL privacy — zero body/subject/attachment/call-name/location/note columns; zero send calls", () => {
  const sqls = {
    messages: extractShellSql("SQL_MESSAGES_1TO1"),
    abRecords: extractShellSql("SQL_AB_RECORDS"),
    abPhones: extractShellSql("SQL_AB_PHONES"),
    abEmails: extractShellSql("SQL_AB_EMAILS"),
    abRelated: extractShellSql("SQL_AB_RELATED")
  };
  const callsM = SH.match(/SQL_CALLS(?:_SL)?="[\s\S]*?"/g) || [];
  eq(callsM.length, 2, "two call SQL strings (sync + shortlist) found");
  const callSqls = callsM.map((s) => s.replace(/^SQL_CALLS(?:_SL)?="/, "").replace(/"$/, ""));
  const forbidden = ["text", "attributedbody", "subject", "payload_data", "attachment", "zname", "zlocation"];
  // ZNAME/ZLOCATION are the forbidden *call* columns (design 5.3); ZABCDRELATEDNAME.ZNAME is the
  // related person's name, which design section 8 explicitly allows for spouse/children labels.
  const msgForbidden = ["text", "attributedbody", "subject", "payload_data", "attachment"];
  const groups = [["messages", sqls.messages, forbidden]].concat(callSqls.map((s, i) => ["calls" + i, s, forbidden]),
    ["abRecords", "abPhones", "abEmails", "abRelated"].map((k) => [k, sqls[k], msgForbidden.concat(["zlocation", "note"])]));
  for (const [k, sql, cols] of groups) {
    for (const col of cols) check(!sql.toLowerCase().includes(col), "forbidden column " + col + " in " + k);
    check(/^\s*SELECT\b/i.test(sql) && !/\b(INSERT|UPDATE|DELETE|DROP|ALTER|REPLACE)\b/i.test(sql), k + " SQL is SELECT-only");
  }
  for (const k of ["abRecords", "abPhones", "abEmails", "abRelated"]) check(!sqls[k].toLowerCase().includes("zabcdnote"), "ZABCDNOTE in " + k);
  eq(normSql(CORE.SQL.MESSAGES_1TO1), normSql(sqls.messages), "crm_core MESSAGES_1TO1 == shell");
  eq(normSql(CORE.SQL.AB_RECORDS), normSql(sqls.abRecords), "crm_core AB_RECORDS == shell");
  eq(normSql(CORE.SQL.AB_PHONES), normSql(sqls.abPhones), "crm_core AB_PHONES == shell");
  eq(normSql(CORE.SQL.AB_EMAILS), normSql(sqls.abEmails), "crm_core AB_EMAILS == shell");
  eq(normSql(CORE.SQL.AB_RELATED), normSql(sqls.abRelated), "crm_core AB_RELATED == shell");
  eq(normSql(CORE.buildCallsSql(123)), normSql(callSqls[0].replace("$" + "{SINCE_APPLE_S}", "123")), "crm_core CALLS == shell");
  check(/hex\(ZADDRESS\)/.test(callSqls[0]) && /hex\(ZADDRESS\)/.test(callSqls[1]), "calls SQL decodes BLOB via hex()");
  const files = fs.readdirSync(MAC).filter((f) => /\.(sh|js|plist|command)$/.test(f));
  for (const f of files) {
    const txt = fs.readFileSync(path.join(MAC, f), "utf8");
    const code = txt.split("\n").filter((l) => !/^\s*#/.test(l) && !/^\s*(\/\/|\*)/.test(l)).join("\n").toLowerCase();
    // v2 bounded 1:1 snippet extraction allows m.text / m.attributedBody strictly inside SQL_MESSAGES_CONTEXT_1TO1;
    // still forbid payload_data, zabcdnote, attachment everywhere.
    for (const col of ["payload_data", "zabcdnote", "attachment"]) {
      check(!code.includes(col), f + " references " + col);
    }
    check(!/\b(sendemail|mailapp|gmailapp\.send|\.send\(|sendmessage)\b/i.test(code), f + " contains a send call");
  }
});

suite("Q-06: safe copy — read-only temp copy + -wal/-shm, 0700 dir, query_only, unchanged source mtime, cleanup on success/error/SIGTERM, stale cleanup", () => {
  const sb = sandbox();
  let w = null;
  try {
    w = new DatabaseSync(sb.chat);
    w.exec("PRAGMA journal_mode=WAL;");
    const n = Math.round((utc(2026, 12, 19, 21) - APPLE) * 1e9);
    w.prepare("INSERT INTO message VALUES (9,?,0,'iMessage',2,0,0,'WAL ROW BODY',NULL,NULL,NULL)").run(n);
    w.prepare("INSERT INTO chat_message_join VALUES (3,9)").run();
    check(fs.existsSync(sb.chat + "-wal"), "fixture has -wal sidecar");
    const srcs = [sb.chat, sb.chat + "-wal", sb.chat + "-shm", sb.call, sb.ab].filter((p) => fs.existsSync(p));
    const before = snapshot(srcs);

    const stale = path.join(sb.tmp, "crm_stale1"); fs.mkdirSync(stale);
    const old = new Date(Date.now() - 2 * 3600 * 1000); fs.utimesSync(stale, old, old);
    const fresh = path.join(sb.tmp, "crm_fresh1"); fs.mkdirSync(fresh);

    const r = runMac(sb, ["sync", "--dry-run", "--days", "3650"]);
    eq(r.code, 0, "dry-run sync exit 0: " + r.stderr);
    check(/touches=8/.test(r.stdout), "dry-run summary touches=8: " + r.stdout.trim());
    eq(snapshot(srcs), before, "source DB/WAL/SHM mtime+size+mode unchanged after run");
    check(!fs.existsSync(stale), "stale crm_* temp dir (>60 min) cleaned");
    check(fs.existsSync(fresh), "fresh crm_* temp dir left alone");
    fs.rmSync(fresh, { recursive: true });
    eq(tmpEntries(sb), [], "temp dir removed after success");

    const sq = fs.readFileSync(sb.sqliteLog, "utf8");
    const dbs = (sq.match(/\[([^\]]+\.(?:db|storedata|abcddb))\]/g) || []).map((s) => s.slice(1, -1));
    check(dbs.length >= 2, "sqlite3 invoked on copies");
    for (const d of dbs) check(d.startsWith(sb.tmp + "/crm_"), "sqlite3 opened a temp copy, not the live DB: " + d);
    check(/\[-readonly\]/.test(sq), "sqlite3 opened with -readonly");
    check(/PRAGMA query_only = ON/.test(sq), "PRAGMA query_only = ON issued");
    check(/DIRMODE: 700/.test(sq), "DB copies live in 0700 dir");
    w.close(); w = null;

    // Forced error (corrupt chat.db) -> exit 1, temp cleaned
    fs.rmSync(sb.chat + "-wal", { force: true }); fs.rmSync(sb.chat + "-shm", { force: true });
    const good = fs.readFileSync(sb.chat);
    fs.writeFileSync(sb.chat, "not a database");
    const e = runMac(sb, ["sync", "--days", "3650"]);
    eq(e.code, 1, "corrupt DB -> exit 1");
    eq(tmpEntries(sb), [], "temp dir removed after error");
    check(curlCalls(sb).some((c) => c.body.action === "sync.report" && c.body.code === "SQLITE_ERROR"), "SQLITE_ERROR reported via sync.report");
    fs.writeFileSync(sb.chat, good);

    // SIGTERM mid-run -> trap cleanup
    const slow = path.join(sb.root, "bin", "slowsqlite");
    fs.writeFileSync(slow, "#!/bin/bash\nsleep 5\nexec \"" + SQLITE + "\" \"$@\"\n", { mode: 0o755 });
    const env = Object.assign({}, process.env, { HOME: sb.home, CRM_NODE_BIN: process.execPath, CRM_TMP_ROOT: sb.tmp,
      CRM_CURL_BIN: path.join(sb.root, "bin", "mockcurl"), CRM_SQLITE3_BIN: slow, MOCK_LOG: sb.curlLog, MOCK_LOOKUP: path.join(sb.root, "lookup.json") });
    const child = spawn(SHELL_BIN, [path.join(MAC, "crm_mac_sync.sh"), "shortlist", "--dry-run", "--config", sb.cfg], { env, stdio: "ignore" });
    const t0 = Date.now();
    while (tmpEntries(sb).length === 0 && Date.now() - t0 < 5000) execFileSync("sleep", ["0.1"]);
    check(tmpEntries(sb).length === 1, "temp dir exists mid-run");
    if (tmpEntries(sb).length) eq((fs.statSync(path.join(sb.tmp, tmpEntries(sb)[0])).mode & 0o777).toString(8), "700", "working temp dir mode 0700");
    child.kill("SIGTERM");
    execFileSync("sleep", ["1"]);
    eq(tmpEntries(sb), [], "temp dir removed after SIGTERM");
    try { child.kill("SIGKILL"); } catch (e2) {}
    execFileSync("sleep", ["5"]);
    eq(tmpEntries(sb), [], "no temp dir reappears after the slowed child finishes");
  } finally { if (w) w.close(); cleanup(sb); }
});

suite("Q-07/Q-08: Apple epoch conversion, legacy seconds, 0/NULL skip, MT + Nov 1 2026 DST fallback, spring-forward, MT day boundary", () => {
  eq(CORE.mtIso(CORE.appleMessageDateToDate(757382400000000000)), "2024-12-31T17:00:00-07:00", "golden ns");
  eq(CORE.mtIso(CORE.appleMessageDateToDate(757382400)), "2024-12-31T17:00:00-07:00", "legacy seconds");
  eq(CORE.appleMessageDateToDate(0), null, "message 0 skipped");
  eq(CORE.appleMessageDateToDate(null), null, "message NULL skipped");
  eq(CORE.appleCallDateToDate(0), null, "call 0 skipped");
  eq(CORE.appleCallDateToDate(null), null, "call NULL skipped");
  const z1 = utc(2026, 11, 1, 7, 30) - APPLE, z2 = utc(2026, 11, 1, 8, 30) - APPLE;
  eq(CORE.mtIso(CORE.appleCallDateToDate(z1 + 0.75)), "2026-11-01T01:30:00-06:00", "DST fallback 07:30 UTC = 01:30 MDT (fractional ZDATE)");
  eq(CORE.mtIso(CORE.appleCallDateToDate(z2)), "2026-11-01T01:30:00-07:00", "DST fallback 08:30 UTC = 01:30 MST");
  eq(CORE.mtIso(CORE.appleCallDateToDate(utc(2026, 3, 8, 8, 30) - APPLE)), "2026-03-08T01:30:00-07:00", "spring-forward before");
  eq(CORE.mtIso(CORE.appleCallDateToDate(utc(2026, 3, 8, 9, 30) - APPLE)), "2026-03-08T03:30:00-06:00", "spring-forward after");
  const late = CORE.appleMessageDateToDate((utc(2026, 12, 19, 6, 30) - APPLE) * 1e9);
  const early = CORE.appleMessageDateToDate((utc(2026, 12, 19, 7, 30) - APPLE) * 1e9);
  eq(CORE.mtDateStr(late), "2026-12-18", "23:30 MT stays on Dec 18");
  eq(CORE.mtDateStr(early), "2026-12-19", "00:30 MT is Dec 19");
  eq(CORE.daysBetweenMtDates(new Date(Date.UTC(2026, 11, 20, 19)), late), 2, "days_since uses MT dates");
});

suite("Q-09: 1:1 & tapback filtering with exact SQL from crm_mac_sync.sh on real SQLite chat.db fixture", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crmq09_"));
  try {
    const db = path.join(dir, "chat.db");
    makeChatDb(db);
    const rows = sqliteJson(db, extractShellSql("SQL_MESSAGES_1TO1"));
    eq(rows.map((r) => r.id).sort(), ["(801) 555-0142", "+18015559999", "+44 20 7946 0958", "Alice@Example.COM"].sort(), "SQL returns rows 1,3,6,7 only");
    check(rows.every((r) => Object.keys(r).sort().join() === "associated_message_type,date,id,is_from_me,service"), "only timestamp/handle/metadata columns returned");
    check(!/PRIVATE|IGNORED|TAPBACK|BODY/.test(JSON.stringify(rows)), "no body text in query output");
    check(rows.some((r) => r.associated_message_type === 2001), "tapback (2001) counts (design v1.1 section 5.3 / Q-09)");
    check(!rows.some((r) => r.associated_message_type === 3001), "removed reaction (3001) excluded");
    const matcher = CORE.buildContactMatcher(LOOKUP.data.contacts);
    const res = CORE.processMessageRows(rows, matcher, new Date(Date.UTC(2026, 11, 1)));
    eq(res.touches.map((t) => t.contact_id).sort(), ["P-001", "P-002", "P-003", "P-004"], "group/system/removed/non-curated excluded; shared number logs both");
    eq(res.sharedHits, 1, "shared number counted once");
    const uk = res.touches.find((t) => t.contact_id === "P-004");
    eq(uk.touched_at, "2026-12-17T12:00:00-07:00", "legacy seconds UK row converted to MT");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

suite("Q-10: Telephony/FaceTime ZDURATION > 0 & BLOB hex decoding with exact SQL from crm_mac_sync.sh on real SQLite CallHistory fixture", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crmq10_"));
  try {
    const db = path.join(dir, "CallHistory.storedata");
    makeCallDb(db);
    const sql = extractCallSql().replace("$" + "{SINCE_APPLE_S}", "0");
    const rows = sqliteJson(db, sql);
    eq(rows.length, 6, "call SQL returns all 6 fixture rows (filtering happens in JS)");
    check(rows.every((r) => !("ZNAME" in r) && !("ZLOCATION" in r)), "no ZNAME/ZLOCATION columns");
    eq(CORE.decodeHexUtf8(rows[0].ZADDRESS_HEX), "801.555.0142", "BLOB address decoded from hex");
    eq(CORE.decodeHexUtf8(rows[1].ZADDRESS_HEX), "1-801-555-0142", "TEXT address decoded from hex");
    const matcher = CORE.buildContactMatcher(LOOKUP.data.contacts);
    const res = CORE.processCallRows(rows, matcher, new Date(Date.UTC(2026, 11, 1)));
    const set = res.touches.map((t) => t.contact_id + ":" + t.channel + ":" + t.direction).sort();
    eq(set, ["P-001:phone:out", "P-002:phone:out", "P-003:facetime_audio:out", "P-003:facetime_video:in"], "missed/unanswered/WhatsApp ignored; FT video/audio mapped");
    eq(res.sharedHits, 1, "shared number call logs both contacts");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

suite("Q-11/Q-12: normalization & shared-number matching; curated-only end-to-end push payload; curl key privacy", () => {
  for (const raw of ["(801) 555-0142", "801.555.0142", "1-801-555-0142", "+1 801 555 0142"]) eq(CORE.normalizePhoneE164(raw), "+18015550142", "normalize " + raw);
  eq(CORE.normalizePhoneE164("+44 20 7946 0958"), "+442079460958", "UK +");
  eq(CORE.normalizePhoneE164("011 44 20 7946 0958"), "+442079460958", "011 international prefix");
  eq(CORE.normalizePhoneE164("55512"), "", "short code ignored");
  eq(CORE.normalizePhoneE164("44 20 7946 0958"), "", "non-US without + not coerced");
  eq(CORE.normalizeEmail("  Alice@Example.COM "), "alice@example.com", "email lowercased");
  const m = CORE.buildContactMatcher(LOOKUP.data.contacts.concat([
    { contact_id: "P-005", phone_e164: "", alt_phones_e164: "+18015557777", email: "", alt_emails: "alt@example.com" }]));
  const ids = (h) => Array.from(CORE.matchHandle(h, m)).sort();
  eq(ids("8015550142"), ["P-001", "P-002"], "US last-10 fallback + shared number");
  eq(ids("+44 20 7946 0958"), ["P-004"], "UK full E.164 match");
  eq(ids("020 7946 0958"), [], "non-US never matched by last-10");
  eq(ids("ALICE@example.com"), ["P-003"], "email case-insensitive");
  eq(ids("(801) 555-7777"), ["P-005"], "alt_phones_e164 matches");
  eq(ids("ALT@example.com"), ["P-005"], "alt_emails matches");
  eq(ids("+18015559999"), [], "non-curated handle no match");
  eq(ids("12345"), [], "short code no match");

  const sb = sandbox();
  try {
    const r = runMac(sb, ["sync", "--days", "3650"]);
    eq(r.code, 0, "live sync exit 0: " + r.stderr);
    const calls = curlCalls(sb);
    const push = calls.find((c) => c.body.action === "sync.push_touches");
    check(!!push, "push_touches sent");
    if (push) {
      const t = push.body.touches;
      eq(t.length, 8, "8 reduced touches");
      check(t.every((x) => ["P-001", "P-002", "P-003", "P-004"].includes(x.contact_id)), "Q-12 only curated contacts pushed");
      check(t.every((x) => Object.keys(x).sort().join() === "channel,contact_id,dedupe_key,direction,touched_at"), "payload rows have only id/time/channel/direction/dedupe");
      const touchBlob = JSON.stringify(push.body);
      for (const s of ["PRIVATE", "IGNORED", "TAPBACK", "5559999"]) check(!touchBlob.includes(s), "no body/non-curated data in push_touches: " + s);
      const pushCtx = calls.find((c) => c.body.action === "sync.push_context");
      check(!!pushCtx, "push_context sent");
      if (pushCtx) {
        const ctxBlob = JSON.stringify(pushCtx.body);
        for (const s of ["IGNORED", "TAPBACK", "5559999"]) check(!ctxBlob.includes(s), "no group/tapback/non-curated data in push_context: " + s);
        check(pushCtx.body.items.every((x) => ["P-001", "P-002", "P-003", "P-004"].includes(x.contact_id)), "push_context only curated contacts");
      }
      check(t.some((x) => x.contact_id === "P-001") && t.some((x) => x.contact_id === "P-002"), "shared number logs both");
      const chans = new Set(t.map((x) => x.channel));
      check(chans.has("imessage") && chans.has("phone") && chans.has("facetime_video") && chans.has("facetime_audio"), "all channels present");
    }
    check(calls.length >= 2, "lookup + push calls recorded");
    for (const c of calls) {
      check(!c.argv.includes("SECRETKEY123"), "sync key never on curl CLI");
      eq(c.cfgMode, "600", "curl config mode 0600");
      eq(c.cfgDirMode, "700", "curl config inside 0700 temp dir");
      check(c.cfg.startsWith(sb.tmp + "/crm_"), "curl config inside temp work dir");
      check(/^location$/m.test(c.cfgText), "curl config follows redirects (location)");
      check(!/-X POST|--request/.test(c.argv + c.cfgText), "no -X POST (would break 302 redirect)");
      eq(c.payloadMode, "600", "payload file mode 0600");
    }
    check(!fs.readFileSync(sb.log, "utf8").includes("SECRETKEY123"), "sync key not in log");
    check(!/SECRETKEY123/.test(r.stdout + r.stderr), "sync key not printed");
    const n = curlCalls(sb).length;
    const d = runMac(sb, ["sync", "--dry-run", "--days", "3650"]);
    eq(d.code, 0, "dry-run exit 0");
    check(!curlCalls(sb).slice(n).some((c) => c.body.action === "sync.push_touches"), "dry-run sends no push_touches");
    eq(tmpEntries(sb), [], "temp cleaned");
  } finally { cleanup(sb); }
});

suite("Q-19: AddressBook merge / 1604 sentinel birthday / top-100 cap (end-to-end shortlist --push) + exit 2 on unreadable DB (FDA missing)", () => {
  const sb = sandbox();
  try {
    const d = runMac(sb, ["shortlist", "--dry-run"]);
    eq(d.code, 0, "shortlist --dry-run exit 0: " + d.stderr);
    check(/candidates=100/.test(d.stdout), "dry-run candidates=100: " + d.stdout.trim());
    eq(curlCalls(sb).length, 0, "shortlist dry-run makes no network calls");
    const p = runMac(sb, ["shortlist", "--push"]);
    eq(p.code, 0, "shortlist --push exit 0: " + p.stderr);
    const push = curlCalls(sb).find((c) => c.body.action === "shortlist.push");
    check(!!push, "shortlist.push sent");
    if (push) {
      const c = push.body.candidates;
      eq(c.length, 100, "top-100 cap");
      const names = c.map((x) => x.name);
      check(!names.includes("Acme Corp"), "company-only card dropped");
      check(!names.includes("NoContact Info"), "card without phone/email dropped");
      eq(names.filter((n) => n === "Mom Stewart").length, 1, "linked cards (ZPERSONLINK) merged into one");
      eq(c[0].name, "Mom Stewart", "highest score first");
      eq(c[0].birthday, "05-14", "1604 sentinel birthday stored MM-DD");
      check(c[0].spouse_kids.includes("spouse: Dad"), "family relation captured");
      check(c[0].interactions_12m >= 2, "12-month interactions counted");
      check(!JSON.stringify(push.body).includes("PRIVATE"), "no Apple note / body text in shortlist payload");
      check(!push.argv.includes("SECRETKEY123") && push.cfgMode === "600", "shortlist push key private, cfg 0600");
    }
    eq(tmpEntries(sb), [], "temp cleaned after shortlist");

    fs.chmodSync(sb.chat, 0o000);
    eq(runMac(sb, ["sync", "--days", "3650"]).code, 2, "unreadable chat.db -> exit 2");
    eq(runMac(sb, ["shortlist", "--dry-run"]).code, 2, "unreadable chat.db shortlist -> exit 2");
    fs.chmodSync(sb.chat, 0o644);
    fs.chmodSync(sb.ab, 0o000);
    eq(runMac(sb, ["shortlist", "--dry-run"]).code, 2, "unreadable AddressBook -> exit 2");
    fs.chmodSync(sb.ab, 0o644);
    fs.chmodSync(sb.msgDir, 0o000);
    const u = runMac(sb, ["sync", "--days", "3650"]);
    eq(u.code, 2, "unreadable Messages dir -> exit 2");
    check(/Full Disk Access/.test(u.stderr), "FDA message printed");
    fs.chmodSync(sb.msgDir, 0o700);
    fs.chmodSync(sb.appSupport, 0o000);
    eq(runMac(sb, ["shortlist", "--dry-run"]).code, 2, "unreadable Application Support dir (shortlist) -> exit 2");
    eq(runMac(sb, ["sync", "--dry-run"]).code, 2, "unreadable Application Support dir (sync) -> exit 2");
    fs.chmodSync(sb.appSupport, 0o700);
    fs.chmodSync(sb.abRoot, 0o000);
    eq(runMac(sb, ["shortlist", "--dry-run"]).code, 2, "unreadable AddressBook root -> exit 2");
    fs.chmodSync(sb.abRoot, 0o700);
    check(curlCalls(sb).some((c) => c.body.action === "sync.report" && c.body.code === "FDA_MISSING"), "FDA_MISSING reported via sync.report");
    eq(tmpEntries(sb), [], "temp cleaned after FDA errors");
    fs.renameSync(sb.chat, sb.chat + ".bak");
    eq(runMac(sb, ["sync", "--dry-run", "--days", "3650"]).code, 0, "truly missing chat.db -> not exit 2");
    fs.renameSync(sb.chat + ".bak", sb.chat);
  } finally { cleanup(sb); }
});


suite("CB-3: reduceTouchesPerDay keeps direction=out + latest timestamp when an out message is followed by an in reply same day", () => {
  const mk = (cid, iso, dir, ch) => { const dt = new Date(iso); return { contact_id: cid, touched_at: CORE.mtIso(dt), channel: ch || "imessage", direction: dir, dedupe_key: "mac_sync:" + cid + ":" + (ch || "imessage") + ":" + CORE.utcMinuteKey(dt), _dt: dt }; };
  // out then later in reply (same MT day)
  let r = CORE.reduceTouchesPerDay([mk("P-001", "2026-12-21T10:00:00-07:00", "out"), mk("P-001", "2026-12-21T18:30:00-07:00", "in")]);
  eq(r.length, 1, "one reduced row");
  eq(r[0].direction, "out", "out preserved after later in reply");
  eq(r[0].touched_at, CORE.mtIso(new Date("2026-12-21T18:30:00-07:00")), "latest timestamp kept");
  // input order reversed
  r = CORE.reduceTouchesPerDay([mk("P-001", "2026-12-21T18:30:00-07:00", "in"), mk("P-001", "2026-12-21T10:00:00-07:00", "out")]);
  eq(r[0].direction, "out", "out preserved regardless of input order");
  eq(r[0].touched_at, CORE.mtIso(new Date("2026-12-21T18:30:00-07:00")), "latest timestamp kept (reversed input)");
  // in then later out
  r = CORE.reduceTouchesPerDay([mk("P-002", "2026-12-21T09:00:00-07:00", "in"), mk("P-002", "2026-12-21T11:00:00-07:00", "out")]);
  eq(r[0].direction, "out", "later out stays out");
  // all incoming stays in
  r = CORE.reduceTouchesPerDay([mk("P-003", "2026-12-21T09:00:00-07:00", "in"), mk("P-003", "2026-12-21T11:00:00-07:00", "in")]);
  eq(r[0].direction, "in", "all-incoming day stays in");
  eq(r[0].touched_at, CORE.mtIso(new Date("2026-12-21T11:00:00-07:00")), "latest incoming timestamp");
  // different days / channels are independent
  r = CORE.reduceTouchesPerDay([mk("P-004", "2026-12-20T10:00:00-07:00", "out"), mk("P-004", "2026-12-21T10:00:00-07:00", "in"), mk("P-004", "2026-12-21T12:00:00-07:00", "in", "phone")]);
  eq(r.length, 3, "separate day/channel rows");
  eq(r.map((x) => x.direction).join(","), "out,in,in", "out on prior day does not leak into next day");
  check(r.every((x) => Object.keys(x).sort().join() === "channel,contact_id,dedupe_key,direction,touched_at"), "no internal fields leak into output");
});


suite("V2-MAC: bounded 1:1 iMessage snippet extraction, attributedBody fallback, <=240 chars, <=5/contact, excludes group/tapback/non-curated", () => {
  // Build synthetic NSArchiver typedstream hex for short (<128) and multi-byte (0x81) strings
  function makeTypedstreamHex(str) {
    const utf8 = Buffer.from(str, "utf8");
    const prefix = Buffer.from([0x04, 0x0b, 0x73, 0x74, 0x72, 0x65, 0x61, 0x6d, 0x74, 0x79, 0x70, 0x65, 0x64]);
    const ns = Buffer.from("NSString", "ascii");
    const mid = Buffer.from([0x01, 0x94, 0x84, 0x01, 0x2b]); // '+'
    let lenBuf;
    if (utf8.length < 0x80) {
      lenBuf = Buffer.from([utf8.length]);
    } else {
      lenBuf = Buffer.from([0x81, utf8.length & 0xff, (utf8.length >> 8) & 0xff]);
    }
    const tail = Buffer.from([0x86, 0x84, 0x02]);
    return Buffer.concat([prefix, ns, mid, lenBuf, utf8, tail]).toString("hex").toUpperCase();
  }

  eq(CORE.decodeAttributedBodyHexFallback(makeTypedstreamHex("Hello from Ventura!")), "Hello from Ventura!", "short attributedBody decoded");
  const longStr = "L".repeat(160) + " end";
  eq(CORE.decodeAttributedBodyHexFallback(makeTypedstreamHex(longStr)), longStr, "multi-byte 0x81 attributedBody decoded");

  const longSnippet = CORE.cleanContextSnippet("  Hello\n\tworld \uFFFC " + "X".repeat(300), 240);
  check(longSnippet.length <= 240, "snippet <= 240 chars");
  check(!/[\r\n\uFFFC]/.test(longSnippet), "snippet single-line without control/FFFC chars");

  // SQLite chat.db fixture test using exact SQL_MESSAGES_CONTEXT_1TO1 from crm_mac_sync.sh
  const sb = sandbox();
  try {
    const v2Chat = path.join(sb.root, "v2_chat.db");
    const db = new DatabaseSync(v2Chat);
    db.exec(`
      CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT);
      CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, style INTEGER);
      CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
      CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER);
      CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, handle_id INTEGER, is_from_me INTEGER, date INTEGER, service TEXT, item_type INTEGER, associated_message_type INTEGER, text TEXT, attributedBody BLOB);
      INSERT INTO handle VALUES (1, '+18015550111'), (2, '+18015550999');
      INSERT INTO chat VALUES (10, 45), (20, 43);
      INSERT INTO chat_handle_join VALUES (10, 1), (20, 1), (20, 2);
    `);
    const baseNs = (Date.UTC(2026, 11, 20, 12, 0, 0) / 1000 - CORE.APPLE_EPOCH_UNIX) * 1e9;
    // Insert 7 1:1 messages for curated contact 1 (6 plain + 1 attributedBody with NULL text)
    for (let i = 1; i <= 6; i++) {
      db.prepare("INSERT INTO message VALUES (?, ?, 1, ?, ?, 'iMessage', 0, 0, ?, NULL)")
        .run(i, "guid-" + i, i % 2, baseNs + i * 60e9, "Msg " + i + (i === 6 ? " " + "Z".repeat(260) : ""));
      db.prepare("INSERT INTO chat_message_join VALUES (10, ?)").run(i);
    }
    const attrBuf = Buffer.from(makeTypedstreamHex("Newest via attributedBody!"), "hex");
    db.prepare("INSERT INTO message VALUES (7, 'guid-7', 1, 0, ?, 'iMessage', 0, 0, NULL, ?)")
      .run(baseNs + 7 * 60e9, attrBuf);
    db.prepare("INSERT INTO chat_message_join VALUES (10, 7)").run();
    // Insert tapback (should be excluded)
    db.prepare("INSERT INTO message VALUES (8, 'guid-8', 1, 0, ?, 'iMessage', 0, 2000, 'Loved a message', NULL)")
      .run(baseNs + 8 * 60e9);
    db.prepare("INSERT INTO chat_message_join VALUES (10, 8)").run();
    // Insert group chat message (should be excluded)
    db.prepare("INSERT INTO message VALUES (9, 'guid-9', 1, 0, ?, 'iMessage', 0, 0, 'Group secret', NULL)")
      .run(baseNs + 9 * 60e9);
    db.prepare("INSERT INTO chat_message_join VALUES (20, 9)").run();
    db.close();

    const ctxSql = extractShellSql("SQL_MESSAGES_CONTEXT_1TO1");
    eq(normSql(CORE.SQL.MESSAGES_CONTEXT_1TO1), normSql(ctxSql), "crm_core MESSAGES_CONTEXT_1TO1 == shell");
    const rawJson = execFileSync("/usr/bin/sqlite3", ["-readonly", "-json", v2Chat, ctxSql], { encoding: "utf8" });
    const rows = CORE.parseSqliteJson(rawJson);
    const matcher = CORE.buildContactMatcher([{ contact_id: "P-101", phone_e164: "+18015550111", alt_phones_e164: "", email: "", alt_emails: "" }]);
    const extracted = CORE.extractRecentContextMessages(rows, matcher);

    eq(extracted.length, 5, "capped at 5 newest per contact");
    eq(extracted[0].snippet, "Newest via attributedBody!", "newest decoded from attributedBody");
    eq(extracted[0].direction, "in", "direction in");
    eq(extracted[0].source_key, "imsg:guid-7", "source_key uses guid");
    check(extracted[1].snippet.length <= 240 && extracted[1].snippet.endsWith("\u2026"), "long message truncated to <=240");
    check(extracted.every((x) => x.snippet !== "Group secret" && x.snippet !== "Loved a message"), "group chat & tapback excluded");
    eq(extracted[4].source_key, "imsg:guid-3", "oldest 2 messages pruned");
  } finally {
    fs.rmSync(sb.root, { recursive: true, force: true });
  }
});

console.log("");

// ---------------------------------------------------------------------------
// V3-MAC: iCloud AddressBook birthday + anniversary extraction (curated-only)
// ---------------------------------------------------------------------------
{
  const appleSec = (iso) => Math.floor(new Date(iso).getTime() / 1000) - CORE.APPLE_EPOCH_UNIX;
  const matcher = CORE.buildContactMatcher([
    { contact_id: "P-001", phone_e164: "+18015551001", alt_phones_e164: "", email: "one@example.com", alt_emails: "" },
    { contact_id: "P-002", phone_e164: "+18015551002", alt_phones_e164: "", email: "two@example.com", alt_emails: "" }
  ]);
  const abDbs = [{
    dbName: "ab_0",
    records: [
      { Z_PK: 1, ZFIRSTNAME: "One", ZLASTNAME: "User", ZBIRTHDAY: appleSec("1604-05-14T12:00:00Z") },
      { Z_PK: 2, ZFIRSTNAME: "Two", ZLASTNAME: "User", ZBIRTHDAY: appleSec("1988-11-23T12:00:00Z") },
      { Z_PK: 3, ZFIRSTNAME: "NonCurated", ZLASTNAME: "Person", ZBIRTHDAY: appleSec("1995-01-01T12:00:00Z") }
    ],
    phones: [
      { ZOWNER: 1, ZFULLNUMBER: "(801) 555-1001" },
      { ZOWNER: 3, ZFULLNUMBER: "(801) 555-9999" }
    ],
    emails: [
      { ZOWNER: 2, ZADDRESSNORMALIZED: "two@example.com" }
    ],
    dates: [
      { ZOWNER: 1, ZLABEL: "_$!<Anniversary>!$_", ZDATE: appleSec("2016-06-18T12:00:00Z") },
      { ZOWNER: 2, ZLABEL: "Wedding Anniversary", ZDATE: appleSec("1604-09-02T12:00:00Z") },
      { ZOWNER: 2, ZLABEL: "Other", ZDATE: appleSec("2020-03-03T12:00:00Z") },
      { ZOWNER: 3, ZLABEL: "_$!<Anniversary>!$_", ZDATE: appleSec("2010-04-04T12:00:00Z") }
    ]
  }];
  const dates = CORE.extractContactDates(abDbs, matcher);
  eq(dates.length, 2, "V3-MAC: only 2 curated contacts extracted");
  eq(dates[0].contact_id, "P-001", "V3-MAC: P-001 matched by phone");
  eq(dates[0].birthday, "05-14", "V3-MAC: 1604 sentinel birthday -> MM-DD");
  eq(dates[0].anniversary, "2016-06-18", "V3-MAC: Apple labeled anniversary -> YYYY-MM-DD");
  eq(dates[1].contact_id, "P-002", "V3-MAC: P-002 matched by email");
  eq(dates[1].birthday, "1988-11-23", "V3-MAC: real-year birthday -> YYYY-MM-DD");
  eq(dates[1].anniversary, "09-02", "V3-MAC: 1604 sentinel Wedding Anniversary -> MM-DD");
  console.log("  PASS: V3-MAC: AddressBook birthday & anniversary extraction (1604 sentinel, Apple labels, curated-only)");
}

console.log("Assertions passed: " + passed + "  failed: " + failed);
if (failed) { console.log("Failures:\n - " + failures.join("\n - ")); process.exit(1); }
console.log("ALL MAC SYNC TESTS PASSED");
