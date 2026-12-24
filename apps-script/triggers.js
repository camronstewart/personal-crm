/**
 * Personal CRM API — Scheduled triggers & Stage 1 installable onEdit handler.
 */

function nightlyGoogleSync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    var ss = getCrmSpreadsheet_();
    runGmailSync_(ss, 'gmail_sync', '');
    runCalendarSync_(ss, 'calendar_sync', '');
    refreshCalc_(ss);
  } finally {
    lock.releaseLock();
  }
}

function resumeGmailSync() {
  // Remove one-off resume triggers
  var triggers = ScriptApp.getProjectTriggers();
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === 'resumeGmailSync') {
      ScriptApp.deleteTrigger(triggers[i]);
    }
  }
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    var ss = getCrmSpreadsheet_();
    runGmailSync_(ss, 'gmail_sync', '');
    refreshCalc_(ss);
  } finally {
    lock.releaseLock();
  }
}

function dailyQueueBuild() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    var ss = getCrmSpreadsheet_();
    runQueueBuild_(ss, 'script', '', null);
    refreshCalc_(ss);
  } finally {
    lock.releaseLock();
  }
}

function yearlyHolidayTopUp() {
  var ss = getCrmSpreadsheet_();
  var yr = Number(formatDateMt_(nowDate_()).slice(0, 4));
  var added = ensureHolidaysTopUp_(ss, yr, yr + 3);
  if (added > 0) {
    writeAudit_(ss, 'script', 'holidays.topup', '', 'holidays', String(yr), null, { added: added }, 'ok');
  }
}

/**
 * Installable onEdit for Stage 1 iPhone Google Sheets app (Today & Shortlist_Review).
 */
function onPersonalCrmEdit(e) {
  if (!e || !e.range) return;
  var range = e.range;
  if (range.getNumRows() !== 1 || range.getNumColumns() !== 1) return;
  if (!toBool_(e.value)) return; // Only react when a checkbox is ticked TRUE

  var sh = range.getSheet();
  var tabName = sh.getName();
  var row = range.getRow();
  var col = range.getColumn();

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return;
  try {
    var ss = getCrmSpreadsheet_();

    if (tabName === 'Shortlist_Review' && row === 2 && col === 23) {
      // W2 Commit shortlist
      try {
        handleShortlistCommit_(ss, 'sheet', { force: false });
      } catch (err) {
        sh.getRange('W2').setValue(false);
        sh.getRange('X2').setValue('Error: ' + err.message);
        writeAudit_(ss, 'sheet', 'shortlist.commit', '', 'shortlist', 'commit', null, { error: err.message }, 'error');
      }
      refreshCalc_(ss);
      return;
    }

    if (tabName !== 'Today') return;

    // Top control checkboxes: C2 Refresh Gmail/Calendar, E2 Build queue now
    if (row === 2 && col === 3) {
      range.setValue(false);
      runGmailSync_(ss, 'sheet', '');
      runCalendarSync_(ss, 'sheet', '');
      refreshCalc_(ss);
      return;
    }
    if (row === 2 && col === 5) {
      range.setValue(false);
      runQueueBuild_(ss, 'sheet', '', null);
      refreshCalc_(ss);
      return;
    }

    // Queue item row actions (row >= 5, cols H=8..L=12)
    if (row >= 5 && col >= 8 && col <= 12) {
      var qid = String(sh.getRange(row, 1).getValue() || '');
      var cid = String(sh.getRange(row, 2).getValue() || '');
      range.setValue(false);
      if (!qid || !cid) return;

      if (col === 8) {
        handleTouchLog_(ss, 'sheet', { contact_id: cid, kind: 'call' });
      } else if (col === 9) {
        handleTouchLog_(ss, 'sheet', { contact_id: cid, kind: 'in_person' });
      } else if (col === 10) {
        handleQueueMarkSent_(ss, 'sheet', { queue_id: qid });
      } else if (col === 11) {
        handleQueueSnooze_(ss, 'sheet', { queue_id: qid, period: '1w' });
      } else if (col === 12) {
        handleContactMute_(ss, 'sheet', { contact_id: cid, muted: true });
      }
      refreshCalc_(ss);
    }
  } finally {
    lock.releaseLock();
  }
}
