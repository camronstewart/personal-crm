/**
 * Personal CRM API — shared utilities, MT date math, normalization, safe sheet I/O.
 * Schema v3 | Timezone: America/Denver
 */

var CRM_TZ = 'America/Denver';

var CRM_TABS = {
  Today: ['queue_id','contact_id','name','badge','days_overdue','channel','draft_text','logged_call','saw_in_person','mark_sent','snooze_1w','mute'],
  Contacts: ['contact_id','name','first_name','phone_raw','phone_e164','alt_phones_e164','email','alt_emails','preferred_channel','tier','cadence_days_override','birthday','spouse_kids','context_note','holiday_override','muted','snoozed_until','last_touched_at','last_touched_channel','last_touched_source','apple_contact_id','archived','created_at','updated_at','anniversary','tags','spouse_name','kids','how_we_know'],
  TouchLog: ['touch_id','contact_id','touched_at','channel','direction','source','note','dedupe_key','logged_at'],
  DraftQueue: ['queue_id','contact_id','trigger_type','trigger_key','due_date','channel','draft_text','draft_subject','draft_source','gmail_draft_id','status','snoozed_until','created_at','updated_at','closed_reason','nudge_id','event_id'],
  Shortlist_Review: ['keep','suggested_tier','name','phone_raw','phone_e164','alt_phones_e164','email','alt_emails','birthday','spouse_kids','last_interaction','interactions_12m','score','score_reason','mothers_day','fathers_day','review_note','apple_contact_id','source','imported_at','committed_contact_id'],
  Holidays: ['holiday_key','label','year','date','default_tiers','enabled'],
  Config: ['key','value','type','note'],
  Templates: ['template_id','trigger_type','channel','variant','text','subject','active'],
  Calc_Today: ['queue_id','contact_id','name','trigger_type','badge','due_date','days_overdue','channel','phone_e164','email','draft_text','draft_subject','status','last_touched_at','context_note'],
  Calc_Summary: ['key','value'],
  Access: ['principal','kind','level','allowed_actions','key_hint','approved_by','approved_at','revoked_at'],
  Audit: ['audit_id','ts','actor','action','request_id','entity','entity_id','before_json','after_json','result'],
  RecentContext: ['context_id','contact_id','channel','direction','timestamp_iso','snippet','subject','source_key','updated_at'],
  ContactNotes: ['note_id','contact_id','noted_on','note_text','created_at'],
  ContactNotesArchive: ['note_id','contact_id','noted_on','note_text','created_at','archived_at'],
  NoteSuggestions: ['suggestion_id','contact_id','fact_text','field_hint','source','source_date','status','created_at','resolved_at','event_type','event_date','checkin_offsets','source_ref','dedupe_key'],
  TagCatalog: ['tag_name','created_at'],
  GroupNudges: ['nudge_id','tag','reason','reason_text','template_text','trigger','created_on','expires_on','dedupe_key','status','created_at','updated_at'],
  LifeEvents: ['event_id','contact_id','kind','label','event_date','checkin_offsets','next_checkin_on','checkin_n','status','source_note_id','created_at','updated_at','tone','source_suggestion_id']
};

var DEFAULT_CONTACT_TAGS = ['BYU football', 'Church', 'College', 'Work', 'Family', 'Neighbor'];
var VALID_SUGGESTION_HINTS = ['spouse_name', 'kids', 'how_we_know', 'notes', 'tags', 'life_event', ''];
var LIFE_SUGGESTIONS_MAX_PER_DAY = 5;
var VALID_SUGGESTION_STATUS = ['pending', 'accepted', 'dismissed'];

var VALID_TIERS = ['Inner Circle', 'Close Friends & Family', 'Professional Network', 'Occasional'];
var VALID_PREF_CHANNELS = ['iMessage', 'Gmail'];
var VALID_TOUCH_CHANNELS = ['imessage','phone','facetime_audio','facetime_video','gmail','calendar','in_person','manual_call'];
var VALID_DIRECTIONS = ['in','out','mutual','unknown'];
var VALID_SOURCES = ['mac_sync','gmail_sync','calendar_sync','pwa_manual','sheet_manual'];

