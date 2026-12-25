/**
 * Personal CRM — JXA / Node Entrypoint (0 MB built-in macOS /usr/bin/osascript -l JavaScript)
 *
 * Bridges crm_mac_sync.sh <-> crm_core.js using Foundation file I/O (in JXA) or fs (in Node.js).
 * Never prints sync_key to stdout/stderr.
 */
"use strict";

var _isNode =
  typeof process !== "undefined" &&
  process.versions &&
  process.versions.node &&
  typeof ObjC === "undefined";

var _fs = _isNode ? require("fs") : null;
if (!_isNode) {
  ObjC.import("Foundation");
}

function readTextFile(filePath) {
  if (_isNode) {
    return _fs.readFileSync(filePath, "utf8");
  }
  var err = Ref();
  var str = $.NSString.stringWithContentsOfFileEncodingError(
    $(filePath),
    $.NSUTF8StringEncoding,
    err
  );
  if (!str || str.isNil()) {
    throw new Error("Failed to read file: " + filePath);
  }
  return ObjC.unwrap(str);
}

function writeTextFile(filePath, content) {
  if (_isNode) {
    _fs.writeFileSync(filePath, content, { encoding: "utf8", mode: 0o600 });
    return;
  }
  var err = Ref();
  var ok = $(content).writeToFileAtomicallyEncodingError(
    $(filePath),
    true,
    $.NSUTF8StringEncoding,
    err
  );
  if (!ok) {
    throw new Error("Failed to write file: " + filePath);
  }
}

function expandHome(rawPath, homeDir) {
  if (!rawPath) return "";
  var s = String(rawPath);
  if (s === "~") return homeDir;
  if (s.indexOf("~/") === 0) return homeDir + s.slice(1);
  return s;
}

function loadCore(scriptDir) {
  var corePath = scriptDir.replace(/\/+$/, "") + "/crm_core.js";
  if (_isNode) {
    return require(corePath);
  }
  var code = readTextFile(corePath);
  eval(code);
  return globalThis.CRMCore;
}

function loadConfig(configPath, homeDir) {
  var cfg = JSON.parse(readTextFile(configPath));
  return {
    web_app_url: String(cfg.web_app_url || ""),
    sync_key: String(cfg.sync_key || ""),
    chat_db: expandHome(cfg.chat_db || "~/Library/Messages/chat.db", homeDir),
    call_db: expandHome(
      cfg.call_db || "~/Library/Application Support/CallHistoryDB/CallHistory.storedata",
      homeDir
    ),
    addressbook_root: expandHome(
      cfg.addressbook_root || "~/Library/Application Support/AddressBook",
      homeDir
    ),
    log_dir: expandHome(cfg.log_dir || "~/PersonalCRM/logs", homeDir)
  };
}

function writeCurlConfig(curlCfgPath, webAppUrl, payloadPath) {
  // Never use -X POST with -L (location): Apps Script /exec returns 302 to googleusercontent.com (GET).
  var safeUrl = webAppUrl.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  var safePayload = payloadPath.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  var lines = [
    'url = "' + safeUrl + '"',
    'header = "Content-Type: text/plain; charset=utf-8"',
    "location",
    "silent",
    "show-error",
    "max-time = 30",
    'data-binary = "@' + safePayload + '"'
  ];
  writeTextFile(curlCfgPath, lines.join("\n") + "\n");
}


function decodeAttributedBodyHex(hexStr, CRM) {
  if (!hexStr) return "";
  if (!_isNode) {
    try {
      var clean = String(hexStr).trim();
      if (clean.length > 0 && clean.length % 2 === 0) {
        var bytes = [];
        for (var i = 0; i < clean.length; i += 2) {
          bytes.push(parseInt(clean.slice(i, i + 2), 16));
        }
        var data = $.NSMutableData.dataWithCapacity(bytes.length);
        var buf = $.malloc(bytes.length);
        try {
          for (var j = 0; j < bytes.length; j++) buf[j] = bytes[j];
          data.appendBytesLength(buf, bytes.length);
        } finally {
          $.free(buf);
        }
        var obj = $.NSUnarchiver.unarchiveObjectWithData(data);
        if (obj && !obj.isNil()) {
          var s = obj.string ? obj.string : obj;
          if (s && !s.isNil()) {
            var unwrapped = ObjC.unwrap(s);
            if (typeof unwrapped === "string" && unwrapped.trim()) return unwrapped;
          }
        }
      }
    } catch (_) {}
  }
  return CRM.decodeAttributedBodyHexFallback(hexStr);
}

