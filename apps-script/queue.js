/**
 * Personal CRM API — Daily trigger engine (§7.1) & queue item actions (§7.3–7.5).
 */

function isLeapYear_(y) {
  return (y % 4 === 0 && y % 100 !== 0) || (y % 400 === 0);
}

/**
 * Returns YYYY-MM-DD of contact's birthday in the given year (Feb 29 -> Feb 28 in non-leap years).
 */
function birthdayInYear_(birthdayStr, year) {
  if (!birthdayStr) return '';
  var s = String(birthdayStr).trim();
  var m = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(s);
  if (!m) return '';
  var mo = Number(m[2]);
  var da = Number(m[3]);
  if (mo === 2 && da === 29 && !isLeapYear_(year)) da = 28;
  return year + '-' + pad2_(mo) + '-' + pad2_(da);
}

function contactGetsHoliday_(contact, holidayRow) {
  var ov = String(contact.holiday_override || '').trim();
  if (ov.toUpperCase() === 'NONE') return false;
  if (ov.toUpperCase() === 'ALL') return true;
  if (ov) {
    var keys = splitCsv_(ov).map(function(k) { return k.toLowerCase(); });
    return keys.indexOf(String(holidayRow.holiday_key).toLowerCase()) !== -1;
  }
  var defaultTiers = splitCsv_(holidayRow.default_tiers);
  return defaultTiers.indexOf(String(contact.tier)) !== -1;
}

