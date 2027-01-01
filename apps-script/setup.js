/**
 * Personal CRM API — setup(), verifySetup(), config.get / config.set.
 */

var ALLOWED_CONFIG_KEYS = [
  'cadence_inner_circle', 'cadence_close', 'cadence_professional', 'cadence_occasional',
  'birthday_headsup_days', 'birthday_headsup_tiers', 'overdue_repeat_days',
  'calendar_match_enabled', 'gmail_sync_enabled', 'mac_sync_stale_days', 'voice_notes'
];

function handleConfigGet_(ss) {
  return { config: readConfigMap_(ss) };
}

function handleConfigSet_(ss, actor, req) {
  var updates = req.updates || req;
  var changed = {};
  for (var i = 0; i < ALLOWED_CONFIG_KEYS.length; i++) {
    var k = ALLOWED_CONFIG_KEYS[i];
    if (updates[k] !== undefined) {
      setConfigKey_(ss, k, String(updates[k]));
      changed[k] = String(updates[k]);
    }
  }
  writeAudit_(ss, actor, 'config.set', req.request_id || '', 'config', 'settings', null, changed, 'ok');
  return { updated: changed };
}

function setup() {
  var ss = getCrmSpreadsheet_();
  ss.setSpreadsheetTimeZone(CRM_TZ);

  // Ensure RecentContext tab (v2), Contacts.anniversary col Y (v3), notes/tags tabs (v4), and GroupNudges/nudge_id (v5)
  ensureRecentContextTab_(ss);
  ensureContactsAnniversaryCol_(ss);
  ensureNotesSchema_(ss);
  ensureV5Schema_(ss);

  // Verify all tabs exist and headers match
  var tabNames = Object.keys(CRM_TABS);
  for (var i = 0; i < tabNames.length; i++) {
    var name = tabNames[i];
    var sh = getTab_(ss, name);
    var headerRow = name === 'Today' ? 4 : 1;
    var expected = CRM_TABS[name];
    var actual = sh.getRange(headerRow, 1, 1, expected.length).getValues()[0];
    for (var c = 0; c < expected.length; c++) {
      if (String(actual[c]) !== expected[c]) {
        throw makeError_('SCHEMA', 'Header mismatch on ' + name + ' col ' + (c + 1) + ': expected ' + expected[c] + ', got ' + actual[c]);
      }
    }
  }

  // Ensure holidays 2026..2035
  var currentYear = Number(formatDateMt_(nowDate_()).slice(0, 4));
  ensureHolidaysTopUp_(ss, 2026, Math.max(2035, currentYear + 3));

  // Install time-based and onEdit triggers cleanly (no duplicates)
  installTriggers_(ss);

  refreshCalc_(ss);
  writeAudit_(ss, 'script', 'setup', '', 'system', 'setup', null, { status: 'ok' }, 'ok');
  Logger.log('Personal CRM setup() complete.');
}

function installTriggers_(ss) {
  var existing = ScriptApp.getProjectTriggers();
  var byFn = {};
  for (var i = 0; i < existing.length; i++) {
    byFn[existing[i].getHandlerFunction()] = true;
  }

  if (!byFn.nightlyGoogleSync) {
    ScriptApp.newTrigger('nightlyGoogleSync').timeBased().atHour(2).nearMinute(10).everyDays(1).inTimezone(CRM_TZ).create();
  }
  if (!byFn.dailyQueueBuild) {
    ScriptApp.newTrigger('dailyQueueBuild').timeBased().atHour(6).nearMinute(0).everyDays(1).inTimezone(CRM_TZ).create();
  }
  if (!byFn.yearlyHolidayTopUp) {
    ScriptApp.newTrigger('yearlyHolidayTopUp').timeBased().onMonthDay(2).atHour(3).inTimezone(CRM_TZ).create();
  }
  if (!byFn.onPersonalCrmEdit) {
    ScriptApp.newTrigger('onPersonalCrmEdit').forSpreadsheet(ss).onEdit().create();
  }
}

function verifySetup() {
  var ss = getCrmSpreadsheet_();
  var props = PropertiesService.getScriptProperties();
  var triggers = ScriptApp.getProjectTriggers().map(function(t) { return t.getHandlerFunction(); });
  var report = {
    spreadsheet_id: ss.getId(),
    timezone: ss.getSpreadsheetTimeZone(),
    tabs_ok: Object.keys(CRM_TABS).every(function(n) { return Boolean(ss.getSheetByName(n)); }),
    props: {
      CRM_SHEET_ID: Boolean(props.getProperty('CRM_SHEET_ID')),
      ALLOWLIST: Boolean(props.getProperty('ALLOWLIST')),
      SESSION_PEPPER: Boolean(props.getProperty('SESSION_PEPPER')),
      SYNC_KEY_HASH: Boolean(props.getProperty('SYNC_KEY_HASH')),
      OAUTH_CLIENT_ID: Boolean(props.getProperty('OAUTH_CLIENT_ID')),
      DRAFT_KEY_HASH: Boolean(props.getProperty('DRAFT_KEY_HASH'))
    },
    triggers: triggers
  };
  Logger.log(JSON.stringify(report, null, 2));
  return report;
}

function ensureContactsAnniversaryCol_(ss) {
  var sh = getTab_(ss, 'Contacts');
  var colIdx = CRM_TABS.Contacts.indexOf('anniversary') + 1;
  if (colIdx <= 0) return;
  if (sh.getMaxColumns() < colIdx) {
    sh.insertColumnsAfter(sh.getMaxColumns(), colIdx - sh.getMaxColumns());
  }
  var cur = String(sh.getRange(1, colIdx).getValue() || '').trim();
  if (!cur) {
    sh.getRange(1, colIdx).setValue('anniversary');
  }
}
