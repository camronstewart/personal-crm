/**
 * Personal CRM API — Web App HTTP entrypoints (doGet / doPost), RBAC, LockService, idempotency.
 */

var ROLE_ACTIONS = {
  public: ['auth.pair', 'auth.code'],
  sync: ['sync.lookup', 'sync.push_touches', 'sync.push_context', 'sync.push_dates', 'sync.report', 'shortlist.push'],
  draftbot: ['draft.pull', 'draft.propose', 'draft.queue_dates', 'suggestion.push', 'life.extract_pull'],
  camron: [
    'auth.devices', 'auth.revoke', 'today.get',
    'queue.opened', 'queue.mark_sent', 'queue.snooze', 'queue.dismiss',
    'queue.edit_draft', 'queue.reset_draft', 'queue.gmail_draft', 'queue.undo', 'queue.build',
    'touch.log', 'contacts.list', 'contact.get', 'contact.save', 'contact.add', 'contact.update', 'contact.note', 'contact.snooze', 'contact.mute', 'contact.archive', 'contacts.import', 'dates.queue_today', 'campaign.preview', 'campaign.queue',
    'shortlist.get', 'shortlist.update', 'shortlist.commit',
    'config.get', 'config.set', 'sync.run_google',
    'tags.list', 'suggestion.accept', 'suggestion.dismiss',
    'group.preview', 'group.queue', 'group.update_member', 'group.add_back', 'group.close',
    'life.save', 'life.done', 'life.snooze', 'life.end', 'life.list'
  ]
};

var READ_ONLY_ACTIONS = {
  'auth.devices': true, 'today.get': true, 'contacts.list': true, 'contact.get': true,
  'shortlist.get': true, 'config.get': true, 'sync.lookup': true, 'draft.pull': true, 'campaign.preview': true,
  'tags.list': true, 'group.preview': true, 'life.list': true, 'life.extract_pull': true
};

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function doGet() {
  return jsonResponse_({ ok: true, data: { service: 'Personal CRM API', schema_version: 7, tz: CRM_TZ } });
}

function doPost(e) {
  var bodyText = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
  var req;
  try {
    req = JSON.parse(bodyText);
  } catch (err) {
    return jsonResponse_({ ok: false, error: { code: 'VALIDATION', message: 'Invalid JSON body' } });
  }
  return jsonResponse_(dispatchApiRequest_(req));
}

function dispatchApiRequest_(req) {
  try {
    var action = String(req.action || '');
    if (!action) throw makeError_('VALIDATION', 'action is required');

    var auth = authenticateRequest_(req);
    var allowed = ROLE_ACTIONS[auth.role] || [];
    if (allowed.indexOf(action) === -1) {
      throw makeError_('FORBIDDEN', 'Role ' + auth.role + ' is not allowed to call ' + action);
    }

    var ss = getCrmSpreadsheet_();
    ensureNotesSchema_(ss);
    ensureV5Schema_(ss);
    var isReadOnly = !!READ_ONLY_ACTIONS[action];

    if (isReadOnly) {
      return { ok: true, data: executeAction_(ss, auth, action, req) };
    }

    var lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) {
      throw makeError_('LOCKED', 'Server busy; please retry');
    }
    try {
      // Idempotency for Camron writes with request_id
      if (auth.role === 'camron' && req.request_id) {
        var dup = findAuditByRequestId_(ss, req.request_id);
        if (dup) {
          var parsed = dup.after_json ? JSON.parse(dup.after_json) : {};
          return { ok: true, data: parsed, dup: true };
        }
      }
      var data = executeAction_(ss, auth, action, req);
      if (action !== 'auth.pair' && action !== 'auth.code') {
        enforceOneCardPerContact_(ss, formatDateMt_(nowDate_()));
        refreshCalc_(ss);
      }
      return { ok: true, data: data };
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    var code = err && err.crmCode ? err.crmCode : 'ERROR';
    return { ok: false, error: { code: code, message: String(err && err.message ? err.message : err) } };
  }
}