function runQueueBuild_(ss, actor, requestId, overrideDate) {
  var now = overrideDate ? parseIsoDate_(overrideDate) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var todayYear = Number(todayYmd.slice(0, 4));
  var nowIso = formatIsoMt_(now);

  var config = readConfigMap_(ss);
  var headsupDays = Number(config.birthday_headsup_days || 2);
  var headsupTiers = splitCsv_(config.birthday_headsup_tiers || 'Inner Circle,Close Friends & Family');
  var overdueRepeatDays = Number(config.overdue_repeat_days || 14);

  var contacts = readTable_(ss, 'Contacts', 0);
  var holidays = readTable_(ss, 'Holidays', 0);
  var templates = readTable_(ss, 'Templates', 0);
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);

  // 1. Expire prior-day birthday / heads-up / holiday items still open (D-06)
  var expiredCount = 0;
  for (var i = 0; i < qRows.length; i++) {
    var q = qRows[i];
    if ((q.trigger_type === 'birthday' || q.trigger_type === 'birthday_heads_up' || q.trigger_type === 'holiday') &&
        (q.status === 'pending' || q.status === 'opened' || q.status === 'snoozed') &&
        String(q.due_date) < todayYmd) {
      qSh.getRange(q._row, 11).setValue('expired');
      qSh.getRange(q._row, 14).setValue(nowIso);
      qSh.getRange(q._row, 15).setValue('next_day');
      q.status = 'expired';
      expiredCount++;
    }
  }

  // CB-3: Backfill-close stale open overdue items whose contact has been touched
  // (synced or logged, any direction) strictly after the item was created, so items
  // missed by an earlier sync never linger on Today. Closed as 'sent' / 'synced_touch'.
  var staleClosed = 0;
  var staleClosedIds = [];
  var lastTouchedByCid = {};
  for (var lc = 0; lc < contacts.length; lc++) {
    lastTouchedByCid[contacts[lc].contact_id] = contacts[lc].last_touched_at;
  }
  for (var si = 0; si < qRows.length; si++) {
    var sq = qRows[si];
    if (sq.trigger_type !== 'overdue') continue;
    if (!(sq.status === 'pending' || sq.status === 'opened' || sq.status === 'snoozed')) continue;
    var ltRaw = lastTouchedByCid[sq.contact_id];
    if (ltRaw === '' || ltRaw === null || ltRaw === undefined) continue;
    var lt = parseIsoDate_(ltRaw);
    var sqCreated = parseIsoDate_(sq.created_at);
    if (lt && sqCreated && lt.getTime() > sqCreated.getTime()) {
      qSh.getRange(sq._row, 11).setValue('sent');
      if (sq.status === 'snoozed') qSh.getRange(sq._row, 12).setValue('');
      qSh.getRange(sq._row, 14).setValue(nowIso);
      qSh.getRange(sq._row, 15).setValue('synced_touch');
      sq.status = 'sent';
      staleClosed++;
      staleClosedIds.push(String(sq.queue_id));
    }
  }
  if (staleClosed > 0) {
    writeAudit_(ss, actor || 'script', 'queue.auto_close_stale', requestId || '', 'queue_batch', todayYmd, null, { closed: staleClosed, closed_reason: 'synced_touch', queue_ids: staleClosedIds }, 'ok');
  }

  // Index existing trigger_keys and open/recent overdue items
  var existingKeys = {};
  var openOverdueByCid = {};
  var recentDismissedOverdue = {};
  for (var j = 0; j < qRows.length; j++) {
    var qr = qRows[j];
    existingKeys[String(qr.trigger_key)] = true;
    if (qr.trigger_type === 'overdue') {
      if (qr.status === 'pending' || qr.status === 'opened' || qr.status === 'snoozed') {
        openOverdueByCid[qr.contact_id] = qr;
      } else if (qr.status === 'dismissed') {
        var upd = parseIsoDate_(qr.updated_at || qr.created_at);
        if (upd) {
          var daysAgo = daysBetweenDates_(formatDateMt_(upd), todayYmd);
          if (daysAgo < overdueRepeatDays) recentDismissedOverdue[qr.contact_id] = true;
        }
      }
    }
  }

  // Today's enabled holidays
  var todaysHolidays = [];
  for (var h = 0; h < holidays.length; h++) {
    if (toBool_(holidays[h].enabled) && String(holidays[h].date) === todayYmd) {
      todaysHolidays.push(holidays[h]);
    }
  }

  var toAppend = [];
  var counts = { birthday: 0, holiday: 0, birthday_heads_up: 0, overdue: 0, expired: expiredCount, superseded: 0, stale_closed: staleClosed };

  for (var ci = 0; ci < contacts.length; ci++) {
    var c = contacts[ci];
    if (toBool_(c.archived) || toBool_(c.muted)) continue;

    var channel = c.preferred_channel || (c.phone_e164 ? 'iMessage' : 'Gmail');
    var createdTodayForContact = false;

    // Priority 1: Birthday day-of
    var bdayThisYear = birthdayInYear_(c.birthday, todayYear);
    if (bdayThisYear === todayYmd) {
      var bKey = 'bday:' + c.contact_id + ':' + todayYear;
      if (!existingKeys[bKey]) {
        var bDraft = buildTemplateDraft_(templates, c, 'birthday', channel, todayYear, '');
        toAppend.push(rowToArray_('DraftQueue', {
          queue_id: genQueueId_(), contact_id: c.contact_id, trigger_type: 'birthday', trigger_key: bKey,
          due_date: todayYmd, channel: channel, draft_text: bDraft.text, draft_subject: bDraft.subject,
          draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
          created_at: nowIso, updated_at: nowIso, closed_reason: ''
        }));
        existingKeys[bKey] = true;
        counts.birthday++;
      }
      createdTodayForContact = true;
      if (openOverdueByCid[c.contact_id]) {
        var ov1 = openOverdueByCid[c.contact_id];
        qSh.getRange(ov1._row, 11).setValue('dismissed');
        qSh.getRange(ov1._row, 14).setValue(nowIso);
        qSh.getRange(ov1._row, 15).setValue('superseded');
        delete openOverdueByCid[c.contact_id];
        counts.superseded++;
      }
    }

    // Priority 2: Holiday (only if no higher-priority birthday today)
    if (!createdTodayForContact && todaysHolidays.length > 0) {
      for (var hi = 0; hi < todaysHolidays.length; hi++) {
        var hol = todaysHolidays[hi];
        if (!contactGetsHoliday_(c, hol)) continue;
        var hKey = 'hol:' + hol.holiday_key + ':' + c.contact_id + ':' + hol.year;
        if (!existingKeys[hKey]) {
          var hDraft = buildTemplateDraft_(templates, c, 'holiday', channel, hol.year, hol.label);
          toAppend.push(rowToArray_('DraftQueue', {
            queue_id: genQueueId_(), contact_id: c.contact_id, trigger_type: 'holiday', trigger_key: hKey,
            due_date: todayYmd, channel: channel, draft_text: hDraft.text, draft_subject: hDraft.subject,
            draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
            created_at: nowIso, updated_at: nowIso, closed_reason: ''
          }));
          existingKeys[hKey] = true;
          counts.holiday++;
        }
        createdTodayForContact = true;
        if (openOverdueByCid[c.contact_id]) {
          var ov2 = openOverdueByCid[c.contact_id];
          qSh.getRange(ov2._row, 11).setValue('dismissed');
          qSh.getRange(ov2._row, 14).setValue(nowIso);
          qSh.getRange(ov2._row, 15).setValue('superseded');
          delete openOverdueByCid[c.contact_id];
          counts.superseded++;
        }
        break;
      }
    }

    // Priority 3: Birthday heads-up
    if (!createdTodayForContact && headsupDays > 0 && headsupTiers.indexOf(String(c.tier)) !== -1 && c.birthday) {
      var targetYmd = addDaysYmd_(todayYmd, headsupDays);
      var targetYear = Number(targetYmd.slice(0, 4));
      var bdayTarget = birthdayInYear_(c.birthday, targetYear);
      if (bdayTarget === targetYmd) {
        var preKey = 'bdaypre:' + c.contact_id + ':' + targetYear;
        if (!existingKeys[preKey]) {
          var preDraft = buildTemplateDraft_(templates, c, 'birthday_heads_up', channel, targetYear, '');
          toAppend.push(rowToArray_('DraftQueue', {
            queue_id: genQueueId_(), contact_id: c.contact_id, trigger_type: 'birthday_heads_up', trigger_key: preKey,
            due_date: todayYmd, channel: channel, draft_text: preDraft.text, draft_subject: preDraft.subject,
            draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
            created_at: nowIso, updated_at: nowIso, closed_reason: ''
          }));
          existingKeys[preKey] = true;
          counts.birthday_heads_up++;
        }
        createdTodayForContact = true;
      }
    }

    // Priority 4: Overdue check-in
    if (!createdTodayForContact && !openOverdueByCid[c.contact_id] && !recentDismissedOverdue[c.contact_id]) {
      var cadence = getCadenceForContact_(c, config);
      if (cadence !== null) {
        var snoozedUntil = String(c.snoozed_until || '').trim();
        if (!snoozedUntil || snoozedUntil <= todayYmd) {
          var daysSince = computeDaysSince_(c, todayYmd);
          if (daysSince > cadence) {
            var ovKey = 'overdue:' + c.contact_id + ':' + todayYmd;
            if (!existingKeys[ovKey]) {
              var ovDraft = buildTemplateDraft_(templates, c, 'overdue', channel, todayYear, '');
              toAppend.push(rowToArray_('DraftQueue', {
                queue_id: genQueueId_(), contact_id: c.contact_id, trigger_type: 'overdue', trigger_key: ovKey,
                due_date: todayYmd, channel: channel, draft_text: ovDraft.text, draft_subject: ovDraft.subject,
                draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
                created_at: nowIso, updated_at: nowIso, closed_reason: ''
              }));
              existingKeys[ovKey] = true;
              counts.overdue++;
            }
          }
        }
      }
    }
  }

  if (toAppend.length > 0) {
    appendRowsSafe_(qSh, toAppend, 1, 0);
  }
  setConfigKey_(ss, 'last_queue_build_at', nowIso);
  writeAudit_(ss, actor || 'script', 'queue.build', requestId || '', 'queue_batch', todayYmd, null, counts, 'ok');
  return counts;
}