function run(argv) {
  if (!argv || argv.length < 2) {
    throw new Error("Usage: crm_jxa.js <scriptDir> <command> [args...]");
  }
  var scriptDir = String(argv[0]);
  var cmd = String(argv[1]);
  var CRM = loadCore(scriptDir);

  if (cmd === "now-mt-iso") {
    return CRM.mtIso(new Date());
  }

  if (cmd === "read-config") {
    // args: configPath homeDir outPathsFile
    var cfg = loadConfig(String(argv[2]), String(argv[3]));
    // Output non-secret fields as tab-free newline-separated lines (sync_key is NEVER printed)
    var outLines = [
      cfg.web_app_url,
      cfg.chat_db,
      cfg.call_db,
      cfg.addressbook_root,
      cfg.log_dir,
      cfg.sync_key ? "1" : "0"
    ];
    writeTextFile(String(argv[4]), outLines.join("\n") + "\n");
    return "OK";
  }

  if (cmd === "build-lookup-req") {
    // args: configPath homeDir outPayloadPath outCurlCfgPath
    var cfgL = loadConfig(String(argv[2]), String(argv[3]));
    var payloadPath = String(argv[4]);
    var curlCfgPath = String(argv[5]);
    writeTextFile(payloadPath, JSON.stringify({ action: "sync.lookup", key: cfgL.sync_key }));
    writeCurlConfig(curlCfgPath, cfgL.web_app_url, payloadPath);
    return "OK";
  }

  if (cmd === "compute-since") {
    // args: lookupRespPath daysOverride outSinceFile
    var lookup = JSON.parse(readTextFile(String(argv[2])));
    if (!lookup || !lookup.ok) {
      throw new Error("sync.lookup failed: " + JSON.stringify(lookup));
    }
    var data = lookup.data || {};
    var daysOverride = String(argv[3] || "");
    var now = new Date();
    var sinceDt = CRM.computeSinceDate(data.last_mac_sync_at || "", now, daysOverride);
    var sinceAppleS = CRM.dateToAppleSeconds(sinceDt);
    var out = [
      CRM.mtIso(sinceDt),
      String(sinceAppleS),
      CRM.mtIso(now),
      String((data.contacts || []).length)
    ];
    writeTextFile(String(argv[4]), out.join("\n") + "\n");
    return "OK";
  }

  if (cmd === "compute-shortlist-since") {
    // args: outSinceFile
    var nowS = new Date();
    var since365 = new Date(nowS.getTime() - 365 * 86400000);
    writeTextFile(String(argv[2]), String(CRM.dateToAppleSeconds(since365)) + "\n");
    return "OK";
  }

  if (cmd === "process-sync") {
    // args: configPath homeDir lookupRespPath msgsJsonPath callsJsonPath sinceIso nowIso dryRun outPayloadPath outCurlCfgPath
    var cfgS = loadConfig(String(argv[2]), String(argv[3]));
    var lookupS = JSON.parse(readTextFile(String(argv[4])));
    var contacts = (lookupS.data && lookupS.data.contacts) || [];
    var msgRows = CRM.parseSqliteJson(readTextFile(String(argv[5])));
    var callRows = CRM.parseSqliteJson(readTextFile(String(argv[6])));
    var sinceDtS = new Date(String(argv[7]));
    var nowIsoS = String(argv[8]);
    var dryRunS = String(argv[9]) === "1";
    var outPayloadS = String(argv[10]);
    var outCurlCfgS = String(argv[11]);

    var matcher = CRM.buildContactMatcher(contacts);
    var mRes = CRM.processMessageRows(msgRows, matcher, sinceDtS);
    var cRes = CRM.processCallRows(callRows, matcher, sinceDtS);
    var reduced = CRM.reduceTouchesPerDay(mRes.touches.concat(cRes.touches));

    if (!dryRunS) {
      var pushBody = {
        action: "sync.push_touches",
        key: cfgS.sync_key,
        run_started_at: nowIsoS,
        dry_run: false,
        touches: reduced
      };
      writeTextFile(outPayloadS, JSON.stringify(pushBody));
      writeCurlConfig(outCurlCfgS, cfgS.web_app_url, outPayloadS);
    }

    return (
      "mode=sync dry_run=" + (dryRunS ? "True" : "False") +
      " contacts=" + contacts.length +
      " touches=" + reduced.length +
      " shared=" + (mRes.sharedHits + cRes.sharedHits)
    );
  }

  if (cmd === "process-shortlist") {
    // args: configPath homeDir abManifestPath msgsJsonPath callsJsonPath pushFlag outPayloadPath outCurlCfgPath
    var cfgSL = loadConfig(String(argv[2]), String(argv[3]));
    var manifestLines = readTextFile(String(argv[4])).split("\n").filter(Boolean);
    var abDbsData = [];
    for (var i = 0; i < manifestLines.length; i++) {
      var parts = manifestLines[i].split("\t");
      abDbsData.push({
        dbName: parts[0],
        records: CRM.parseSqliteJson(readTextFile(parts[1])),
        phones: CRM.parseSqliteJson(readTextFile(parts[2])),
        emails: CRM.parseSqliteJson(readTextFile(parts[3])),
        related: CRM.parseSqliteJson(readTextFile(parts[4]))
      });
    }
    var msgRowsSL = CRM.parseSqliteJson(readTextFile(String(argv[5])));
    var callRowsSL = CRM.parseSqliteJson(readTextFile(String(argv[6])));
    var doPush = String(argv[7]) === "1";
    var outPayloadSL = String(argv[8]);
    var outCurlCfgSL = String(argv[9]);

    var candidates = CRM.extractShortlistCandidates(abDbsData, msgRowsSL, callRowsSL, {
      nowDate: new Date(),
      maxCandidates: 100
    });

    if (doPush) {
      var slBody = {
        action: "shortlist.push",
        key: cfgSL.sync_key,
        candidates: candidates
      };
      writeTextFile(outPayloadSL, JSON.stringify(slBody));
      writeCurlConfig(outCurlCfgSL, cfgSL.web_app_url, outPayloadSL);
    }

    return (
      "mode=shortlist dry_run=" + (doPush ? "False" : "True") +
      " ab_dbs=" + abDbsData.length +
      " candidates=" + candidates.length
    );
  }


  if (cmd === "process-context") {
    // args: configPath homeDir lookupRespPath msgsCtxJsonPath dryRunFlag outPayloadPath outCurlCfgPath
    var cfgC = loadConfig(String(argv[2]), String(argv[3]));
    var lookupC = JSON.parse(readTextFile(String(argv[4])));
    var ctxRows = CRM.parseSqliteJson(readTextFile(String(argv[5])));
    var dryRunC = String(argv[6]) === "1";
    var outPayloadC = String(argv[7]);
    var outCurlCfgC = String(argv[8]);

    var contactsC = (lookupC && lookupC.data && lookupC.data.contacts) || [];
    var matcherC = CRM.buildContactMatcher(contactsC);
    var items = CRM.extractRecentContextMessages(ctxRows, matcherC, {
      maxPerContact: 5,
      maxSnippetLen: 240,
      decodeAttrHex: function(h) { return decodeAttributedBodyHex(h, CRM); }
    });

    var uniqueContacts = {};
    for (var ui = 0; ui < items.length; ui++) uniqueContacts[items[ui].contact_id] = true;

    if (!dryRunC) {
      writeTextFile(
        outPayloadC,
        JSON.stringify({ action: "sync.push_context", key: cfgC.sync_key, items: items })
      );
      writeCurlConfig(outCurlCfgC, cfgC.web_app_url, outPayloadC);
    }

    return (
      "mode=context dry_run=" + (dryRunC ? "True" : "False") +
      " rows=" + ctxRows.length +
      " snippets=" + items.length +
      " contacts=" + Object.keys(uniqueContacts).length
    );
  }

  if (cmd === "build-error-report") {
    // args: configPath homeDir codeStr outPayloadPath outCurlCfgPath
    var cfgE = loadConfig(String(argv[2]), String(argv[3]));
    var codeStr = String(argv[4]);
    var outPayloadE = String(argv[5]);
    var outCurlCfgE = String(argv[6]);
    writeTextFile(
      outPayloadE,
      JSON.stringify({ action: "sync.report", key: cfgE.sync_key, result: "error", code: codeStr })
    );
    writeCurlConfig(outCurlCfgE, cfgE.web_app_url, outPayloadE);
    return "OK";
  }


  if (cmd === "process-dates") {
    // args: configPath homeDir lookupRespPath abManifestPath dryRun outPayloadPath outCurlCfgPath
    var cfgD = loadConfig(String(argv[2]), String(argv[3]));
    var lookupD = JSON.parse(readTextFile(String(argv[4])));
    var contactsD = (lookupD.data && lookupD.data.contacts) || [];
    var mLines = readTextFile(String(argv[5])).split("\n").filter(Boolean);
    var abDbsD = [];
    for (var di = 0; di < mLines.length; di++) {
      var dp = mLines[di].split("\t");
      abDbsD.push({
        dbName: dp[0] || ("ab_" + di),
        records: CRM.parseSqliteJson(readTextFile(dp[1])),
        phones: CRM.parseSqliteJson(readTextFile(dp[2])),
        emails: CRM.parseSqliteJson(readTextFile(dp[3])),
        dates: dp[4] ? CRM.parseSqliteJson(readTextFile(dp[4])) : []
      });
    }
    var dryRunD = String(argv[6]) === "1";
    var outPayloadD = String(argv[7]);
    var outCurlCfgD = String(argv[8]);

    var matcherD = CRM.buildContactMatcher(contactsD);
    var extractedDates = CRM.extractContactDates(abDbsD, matcherD);

    if (!dryRunD && extractedDates.length > 0) {
      var dBody = {
        action: "sync.push_dates",
        key: cfgD.sync_key,
        dates: extractedDates
      };
      writeTextFile(outPayloadD, JSON.stringify(dBody));
      writeCurlConfig(outCurlCfgD, cfgD.web_app_url, outPayloadD);
    }
    return "dates_matched=" + extractedDates.length;
  }

  if (cmd === "check-api-ok") {
    var resp = JSON.parse(readTextFile(String(argv[2])));
    return (resp && resp.ok ? "1" : "0") + "\t" + JSON.stringify(resp);
  }

  throw new Error("Unknown command: " + cmd);
}

if (_isNode) {
  var _result = run(process.argv.slice(2));
  if (_result !== undefined && _result !== null && _result !== "") {
    console.log(_result);
  }
}
