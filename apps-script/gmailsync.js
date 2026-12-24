/**
 * Personal CRM API — Read-only Gmail timestamp sync (§6.1).
 * NEVER reads message body, subject, or snippet. Only internalDate + From/To/Cc address match.
 */

function extractEmailsFromHeader_(headerVal) {
  if (!headerVal) return [];
  var matches = String(headerVal).toLowerCase().match(/[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/g);
  return matches || [];
}

function headerMatchesEmail_(headerVal, targetEmail) {
  var list = extractEmailsFromHeader_(headerVal);
  var target = String(targetEmail || '').toLowerCase();
  return list.indexOf(target) !== -1;
}

function runGmailSync_(ss, actor, requestId) {
  var config = readConfigMap_(ss);
  if (!toBool_(config.gmail_sync_enabled === '' ? 'TRUE' : config.gmail_sync_enabled)) {
    return { skipped: true, reason: 'gmail_sync_disabled' };
  }

  var startMs = nowDate_().getTime();
  var contacts = readTable_(ss, 'Contacts', 0).filter(function(c) { return !toBool_(c.archived); });
  var byId = {};
  for (var i = 0; i < contacts.length; i++) byId[contacts[i].contact_id] = contacts[i];

  var startIdx = Number(config.last_gmail_sync_cursor || 0);
  if (isNaN(startIdx) || startIdx < 0 || startIdx >= contacts.length) startIdx = 0;

  var touches = [];
  var completed = true;
  var nextCursor = 0;

  for (var idx = startIdx; idx < contacts.length; idx++) {
    // 4.5-minute time budget guard (resumes via cursor if >50 contacts take long)
    if (nowDate_().getTime() - startMs > 270000) {
      completed = false;
      nextCursor = idx;
      break;
    }

    var c = contacts[idx];
    var emails = [];
    if (c.email) emails.push(normalizeEmail_(c.email));
    splitCsv_(c.alt_emails).forEach(function(ae) {
      var n = normalizeEmail_(ae);
      if (n && emails.indexOf(n) === -1) emails.push(n);
    });
    if (emails.length === 0) continue;

    for (var ei = 0; ei < emails.length; ei++) {
      var em = emails[ei];
      // Latest inbound
      var inThreads = GmailApp.search('from:' + em, 0, 1);
      if (inThreads && inThreads.length > 0) {
        var inMsgs = inThreads[0].getMessages();
        for (var m1 = inMsgs.length - 1; m1 >= 0; m1--) {
          if (headerMatchesEmail_(inMsgs[m1].getFrom(), em)) {
            var dtIn = inMsgs[m1].getDate();
            touches.push({
              contact_id: c.contact_id,
              touched_at: formatIsoMt_(dtIn),
              channel: 'gmail',
              direction: 'in',
              source: 'gmail_sync',
              dedupe_key: 'gmail_sync:' + c.contact_id + ':gmail:' + formatUtcMinuteKey_(dtIn)
            });
            break;
          }
        }
      }

      // Latest outbound
      var outThreads = GmailApp.search('in:sent to:' + em, 0, 1);
      if (outThreads && outThreads.length > 0) {
        var outMsgs = outThreads[0].getMessages();
        for (var m2 = outMsgs.length - 1; m2 >= 0; m2--) {
          if (headerMatchesEmail_(outMsgs[m2].getTo(), em) || headerMatchesEmail_(outMsgs[m2].getCc(), em)) {
            var dtOut = outMsgs[m2].getDate();
            touches.push({
              contact_id: c.contact_id,
              touched_at: formatIsoMt_(dtOut),
              channel: 'gmail',
              direction: 'out',
              source: 'gmail_sync',
              dedupe_key: 'gmail_sync:' + c.contact_id + ':gmail:' + formatUtcMinuteKey_(dtOut)
            });
            break;
          }
        }
      }
    }
  }

  var summary = insertTouchesBatch_(ss, touches, byId, 'gmail_sync_outgoing');
  summary.completed = completed;
  summary.next_cursor = completed ? 0 : nextCursor;

  setConfigKey_(ss, 'last_gmail_sync_cursor', completed ? '' : String(nextCursor));
  if (completed) {
    setConfigKey_(ss, 'last_gmail_sync_at', formatIsoMt_(nowDate_()));
  } else {
    // Schedule 1-minute resume trigger
    try {
      ScriptApp.newTrigger('resumeGmailSync').timeBased().after(60000).create();
    } catch (e) {}
  }

  writeAudit_(ss, actor || 'gmail_sync', 'sync.gmail', requestId || '', 'touch_batch', 'gmail_sync', null, summary, 'ok');
  return summary;
}
