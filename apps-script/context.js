/**
 * Personal CRM API — Bounded recent conversation context (Schema v2).
 * Stores ONLY the last 5 messages per active curated contact (combined across iMessage + Gmail,
 * sorted newest-first, deduplicated by source_key, trimmed to <=240 chars single-line).
 * Auto-pruned/overwritten on every sync — never a full archive.
 */

var CONTEXT_MAX_PER_CONTACT = 5;
var CONTEXT_MAX_SNIPPET_LEN = 240;
var CONTEXT_MAX_SUBJECT_LEN = 120;

function ensureRecentContextTab_(ss) {
  var sh = ss.getSheetByName('RecentContext');
  var headers = CRM_TABS.RecentContext;
  if (!sh) {
    sh = ss.insertSheet('RecentContext');
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    try { sh.setFrozenRows(1); } catch (e) {}
  } else if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

function decodeHtmlEntities_(str) {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'");
}

function stripHtmlToLines_(raw) {
  var s = String(raw || '');
  if (!s) return '';
  if (s.indexOf('<') !== -1 && s.indexOf('>') !== -1) {
    s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ');
    s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ');
    s = s.replace(/<br\s*\/?>/gi, '\n');
    s = s.replace(/<\/?(p|div|li|tr|blockquote|h[1-6])(?:\s[^>]*)?>/gi, '\n');
    s = s.replace(/<[^>]+>/g, ' ');
  }
  return decodeHtmlEntities_(s);
}

function cleanContextSnippet_(raw, maxLen) {
  var limit = maxLen || CONTEXT_MAX_SNIPPET_LEN;
  var text = stripHtmlToLines_(raw);
  if (!text) return '';
  text = text.replace(/\r\n?/g, '\n');

  var lines = text.split('\n');
  var kept = [];
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (!line) continue;
    // Stop at quoted reply headers or signature/footer markers
    if (/^On\s+.{5,140}\s+wrote:\s*$/i.test(line)) break;
    if (/^On\s+(Mon|Tue|Wed|Thu|Fri|Sat|Sun|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\d{4}|\d{1,2}\/)/i.test(line) && /wrote:/i.test(line)) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(line)) break;
    if (/^_{5,}$/.test(line)) break;
    if (/^Begin forwarded message:/i.test(line)) break;
    if (/^--\s*$/.test(line) && kept.length > 0) break;
    if (/^(Sent from my (iPhone|iPad|Mac|Android|mobile)|Get Outlook for )/i.test(line)) break;
    if (kept.length > 0 && /^(From|Sent|To|Subject|Date):\s+/i.test(line)) break;
    // Skip inline quoted lines
    if (line.charAt(0) === '>') continue;
    kept.push(line);
  }

  var joined = kept.join(' ').replace(/[\u0000-\u001F\u007F\uFFFC]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!joined) return '';
  if (joined.length > limit) {
    joined = joined.slice(0, limit - 1).trim() + '\u2026';
  }
  return joined;
}

function cleanContextSubject_(raw) {
  var s = decodeHtmlEntities_(String(raw || ''))
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > CONTEXT_MAX_SUBJECT_LEN) {
    s = s.slice(0, CONTEXT_MAX_SUBJECT_LEN - 1).trim() + '\u2026';
  }
  return s;
}

function normalizeContextChannel_(raw) {
  var s = String(raw || '').trim().toLowerCase();
  if (s === 'imessage' || s === 'sms') return 'iMessage';
  if (s === 'gmail' || s === 'email') return 'Gmail';
  return '';
}

function getActiveContactIdSet_(ss) {
  var contacts = readTable_(ss, 'Contacts', 0);
  var set = {};
  for (var i = 0; i < contacts.length; i++) {
    if (!toBool_(contacts[i].archived) && contacts[i].contact_id) {
      set[String(contacts[i].contact_id)] = true;
    }
  }
  return set;
}