function getCrmSpreadsheet_() {
  var id = PropertiesService.getScriptProperties().getProperty('CRM_SHEET_ID');
  if (!id) throw makeError_('CONFIG', 'CRM_SHEET_ID Script Property is not set');
  return SpreadsheetApp.openById(id);
}

function getTab_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) throw makeError_('CONFIG', 'Missing required tab: ' + name);
  return sh;
}

function makeError_(code, message) {
  var e = new Error(message);
  e.crmCode = code;
  return e;
}

function nowDate_() {
  return new Date();
}

function formatIsoMt_(date) {
  var d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, CRM_TZ, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

function formatDateMt_(date) {
  var d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, CRM_TZ, 'yyyy-MM-dd');
}

function formatUtcMinuteKey_(date) {
  var d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return '';
  return Utilities.formatDate(d, 'UTC', "yyyyMMdd'T'HHmm");
}

function parseIsoDate_(val) {
  if (!val) return null;
  if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
  var s = String(val).trim();
  if (!s) return null;
  var d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Compute MT calendar day difference: (dateB_YYYYMMDD - dateA_YYYYMMDD) in whole days.
 */
function daysBetweenDates_(yyyyMmDdA, yyyyMmDdB) {
  if (!yyyyMmDdA || !yyyyMmDdB) return 0;
  var a = String(yyyyMmDdA).slice(0, 10).split('-').map(Number);
  var b = String(yyyyMmDdB).slice(0, 10).split('-').map(Number);
  if (a.length !== 3 || b.length !== 3) return 0;
  var utcA = Date.UTC(a[0], a[1] - 1, a[2]);
  var utcB = Date.UTC(b[0], b[1] - 1, b[2]);
  return Math.round((utcB - utcA) / 86400000);
}

function addDaysYmd_(yyyyMmDd, days) {
  var p = String(yyyyMmDd).slice(0, 10).split('-').map(Number);
  var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + days));
  return dt.toISOString().slice(0, 10);
}

function addMonthsYmd_(yyyyMmDd, months) {
  var p = String(yyyyMmDd).slice(0, 10).split('-').map(Number);
  var y = p[0];
  var m = p[1] - 1 + months;
  var targetY = y + Math.floor(m / 12);
  var targetM = ((m % 12) + 12) % 12;
  var lastDay = new Date(Date.UTC(targetY, targetM + 1, 0)).getUTCDate();
  var day = Math.min(p[2], lastDay);
  return targetY + '-' + pad2_(targetM + 1) + '-' + pad2_(day);
}

function pad2_(n) {
  return n < 10 ? '0' + n : String(n);
}

function pad3_(n) {
  if (n < 10) return '00' + n;
  if (n < 100) return '0' + n;
  return String(n);
}

function randomBase36_(len) {
  var chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  var out = '';
  for (var i = 0; i < len; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function genTouchId_() { return 'T-' + randomBase36_(8); }
function genQueueId_() { return 'Q-' + randomBase36_(8); }
function genNudgeId_() { return 'G-' + randomBase36_(8); }
function genEventId_() { return 'E-' + randomBase36_(8); }
function genAuditId_() { return 'A-' + randomBase36_(6); }
function genContextId_() { return 'C-' + randomBase36_(8); }
function genNoteId_() { return 'N-' + randomBase36_(8); }
function genSuggestionId_() { return 'S-' + randomBase36_(8); }

function sha256Hex_(input) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(input), Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = (bytes[i] + 256) % 256;
    hex += (b < 16 ? '0' : '') + b.toString(16);
  }
  return hex;
}