function findQueueRow_(ss, queueId) {
  if (!queueId) throw makeError_('VALIDATION', 'queue_id required');
  var rows = readTable_(ss, 'DraftQueue', 0);
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].queue_id === queueId) return rows[i];
  }
  throw makeError_('NOT_FOUND', 'Queue item not found: ' + queueId);
}

function handleQueueOpened_(ss, actor, req) {
  var q = findQueueRow_(ss, req.queue_id);
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 11).setValue('opened');
  qSh.getRange(q._row, 14).setValue(nowIso);
  writeAudit_(ss, actor, 'queue.opened', req.request_id || '', 'queue', q.queue_id, { status: q.status }, { status: 'opened' }, 'ok');
  return { queue_id: q.queue_id, status: 'opened' };
}

function handleQueueMarkSent_(ss, actor, req) {
  var q = findQueueRow_(ss, req.queue_id);
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 11).setValue('sent');
  qSh.getRange(q._row, 14).setValue(nowIso);
  qSh.getRange(q._row, 15).setValue('marked_sent');

  var kind = q.channel === 'Gmail' ? 'call' : 'imessage';
  var touchRes = handleTouchLog_(ss, actor, {
    contact_id: q.contact_id,
    kind: kind,
    note: '',
    request_id: ''
  });
  writeAudit_(ss, actor, 'queue.mark_sent', req.request_id || '', 'queue', q.queue_id, { status: q.status }, { status: 'sent', touch_id: touchRes.touch_id }, 'ok');
  return { queue_id: q.queue_id, status: 'sent', touch_id: touchRes.touch_id };
}

