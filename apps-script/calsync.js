/**
 * Personal CRM API — Optional read-only Google Calendar attendee match (§6.2).
 * Never stores event titles or descriptions.
 */

function runCalendarSync_(ss, actor, requestId) {
  var config = readConfigMap_(ss);
  if (!toBool_(config.calendar_match_enabled === '' ? 'TRUE' : config.calendar_match_enabled)) {
    return { skipped: true, reason: 'calendar_match_disabled' };
  }

  var contacts = readTable_(ss, 'Contacts', 0).filter(function(c) { return !toBool_(c.archived); });
  var byId = {};
  var emailToContacts = {};
  for (var i = 0; i < contacts.length; i++) {
    var c = contacts[i];
    byId[c.contact_id] = c;
    var emails = [];
    if (c.email) emails.push(normalizeEmail_(c.email));
    splitCsv_(c.alt_emails).forEach(function(ae) {
      var n = normalizeEmail_(ae);
      if (n && emails.indexOf(n) === -1) emails.push(n);
    });
    for (var ei = 0; ei < emails.length; ei++) {
      if (!emailToContacts[emails[ei]]) emailToContacts[emails[ei]] = [];
      emailToContacts[emails[ei]].push(c.contact_id);
    }
  }

  var now = nowDate_();
  var sevenDaysAgo = new Date(now.getTime() - 7 * 86400000);
  var resp = Calendar.Events.list('primary', {
    timeMin: sevenDaysAgo.toISOString(),
    timeMax: now.toISOString(),
    singleEvents: true
  });
  var events = (resp && resp.items) ? resp.items : [];

  var touches = [];
  for (var k = 0; k < events.length; k++) {
    var ev = events[k];
    if (!ev || ev.status === 'cancelled') continue;
    // Skip all-day events (no start.dateTime)
    if (!ev.start || !ev.start.dateTime || !ev.end || !ev.end.dateTime) continue;
    var endDt = parseIsoDate_(ev.end.dateTime);
    var startDt = parseIsoDate_(ev.start.dateTime);
    if (!endDt || !startDt || endDt.getTime() > now.getTime()) continue;

    var attendees = Array.isArray(ev.attendees) ? ev.attendees : [];
    if (attendees.length === 0) continue;

    // Check Camron's own responseStatus != declined
    var camronDeclined = false;
    for (var a = 0; a < attendees.length; a++) {
      if (attendees[a].self && attendees[a].responseStatus === 'declined') {
        camronDeclined = true;
        break;
      }
    }
    if (camronDeclined) continue;

    var matchedCids = {};
    for (var b = 0; b < attendees.length; b++) {
      if (attendees[b].self) continue;
      var aEmail = normalizeEmail_(attendees[b].email);
      var cids = emailToContacts[aEmail] || [];
      for (var ci = 0; ci < cids.length; ci++) {
        matchedCids[cids[ci]] = true;
      }
    }

    var keys = Object.keys(matchedCids);
    for (var m = 0; m < keys.length; m++) {
      var cid = keys[m];
      touches.push({
        contact_id: cid,
        touched_at: formatIsoMt_(startDt),
        channel: 'calendar',
        direction: 'mutual',
        source: 'calendar_sync',
        dedupe_key: 'calendar_sync:' + cid + ':calendar:' + formatUtcMinuteKey_(startDt)
      });
    }
  }

  var summary = insertTouchesBatch_(ss, touches, byId, '');
  setConfigKey_(ss, 'last_cal_sync_at', formatIsoMt_(now));
  writeAudit_(ss, actor || 'calendar_sync', 'sync.calendar', requestId || '', 'touch_batch', 'calendar_sync', null, summary, 'ok');
  return summary;
}