function constantTimeEq_(a, b) {
  var sa = String(a || '');
  var sb = String(b || '');
  if (sa.length !== sb.length || sa.length === 0) return false;
  var diff = 0;
  for (var i = 0; i < sa.length; i++) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

function toBool_(v) {
  if (v === true) return true;
  if (v === false || v === null || v === undefined || v === '') return false;
  var s = String(v).trim().toUpperCase();
  return s === 'TRUE' || s === 'YES' || s === '1';
}

function splitCsv_(v) {
  if (!v) return [];
  return String(v).split(',').map(function(s) { return s.trim(); }).filter(Boolean);
}

function normalizePhoneE164_(raw) {
  if (!raw) return '';
  var s = String(raw).trim();
  if (!s) return '';
  var hasPlus = s.charAt(0) === '+';
  var digits = s.replace(/[^0-9]/g, '');
  if (!digits || digits.length < 7) return '';
  if (hasPlus) {
    return digits.length >= 8 ? '+' + digits : '';
  }
  if (digits.indexOf('011') === 0 && digits.length >= 11) {
    return '+' + digits.slice(3);
  }
  if (digits.length === 10) return '+1' + digits;
  if (digits.length === 11 && digits.charAt(0) === '1') return '+' + digits;
  return '';
}

function normalizeEmail_(raw) {
  if (!raw) return '';
  var s = String(raw).trim().toLowerCase();
  return s.indexOf('@') > 0 ? s : '';
}

function isRowMeaningful_(row, keyColIdx) {
  if (!row) return false;
  if (typeof keyColIdx === 'number' && keyColIdx >= 0) {
    var kv = row[keyColIdx];
    if (kv !== '' && kv !== null && kv !== undefined && kv !== false) return true;
  }
  for (var i = 0; i < row.length; i++) {
    var v = row[i];
    if (v !== '' && v !== null && v !== undefined && v !== false) return true;
  }
  return false;
}

/**
 * HOS-QA-01 safe helper: returns the 1-based row number of the last real data row,
 * skipping rows that only contain blank cells or unchecked FALSE checkboxes.
 */
function lastDataRow_(sheet, headerRow, keyColIdx) {
  var hRow = headerRow || 1;
  var maxR = sheet.getLastRow();
  if (maxR <= hRow) return hRow;
  var maxC = Math.max(sheet.getLastColumn(), 1);
  var vals = sheet.getRange(hRow + 1, 1, maxR - hRow, maxC).getValues();
  for (var i = vals.length - 1; i >= 0; i--) {
    if (isRowMeaningful_(vals[i], keyColIdx)) {
      return hRow + 1 + i;
    }
  }
  return hRow;
}

/**
 * Appends rows immediately after lastDataRow_ (never after checkbox-filled row 200/1000).
 */
function appendRowsSafe_(sheet, rows, headerRow, keyColIdx) {
  if (!rows || rows.length === 0) return;
  var hRow = headerRow || 1;
  var startRow = lastDataRow_(sheet, hRow, keyColIdx) + 1;
  var numCols = rows[0].length;
  var needed = startRow + rows.length - 1;
  if (needed > sheet.getMaxRows()) {
    sheet.insertRowsAfter(sheet.getMaxRows(), needed - sheet.getMaxRows());
  }
  sheet.getRange(startRow, 1, rows.length, numCols).setValues(rows);
  return startRow;
}

function readTable_(ss, tabName, keyColIdx) {
  var sh = getTab_(ss, tabName);
  var headers = CRM_TABS[tabName];
  var lastR = lastDataRow_(sh, 1, keyColIdx);
  if (lastR <= 1) return [];
  var vals = sh.getRange(2, 1, lastR - 1, headers.length).getValues();
  var out = [];
  for (var i = 0; i < vals.length; i++) {
    if (!isRowMeaningful_(vals[i], keyColIdx)) continue;
    var obj = { _row: i + 2 };
    for (var c = 0; c < headers.length; c++) {
      var v = vals[i][c];
      if (v instanceof Date) {
        obj[headers[c]] = formatIsoMt_(v);
      } else {
        obj[headers[c]] = v === null || v === undefined ? '' : v;
      }
    }
    out.push(obj);
  }
  return out;
}

function rowToArray_(tabName, obj) {
  var headers = CRM_TABS[tabName];
  var arr = [];
  for (var i = 0; i < headers.length; i++) {
    var k = headers[i];
    arr.push(obj[k] === undefined || obj[k] === null ? '' : obj[k]);
  }
  return arr;
}

function readConfigMap_(ss) {
  var rows = readTable_(ss, 'Config', 0);
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    map[String(rows[i].key)] = rows[i].value;
  }
  return map;
}