function handleQueueSnooze_(ss, actor, req) {
  var q = findQueueRow_(ss, req.queue_id);
  var period = String(req.period || '1w');
  var todayYmd = formatDateMt_(nowDate_());
  var until = period === '1m' ? addMonthsYmd_(todayYmd, 1) : addDaysYmd_(todayYmd, 7);
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 11, 1, 2).setValues([['snoozed', until]]);
  qSh.getRange(q._row, 14).setValue(nowIso);

  if (q.trigger_type === 'overdue') {
    var contacts = readTable_(ss, 'Contacts', 0);
    for (var i = 0; i < contacts.length; i++) {
      if (contacts[i].contact_id === q.contact_id) {
        getTab_(ss, 'Contacts').getRange(contacts[i]._row, 17).setValue(until);
        break;
      }
    }
  }
  writeAudit_(ss, actor, 'queue.snooze', req.request_id || '', 'queue', q.queue_id, { status: q.status }, { status: 'snoozed', snoozed_until: until }, 'ok');
  return { queue_id: q.queue_id, status: 'snoozed', snoozed_until: until };
}

function handleQueueDismiss_(ss, actor, req) {
  var q = findQueueRow_(ss, req.queue_id);
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 11).setValue('dismissed');
  qSh.getRange(q._row, 14).setValue(nowIso);
  qSh.getRange(q._row, 15).setValue('dismissed');
  writeAudit_(ss, actor, 'queue.dismiss', req.request_id || '', 'queue', q.queue_id, { status: q.status }, { status: 'dismissed' }, 'ok');
  return { queue_id: q.queue_id, status: 'dismissed' };
}

function handleQueueEditDraft_(ss, actor, req) {
  var q = findQueueRow_(ss, req.queue_id);
  if (!req.draft_text) throw makeError_('VALIDATION', 'draft_text required');
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  var newSubj = req.draft_subject !== undefined ? String(req.draft_subject) : q.draft_subject;
  qSh.getRange(q._row, 7, 1, 3).setValues([[String(req.draft_text), newSubj, 'manual']]);
  qSh.getRange(q._row, 14).setValue(nowIso);
  writeAudit_(ss, actor, 'queue.edit_draft', req.request_id || '', 'queue', q.queue_id, { draft_source: q.draft_source }, { draft_source: 'manual' }, 'ok');
  return { queue_id: q.queue_id, draft_source: 'manual' };
}