function executeAction_(ss, auth, action, req) {
  switch (action) {
    case 'auth.pair': return handleAuthPair_(ss, req);
    case 'auth.code': return handleAuthCode_(ss, req);
    case 'auth.devices': return handleAuthDevices_();
    case 'auth.revoke': return handleAuthRevoke_(ss, auth.actor, req);
    case 'today.get': return handleTodayGet_(ss);
    case 'queue.opened': return handleQueueOpened_(ss, auth.actor, req);
    case 'queue.mark_sent': return handleQueueMarkSent_(ss, auth.actor, req);
    case 'queue.snooze': return handleQueueSnooze_(ss, auth.actor, req);
    case 'queue.dismiss': return handleQueueDismiss_(ss, auth.actor, req);
    case 'queue.edit_draft': return handleQueueEditDraft_(ss, auth.actor, req);
    case 'queue.reset_draft': return handleQueueResetDraft_(ss, auth.actor, req);
    case 'queue.gmail_draft': return handleQueueGmailDraft_(ss, auth.actor, req);
    case 'queue.undo': return handleQueueUndo_(ss, auth.actor, req);
    case 'queue.build': return runQueueBuild_(ss, auth.actor, req.request_id || '', req.override_date || null);
    case 'touch.log': return handleTouchLog_(ss, auth.actor, req);
    case 'contacts.list': return handleContactsList_(ss, req);
    case 'contact.get': return handleContactGet_(ss, req);
    case 'contact.save': return handleContactSave_(ss, auth.actor, req);
    case 'contact.add': return handleContactAdd_(ss, auth.actor, req);
    case 'contacts.import': return handleContactsImport_(ss, auth.actor, req);
    case 'contact.update': return handleContactUpdate_(ss, auth.actor, req);
    case 'contact.note': return handleContactNote_(ss, auth.actor, req);
    case 'contact.snooze': return handleContactSnooze_(ss, auth.actor, req);
    case 'dates.queue_today': return handleDatesQueueToday_(ss, auth.actor, req);
    case 'campaign.preview': return handleCampaignPreview_(ss, req);
    case 'campaign.queue': return handleCampaignQueue_(ss, auth.actor, req);
    case 'contact.mute': return handleContactMute_(ss, auth.actor, req);
    case 'contact.archive': return handleContactArchive_(ss, auth.actor, req);
    case 'shortlist.get': return handleShortlistGet_(ss);
    case 'shortlist.update': return handleShortlistUpdate_(ss, auth.actor, req);
    case 'shortlist.commit': return handleShortlistCommit_(ss, auth.actor, req);
    case 'config.get': return handleConfigGet_(ss);
    case 'config.set': return handleConfigSet_(ss, auth.actor, req);
    case 'sync.run_google':
      return {
        gmail: runGmailSync_(ss, auth.actor, req.request_id || ''),
        calendar: runCalendarSync_(ss, auth.actor, req.request_id || '')
      };
    case 'sync.lookup': return handleSyncLookup_(ss);
    case 'sync.push_touches': return handleSyncPushTouches_(ss, auth.actor, req);
    case 'sync.push_context': return handleSyncPushContext_(ss, auth.actor, req);
    case 'sync.push_dates': return handleSyncPushDates_(ss, auth.actor, req);
    case 'sync.report': return handleSyncReport_(ss, auth.actor, req);
    case 'shortlist.push': return handleShortlistPush_(ss, auth.actor, req);
    case 'draft.pull': return handleDraftPull_(ss);
    case 'draft.propose': return handleDraftPropose_(ss, auth.actor, req);
    case 'draft.queue_dates': return handleDatesQueueToday_(ss, auth.actor, req);
    case 'tags.list': return handleTagsList_(ss);
    case 'suggestion.push': return handleSuggestionPush_(ss, auth.actor, req);
    case 'suggestion.accept': return handleSuggestionAccept_(ss, auth.actor, req);
    case 'suggestion.dismiss': return handleSuggestionDismiss_(ss, auth.actor, req);
    case 'group.preview': return handleGroupPreview_(ss, req);
    case 'group.queue': return handleGroupQueue_(ss, auth.actor, req);
    case 'group.update_member': return handleGroupUpdateMember_(ss, auth.actor, req);
    case 'group.add_back': return handleGroupAddBack_(ss, auth.actor, req);
    case 'group.close': return handleGroupClose_(ss, auth.actor, req);
    case 'life.save': return handleLifeSave_(ss, auth.actor, req);
    case 'life.done': return handleLifeDone_(ss, auth.actor, req);
    case 'life.snooze': return handleLifeSnooze_(ss, auth.actor, req);
    case 'life.end': return handleLifeEnd_(ss, auth.actor, req);
    case 'life.list': return handleLifeList_(ss, req);
    case 'life.extract_pull': return handleLifeExtractPull_(ss, req);
    default: throw makeError_('VALIDATION', 'Unknown action: ' + action);
  }
}