function setConfigKey_(ss, key, value) {
  var sh = getTab_(ss, 'Config');
  var rows = readTable_(ss, 'Config', 0);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].key) === String(key)) {
      sh.getRange(rows[i]._row, 2).setValue(value);
      return;
    }
  }
  appendRowsSafe_(sh, [[key, value, 'string', '']], 1, 0);
}

function writeAudit_(ss, actor, action, requestId, entity, entityId, beforeObj, afterObj, result) {
  var sh = getTab_(ss, 'Audit');
  var row = [
    genAuditId_(),
    formatIsoMt_(nowDate_()),
    String(actor || 'script'),
    String(action || ''),
    String(requestId || ''),
    String(entity || ''),
    String(entityId || ''),
    beforeObj ? JSON.stringify(beforeObj).slice(0, 2000) : '',
    afterObj ? JSON.stringify(afterObj).slice(0, 2000) : '',
    String(result || 'ok')
  ];
  appendRowsSafe_(sh, [row], 1, 0);
}

function findAuditByRequestId_(ss, requestId) {
  if (!requestId) return null;
  var rows = readTable_(ss, 'Audit', 0);
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i].request_id) === String(requestId) && String(rows[i].result) === 'ok') {
      return rows[i];
    }
  }
  return null;
}


function normalizeTierInput_(raw) {
  if (raw === undefined || raw === null) return '';
  var s = String(raw).trim();
  if (!s) return '';
  var upper = s.toUpperCase();
  if (upper === 'A') return 'Inner Circle';
  if (upper === 'B') return 'Close Friends & Family';
  if (upper === 'C') return 'Professional Network';
  if (upper === 'D') return 'Occasional';
  return s;
}

/**
 * Validates and normalizes a birthday or anniversary string (MM-DD or YYYY-MM-DD).
 * Returns '' if empty, throws VALIDATION if malformed.
 */
function normalizeMonthDay_(raw) {
  if (raw === undefined || raw === null) return '';
  var s = String(raw).trim();
  if (!s) return '';
  var m = /^(?:(\d{4})-)?(\d{1,2})-(\d{1,2})$/.exec(s);
  if (!m) throw makeError_('VALIDATION', 'Date must be MM-DD or YYYY-MM-DD: ' + s);
  var yr = m[1] ? Number(m[1]) : null;
  var mo = Number(m[2]);
  var da = Number(m[3]);
  if (mo < 1 || mo > 12 || da < 1 || da > 31) {
    throw makeError_('VALIDATION', 'Invalid calendar date: ' + s);
  }
  var maxDays = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (da > maxDays) throw makeError_('VALIDATION', 'Invalid day for month: ' + s);
  if (yr !== null && (yr < 1900 || yr > 2100)) {
    throw makeError_('VALIDATION', 'Invalid year in date: ' + s);
  }
  return (yr !== null ? (yr + '-') : '') + pad2_(mo) + '-' + pad2_(da);
}

/**
 * Returns { date_ymd, date_mmdd, days_until } if dateStr (MM-DD or YYYY-MM-DD)
 * falls within [0, windowDays] of todayYmd (handles Dec->Jan year wrap & Feb 29).
 */
function upcomingDateInWindow_(dateStr, todayYmd, windowDays) {
  if (!dateStr) return null;
  var s = String(dateStr).trim();
  var m = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  var yearNow = Number(String(todayYmd).slice(0, 4));
  var candidates = [yearNow, yearNow + 1];
  var best = null;
  for (var i = 0; i < candidates.length; i++) {
    var ymd = birthdayInYear_(s, candidates[i]);
    if (!ymd) continue;
    var diff = daysBetweenDates_(todayYmd, ymd);
    if (diff >= 0 && diff <= windowDays) {
      if (!best || diff < best.days_until) {
        best = {
          date_ymd: ymd,
          date_mmdd: ymd.slice(5, 10),
          days_until: diff
        };
      }
    }
  }
  return best;
}