function handleQueueUndo_(ss, actor, req) {
  var q = findQueueRow_(ss, req.queue_id);
  var auditRows = readTable_(ss, 'Audit', 0);
  var prevStatus = 'pending';
  for (var i = auditRows.length - 1; i >= 0; i--) {
    var a = auditRows[i];
    if (a.entity === 'queue' && a.entity_id === q.queue_id && a.before_json) {
      try {
        var b = JSON.parse(a.before_json);
        if (b.status) { prevStatus = b.status; break; }
      } catch (e) {}
    }
  }
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 11, 1, 2).setValues([[prevStatus, '']]);
  qSh.getRange(q._row, 14, 1, 2).setValues([[nowIso, '']]);
  writeAudit_(ss, actor, 'queue.undo', req.request_id || '', 'queue', q.queue_id, { status: q.status }, { status: prevStatus }, 'ok');
  return { queue_id: q.queue_id, status: prevStatus };
}

function holidayLabelForQueueItem_(ss, q) {
  if (!q || q.trigger_type !== 'holiday') return '';
  var parts = String(q.trigger_key || '').split(':');
  var holidayKey = parts.length >= 2 ? parts[1] : '';
  if (!holidayKey) return '';
  var holidays = readTable_(ss, 'Holidays', 0);
  for (var i = 0; i < holidays.length; i++) {
    if (String(holidays[i].holiday_key) === holidayKey) return String(holidays[i].label || holidayKey);
  }
  return holidayKey;
}

function recentContextForContact_(ss, contactId) {
  // v2 contract: up to 5 newest-first snippets. This repo stores no message bodies,
  // so return an empty list unless a later private store is added outside source control.
  if (!ss || !contactId) return [];
  return [];
}

function handleQueueResetDraft_(ss, actor, req) {
  if (!req.queue_id) throw makeError_('VALIDATION', 'queue_id required');
  var q = findQueueRow_(ss, req.queue_id);
  if (q.status !== 'pending' && q.status !== 'opened') {
    throw makeError_('VALIDATION', 'Only open queue items can reset drafts');
  }
  var contacts = readTable_(ss, 'Contacts', 0);
  var contact = null;
  for (var i = 0; i < contacts.length; i++) {
    if (contacts[i].contact_id === q.contact_id) { contact = contacts[i]; break; }
  }
  if (!contact) throw makeError_('NOT_FOUND', 'Contact not found: ' + q.contact_id);

  var templates = readTable_(ss, 'Templates', 0);
  var year = Number(String(q.due_date || formatDateMt_(nowDate_())).slice(0, 4));
  var draft = buildTemplateDraft_(templates, contact, q.trigger_type, q.channel, year, holidayLabelForQueueItem_(ss, q));
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 7, 1, 3).setValues([[draft.text, draft.subject, 'template']]);
  qSh.getRange(q._row, 14).setValue(nowIso);
  writeAudit_(ss, actor, 'queue.reset_draft', req.request_id || '', 'queue', q.queue_id, { draft_source: q.draft_source }, { draft_source: 'template' }, 'ok');
  return { queue_id: q.queue_id, draft_text: draft.text, draft_subject: draft.subject, draft_source: 'template' };
}

function handleTodayGet_(ss) {
  var items = readTable_(ss, 'Calc_Today', 0);
  var summaryRows = readTable_(ss, 'Calc_Summary', 0);
  var summary = {};
  for (var i = 0; i < summaryRows.length; i++) {
    summary[String(summaryRows[i].key)] = summaryRows[i].value;
  }

  var qById = {};
  var qRows = readTable_(ss, 'DraftQueue', 0);
  for (var q = 0; q < qRows.length; q++) qById[qRows[q].queue_id] = qRows[q];

  var cById = {};
  var contacts = readTable_(ss, 'Contacts', 0);
  for (var c = 0; c < contacts.length; c++) cById[contacts[c].contact_id] = contacts[c];

  for (var j = 0; j < items.length; j++) {
    var item = items[j];
    var queueRow = qById[item.queue_id];
    var contact = cById[item.contact_id];
    if (queueRow) {
      item.draft_text = queueRow.draft_text || '';
      item.draft_subject = queueRow.draft_subject || '';
      item.draft_source = queueRow.draft_source ? String(queueRow.draft_source) : 'template';
      item.status = queueRow.status || item.status;
    } else {
      item.draft_source = 'template';
    }
    item.first_name = contact ? String(contact.first_name || '') : '';
    item.recent_context = recentContextForContact_(ss, item.contact_id);
  }

  return { items: items, summary: summary };
}