function upsertRecentContext_(ss, items, activeContactIdSet) {
  var sh = ensureRecentContextTab_(ss);
  var activeSet = activeContactIdSet || getActiveContactIdSet_(ss);
  var existingRows = readTable_(ss, 'RecentContext', 0);
  var nowIso = formatIsoMt_(nowDate_());

  // Key by source_key (fallback: contact_id|channel|timestamp_iso)
  var bySourceKey = {};
  var pruned = 0;

  for (var i = 0; i < existingRows.length; i++) {
    var ex = existingRows[i];
    var exCid = String(ex.contact_id || '');
    if (!activeSet[exCid]) { pruned++; continue; }
    var exSk = String(ex.source_key || (exCid + '|' + ex.channel + '|' + ex.timestamp_iso));
    var exDt = parseIsoDate_(ex.timestamp_iso);
    if (!exDt) { pruned++; continue; }
    bySourceKey[exSk] = {
      context_id: String(ex.context_id || genContextId_()),
      contact_id: exCid,
      channel: normalizeContextChannel_(ex.channel) || String(ex.channel || ''),
      direction: String(ex.direction || 'in') === 'out' ? 'out' : 'in',
      timestamp_iso: formatIsoMt_(exDt),
      _ts: exDt.getTime(),
      snippet: cleanContextSnippet_(ex.snippet, CONTEXT_MAX_SNIPPET_LEN),
      subject: String(ex.channel) === 'Gmail' ? cleanContextSubject_(ex.subject) : '',
      source_key: exSk,
      updated_at: String(ex.updated_at || nowIso)
    };
  }

  var incoming = Array.isArray(items) ? items : [];
  var upserted = 0;
  var rejected = 0;

  for (var j = 0; j < incoming.length; j++) {
    var item = incoming[j];
    if (!item) { rejected++; continue; }
    var cid = String(item.contact_id || '');
    if (!activeSet[cid]) { rejected++; continue; }
    var ch = normalizeContextChannel_(item.channel);
    if (!ch) { rejected++; continue; }
    var dir = String(item.direction || '').toLowerCase();
    if (dir !== 'in' && dir !== 'out') { rejected++; continue; }
    var dt = parseIsoDate_(item.timestamp_iso);
    if (!dt) { rejected++; continue; }
    var snippet = cleanContextSnippet_(item.snippet, CONTEXT_MAX_SNIPPET_LEN);
    if (!snippet) { rejected++; continue; }
    var subj = ch === 'Gmail' ? cleanContextSubject_(item.subject || '') : '';
    var sk = String(item.source_key || '').trim().slice(0, 160);
    if (!sk) sk = (ch === 'Gmail' ? 'gmail:' : 'imsg:') + cid + ':' + formatUtcMinuteKey_(dt);

    var prev = bySourceKey[sk];
    bySourceKey[sk] = {
      context_id: prev ? prev.context_id : genContextId_(),
      contact_id: cid,
      channel: ch,
      direction: dir,
      timestamp_iso: formatIsoMt_(dt),
      _ts: dt.getTime(),
      snippet: snippet,
      subject: subj,
      source_key: sk,
      updated_at: nowIso
    };
    upserted++;
  }

  // Group by contact_id, sort newest-first, keep at most CONTEXT_MAX_PER_CONTACT (5) per contact
  var byContact = {};
  var keys = Object.keys(bySourceKey);
  for (var k = 0; k < keys.length; k++) {
    var rec = bySourceKey[keys[k]];
    if (!rec.snippet) { pruned++; continue; }
    if (!byContact[rec.contact_id]) byContact[rec.contact_id] = [];
    byContact[rec.contact_id].push(rec);
  }

  var finalRows = [];
  var contactIds = Object.keys(byContact).sort();
  for (var ci = 0; ci < contactIds.length; ci++) {
    var list = byContact[contactIds[ci]];
    list.sort(function(a, b) {
      if (b._ts !== a._ts) return b._ts - a._ts;
      return String(b.source_key).localeCompare(String(a.source_key));
    });
    if (list.length > CONTEXT_MAX_PER_CONTACT) {
      pruned += (list.length - CONTEXT_MAX_PER_CONTACT);
      list = list.slice(0, CONTEXT_MAX_PER_CONTACT);
    }
    for (var li = 0; li < list.length; li++) {
      var r = list[li];
      finalRows.push([
        r.context_id, r.contact_id, r.channel, r.direction,
        r.timestamp_iso, r.snippet, r.subject, r.source_key, r.updated_at
      ]);
    }
  }

  // Rewrite RecentContext cleanly so pruned/archived rows never linger
  var numCols = CRM_TABS.RecentContext.length;
  var oldLastRow = sh.getLastRow();
  if (finalRows.length > 0) {
    if (finalRows.length + 1 > sh.getMaxRows()) {
      sh.insertRowsAfter(sh.getMaxRows(), finalRows.length + 1 - sh.getMaxRows());
    }
    sh.getRange(2, 1, finalRows.length, numCols).setValues(finalRows);
  }
  if (oldLastRow > finalRows.length + 1) {
    sh.getRange(finalRows.length + 2, 1, oldLastRow - (finalRows.length + 1), numCols).clearContent();
  }

  return {
    received: incoming.length,
    upserted: upserted,
    rejected: rejected,
    kept_total: finalRows.length,
    contacts_with_context: contactIds.length,
    pruned: pruned
  };
}

function getRecentContextByContactMap_(ss) {
  var sh = ss.getSheetByName('RecentContext');
  if (!sh) return {};
  var rows = readTable_(ss, 'RecentContext', 0);
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var cid = String(r.contact_id || '');
    if (!cid || !r.snippet) continue;
    if (!map[cid]) map[cid] = [];
    map[cid].push({
      channel: String(r.channel || ''),
      direction: String(r.direction || 'in'),
      timestamp_iso: String(r.timestamp_iso || ''),
      snippet: String(r.snippet || ''),
      subject: String(r.subject || '')
    });
  }
  var cids = Object.keys(map);
  for (var j = 0; j < cids.length; j++) {
    map[cids[j]].sort(function(a, b) {
      return String(b.timestamp_iso).localeCompare(String(a.timestamp_iso));
    });
    if (map[cids[j]].length > CONTEXT_MAX_PER_CONTACT) {
      map[cids[j]] = map[cids[j]].slice(0, CONTEXT_MAX_PER_CONTACT);
    }
  }
  return map;
}

function handleSyncPushContext_(ss, actor, req) {
  var items = Array.isArray(req.items) ? req.items : (Array.isArray(req.recent_context) ? req.recent_context : []);
  if (toBool_(req.dry_run)) {
    return { dry_run: true, received: items.length };
  }
  var summary = upsertRecentContext_(ss, items);
  writeAudit_(ss, actor, 'sync.push_context', req.request_id || '', 'context_batch', 'mac_sync', null, summary, 'ok');
  return summary;
}
