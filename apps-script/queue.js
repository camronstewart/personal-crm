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

  // 0. Expire group nudge rows past expires_on (v5 Phase A, AC-G4)
  var groupExpireRes = expireGroupNudges_(ss, todayYmd, nowIso);
  if (groupExpireRes.expired_rows > 0) {
    qRows = readTable_(ss, 'DraftQueue', 0);
  }

  // 1. Expire prior-day birthday / heads-up / holiday items still open (D-06)
  var expiredCount = 0;
  for (var i = 0; i < qRows.length; i++) {
    var q = qRows[i];
    if ((q.trigger_type === 'birthday' || q.trigger_type === 'anniversary' || q.trigger_type === 'birthday_heads_up' || q.trigger_type === 'holiday') &&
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
  var counts = { birthday: 0, anniversary: 0, holiday: 0, birthday_heads_up: 0, life_event: 0, overdue: 0, expired: expiredCount, superseded: 0, stale_closed: staleClosed };
  var birthdayTierByCid = {};
  var contactsById = {};
  for (var cbi = 0; cbi < contacts.length; cbi++) contactsById[String(contacts[cbi].contact_id)] = contacts[cbi];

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

    // Priority 1b: Anniversary day-of
    var annivThisYear = birthdayInYear_(c.anniversary, todayYear);
    if (annivThisYear === todayYmd) {
      var aKey = 'anniv:' + c.contact_id + ':' + todayYear;
      if (!existingKeys[aKey]) {
        var aDraft = buildTemplateDraft_(templates, c, 'anniversary', channel, todayYear, '');
        toAppend.push(rowToArray_('DraftQueue', {
          queue_id: genQueueId_(), contact_id: c.contact_id, trigger_type: 'anniversary', trigger_key: aKey,
          due_date: todayYmd, channel: channel, draft_text: aDraft.text, draft_subject: aDraft.subject,
          draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
          created_at: nowIso, updated_at: nowIso, closed_reason: ''
        }));
        existingKeys[aKey] = true;
        counts.anniversary++;
      }
      createdTodayForContact = true;
      if (openOverdueByCid[c.contact_id]) {
        var ovA = openOverdueByCid[c.contact_id];
        qSh.getRange(ovA._row, 11).setValue('dismissed');
        qSh.getRange(ovA._row, 14).setValue(nowIso);
        qSh.getRange(ovA._row, 15).setValue('superseded');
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

    if (createdTodayForContact) {
      birthdayTierByCid[String(c.contact_id)] = true;
    }
  }

  // Priority 3.5 (v5 Phase B): Life events (after birthday tier, before overdue)
  var lifeRes = buildLifeEventQueueRows_(ss, todayYmd, nowIso, contactsById, existingKeys, qRows, birthdayTierByCid);
  for (var lr = 0; lr < lifeRes.rows.length; lr++) {
    toAppend.push(lifeRes.rows[lr]);
  }
  counts.life_event = lifeRes.count;

  // Priority 4: Overdue check-in (suppressed if birthday tier or open life card)
  for (var ci2 = 0; ci2 < contacts.length; ci2++) {
    var c2 = contacts[ci2];
    if (toBool_(c2.archived) || toBool_(c2.muted)) continue;
    if (birthdayTierByCid[String(c2.contact_id)]) continue;
    if (lifeRes.openLifeByCid[String(c2.contact_id)]) continue;
    var ch2 = c2.preferred_channel || (c2.phone_e164 ? 'iMessage' : 'Gmail');

    if (!openOverdueByCid[c2.contact_id] && !recentDismissedOverdue[c2.contact_id]) {
      var cadence = getCadenceForContact_(c2, config);
      if (cadence !== null) {
        var snoozedUntil = String(c2.snoozed_until || '').trim();
        if (!snoozedUntil || snoozedUntil <= todayYmd) {
          var daysSince = computeDaysSince_(c2, todayYmd);
          if (daysSince > cadence) {
            var ovKey = 'overdue:' + c2.contact_id + ':' + todayYmd;
            if (!existingKeys[ovKey]) {
              var ovDraft = buildTemplateDraft_(templates, c2, 'overdue', ch2, todayYear, '');
              toAppend.push(rowToArray_('DraftQueue', {
                queue_id: genQueueId_(), contact_id: c2.contact_id, trigger_type: 'overdue', trigger_key: ovKey,
                due_date: todayYmd, channel: ch2, draft_text: ovDraft.text, draft_subject: ovDraft.subject,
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
  enforceOneCardPerContact_(ss, todayYmd);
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
  if (q.nudge_id) syncGroupNudgeStatus_(ss, q.nudge_id, nowIso);
  var beforeSent = { status: q.status };
  var afterSent = { status: 'sent', touch_id: touchRes.touch_id };
  if (q.trigger_type === 'life_event' && q.event_id) {
    var advSent = advanceLifeEventCheckin_(ss, q.event_id, formatDateMt_(nowDate_()), nowIso);
    beforeSent.event_id = advSent.before.event_id;
    beforeSent.checkin_n = advSent.before.checkin_n;
    beforeSent.next_checkin_on = advSent.before.next_checkin_on;
    beforeSent.event_status = advSent.before.event_status;
    afterSent.event_id = advSent.after.event_id;
    afterSent.checkin_n = advSent.after.checkin_n;
    afterSent.next_checkin_on = advSent.after.next_checkin_on;
    afterSent.event_status = advSent.after.event_status;
  }
  writeAudit_(ss, actor, 'queue.mark_sent', req.request_id || '', 'queue', q.queue_id, beforeSent, afterSent, 'ok');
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
  qSh.getRange(q._row, 15).setValue(q.trigger_type === 'life_event' ? 'life_done' : 'dismissed');
  var beforeDis = { status: q.status };
  var afterDis = { status: 'dismissed' };
  if (q.trigger_type === 'life_event' && q.event_id) {
    var advDis = advanceLifeEventCheckin_(ss, q.event_id, formatDateMt_(nowDate_()), nowIso);
    beforeDis.event_id = advDis.before.event_id;
    beforeDis.checkin_n = advDis.before.checkin_n;
    beforeDis.next_checkin_on = advDis.before.next_checkin_on;
    beforeDis.event_status = advDis.before.event_status;
    afterDis.event_id = advDis.after.event_id;
    afterDis.checkin_n = advDis.after.checkin_n;
    afterDis.next_checkin_on = advDis.after.next_checkin_on;
    afterDis.event_status = advDis.after.event_status;
  }
  writeAudit_(ss, actor, 'queue.dismiss', req.request_id || '', 'queue', q.queue_id, beforeDis, afterDis, 'ok');
  return { queue_id: q.queue_id, status: 'dismissed' };
}

function handleQueueResetDraft_(ss, actor, req) {
  var q = findQueueRow_(ss, req.queue_id);
  var contacts = readTable_(ss, 'Contacts', 0);
  var contact = null;
  for (var i = 0; i < contacts.length; i++) {
    if (contacts[i].contact_id === q.contact_id) { contact = contacts[i]; break; }
  }
  if (!contact) throw makeError_('NOT_FOUND', 'Contact not found: ' + q.contact_id);

  var templates = readTable_(ss, 'Templates', 0);
  var year = Number(String(q.due_date || formatDateMt_(nowDate_())).slice(0, 4)) || nowDate_().getFullYear();
  var holidayLabel = '';
  if (q.trigger_type === 'holiday') {
    var holidays = readTable_(ss, 'Holidays', 0);
    var tk = String(q.trigger_key || '');
    for (var h = 0; h < holidays.length; h++) {
      if (tk.indexOf(String(holidays[h].holiday_key || '')) !== -1) {
        holidayLabel = String(holidays[h].label || '');
        break;
      }
    }
  }

  var rebuilt = buildTemplateDraft_(templates, contact, q.trigger_type, q.channel, year, holidayLabel);
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 7, 1, 3).setValues([[rebuilt.text, rebuilt.subject, 'template']]);
  qSh.getRange(q._row, 14).setValue(nowIso);
  writeAudit_(ss, actor, 'queue.reset_draft', req.request_id || '', 'queue', q.queue_id, { draft_source: q.draft_source }, { draft_source: 'template' }, 'ok');
  return {
    queue_id: q.queue_id,
    draft_text: rebuilt.text,
    draft_subject: rebuilt.subject,
    draft_source: 'template'
  };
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
  var prevLife = null;
  for (var i = auditRows.length - 1; i >= 0; i--) {
    var a = auditRows[i];
    if (a.entity === 'queue' && a.entity_id === q.queue_id && a.before_json) {
      try {
        var b = JSON.parse(a.before_json);
        if (b.status) prevStatus = b.status;
        if (b.event_id && b.checkin_n !== undefined) prevLife = b;
        if (b.status || prevLife) break;
      } catch (e) {}
    }
  }
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 11, 1, 2).setValues([[prevStatus, '']]);
  qSh.getRange(q._row, 14, 1, 2).setValues([[nowIso, '']]);
  if (q.nudge_id) syncGroupNudgeStatus_(ss, q.nudge_id, nowIso);
  if (prevLife && prevLife.event_id) {
    try {
      var evRestore = findLifeEventById_(ss, prevLife.event_id);
      var evSh = getTab_(ss, 'LifeEvents');
      evSh.getRange(evRestore._row, 7, 1, 3).setValues([[
        String(prevLife.next_checkin_on || ''),
        Number(prevLife.checkin_n || 1),
        String(prevLife.event_status || 'active')
      ]]);
      evSh.getRange(evRestore._row, 12).setValue(nowIso);
    } catch (e) {}
  }
  writeAudit_(ss, actor, 'queue.undo', req.request_id || '', 'queue', q.queue_id, { status: q.status }, { status: prevStatus }, 'ok');
  return { queue_id: q.queue_id, status: prevStatus };
}

function computeUpcomingDates_(contacts, todayYmd, windowDays) {
  var win = windowDays !== undefined ? Number(windowDays) : 14;
  var out = [];
  for (var i = 0; i < contacts.length; i++) {
    var c = contacts[i];
    if (toBool_(c.archived) || toBool_(c.muted)) continue;
    if (c.birthday) {
      var bHit = upcomingDateInWindow_(c.birthday, todayYmd, win);
      if (bHit) {
        out.push({
          contact_id: c.contact_id,
          person_id: c.contact_id,
          display_name: c.name,
          first_name: c.first_name || String(c.name || '').split(/\s+/)[0],
          kind: 'birthday',
          date_mmdd: bHit.date_mmdd,
          date_ymd: bHit.date_ymd,
          days_until: bHit.days_until
        });
      }
    }
    if (c.anniversary) {
      var aHit = upcomingDateInWindow_(c.anniversary, todayYmd, win);
      if (aHit) {
        out.push({
          contact_id: c.contact_id,
          person_id: c.contact_id,
          display_name: c.name,
          first_name: c.first_name || String(c.name || '').split(/\s+/)[0],
          kind: 'anniversary',
          date_mmdd: aHit.date_mmdd,
          date_ymd: aHit.date_ymd,
          days_until: aHit.days_until
        });
      }
    }
  }
  out.sort(function(a, b) {
    if (a.days_until !== b.days_until) return a.days_until - b.days_until;
    return String(a.display_name).localeCompare(String(b.display_name));
  });
  return out;
}

function handleTodayGet_(ss) {
  var now = nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);
  // Expire any group nudges whose expires_on <= today on Today refresh (AC-G4)
  var expRes = expireGroupNudges_(ss, todayYmd, nowIso);
  if (expRes.expired_rows > 0) {
    refreshCalc_(ss);
  }
  var items = readTable_(ss, 'Calc_Today', 0);
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var contacts = readTable_(ss, 'Contacts', 0);
  var config = readConfigMap_(ss);

  var draftSourceByQid = {};
  var nudgeIdByQid = {};
  var eventIdByQid = {};
  var triggerKeyByQid = {};
  for (var q = 0; q < qRows.length; q++) {
    draftSourceByQid[String(qRows[q].queue_id)] = String(qRows[q].draft_source || 'template');
    if (qRows[q].nudge_id) nudgeIdByQid[String(qRows[q].queue_id)] = String(qRows[q].nudge_id);
    if (qRows[q].event_id) eventIdByQid[String(qRows[q].queue_id)] = String(qRows[q].event_id);
    triggerKeyByQid[String(qRows[q].queue_id)] = String(qRows[q].trigger_key || '');
  }
  var lifeEventsList = readLifeEventsSafe_(ss);
  var lifeEventById = {};
  for (var lei = 0; lei < lifeEventsList.length; lei++) {
    lifeEventById[String(lifeEventsList[lei].event_id)] = lifeEventsList[lei];
  }
  var nudgesList = readGroupNudgesSafe_(ss);
  var groupNudgesMap = {};
  for (var ni = 0; ni < nudgesList.length; ni++) {
    var gn = nudgesList[ni];
    groupNudgesMap[String(gn.nudge_id)] = {
      nudge_id: String(gn.nudge_id),
      tag: String(gn.tag || ''),
      reason: String(gn.reason || ''),
      reason_text: String(gn.reason_text || ''),
      created_on: String(gn.created_on || ''),
      expires_on: String(gn.expires_on || ''),
      status: String(gn.status || '')
    };
  }
  var contactById = {};
  for (var ci = 0; ci < contacts.length; ci++) {
    contactById[String(contacts[ci].contact_id)] = contacts[ci];
  }

  var contextMap = getRecentContextByContactMap_(ss);
  ensureNotesSchema_(ss);
  var pendingMap = pendingSuggestionCountMap_(ss);
  for (var k = 0; k < items.length; k++) {
    items[k].draft_source = draftSourceByQid[String(items[k].queue_id)] || 'template';
    items[k].nudge_id = nudgeIdByQid[String(items[k].queue_id)] || '';
    items[k].event_id = eventIdByQid[String(items[k].queue_id)] || '';
    if (items[k].trigger_type === 'life_event' && items[k].event_id && lifeEventById[items[k].event_id]) {
      var lev = lifeEventById[items[k].event_id];
      var tkParts = String(triggerKeyByQid[String(items[k].queue_id)] || '').split(':');
      var cn = Number(tkParts[2] || lev.checkin_n || 1);
      var cObj = contactById[String(items[k].contact_id)];
      items[k].life_event = {
        event_id: String(lev.event_id),
        kind: String(lev.kind || ''),
        label: String(lev.label || ''),
        event_date: String(lev.event_date || ''),
        checkin_n: cn,
        tone: String(lev.tone || (isGentleLifeKind_(lev.kind) ? 'gentle' : 'normal')),
        reason_line: buildLifeEventReasonLine_(lev, cObj, cn)
      };
      if (cObj && cObj.last_touched_at) {
        var ds = computeDaysSince_(cObj, todayYmd);
        items[k].talked_recently = (ds >= 0 && ds <= 3);
      } else {
        items[k].talked_recently = false;
      }
    }
    items[k].recent_context = contextMap[String(items[k].contact_id)] || [];
    var c = contactById[String(items[k].contact_id)];
    if (c) {
      var remember = publicContactRemember_(c);
      items[k].tier = c.tier || '';
      items[k].cadence_days = getCadenceForContact_(c, config);
      items[k].cadence_days_override = c.cadence_days_override || '';
      items[k].birthday = c.birthday || '';
      items[k].anniversary = c.anniversary || '';
      items[k].context_note = c.context_note || items[k].context_note || '';
      items[k].tags = remember.tags;
      items[k].spouse_name = remember.spouse_name;
      items[k].kids = remember.kids;
      items[k].how_we_know = remember.how_we_know;
      items[k].spouse_kids = remember.spouse_kids;
      items[k].pending_suggestions = pendingMap[String(c.contact_id)] || 0;
    }
  }
  var summaryRows = readTable_(ss, 'Calc_Summary', 0);
  var summary = {};
  for (var i = 0; i < summaryRows.length; i++) {
    summary[String(summaryRows[i].key)] = summaryRows[i].value;
  }
  var upcomingDates = computeUpcomingDates_(contacts, todayYmd, 14);
  return { items: items, summary: summary, upcoming_dates: upcomingDates, tags: listCatalogTags_(ss), group_nudges: groupNudgesMap, pending_life_suggestions: readPendingSuggestions_(ss).filter(function(s) {
    return String(s.field_hint) === 'life_event';
  }).map(function(s) {
    var ct = contactById[s.contact_id];
    return {
      suggestion_id: s.suggestion_id,
      contact_id: s.contact_id,
      contact_name: ct ? String(ct.name || '') : '',
      fact_text: s.fact_text,
      field_hint: 'life_event',
      event_type: s.event_type,
      event_date: s.event_date,
      checkin_offsets: s.checkin_offsets,
      source: s.source,
      source_date: s.source_date,
      source_ref: s.source_ref,
      created_at: s.created_at
    };
  }) };
}

/**
 * v3: Queues pending Birthday / Anniversary drafts for active contacts whose
 * birthday or anniversary is TODAY (America/Denver). Callable by Camron (dates.queue_today)
 * and by Gandalf's daily AI drafting routine (draft.queue_dates via DRAFT_KEY).
 * Strictly draft-and-approve only; idempotent; never overwrites manual edits or sent items.
 */
function handleDatesQueueToday_(ss, actor, req) {
  var now = (req && req.override_date) ? parseIsoDate_(req.override_date) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var todayYear = Number(todayYmd.slice(0, 4));
  var nowIso = formatIsoMt_(now);

  var contacts = readTable_(ss, 'Contacts', 0);
  var templates = readTable_(ss, 'Templates', 0);
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);

  var existingKeys = {};
  for (var i = 0; i < qRows.length; i++) {
    existingKeys[String(qRows[i].trigger_key)] = qRows[i];
  }

  var toAppend = [];
  var queuedIds = [];
  var queuedBirthdays = 0;
  var queuedAnniversaries = 0;
  var skippedExisting = 0;

  for (var ci = 0; ci < contacts.length; ci++) {
    var c = contacts[ci];
    if (toBool_(c.archived) || toBool_(c.muted)) continue;
    var channel = c.preferred_channel || (c.phone_e164 ? 'iMessage' : 'Gmail');

    if (c.birthday && birthdayInYear_(c.birthday, todayYear) === todayYmd) {
      var bKey = 'bday:' + c.contact_id + ':' + todayYear;
      if (existingKeys[bKey]) {
        skippedExisting++;
      } else {
        var bDraft = buildTemplateDraft_(templates, c, 'birthday', channel, todayYear, '');
        var bQid = genQueueId_();
        toAppend.push(rowToArray_('DraftQueue', {
          queue_id: bQid, contact_id: c.contact_id, trigger_type: 'birthday', trigger_key: bKey,
          due_date: todayYmd, channel: channel, draft_text: bDraft.text, draft_subject: bDraft.subject,
          draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
          created_at: nowIso, updated_at: nowIso, closed_reason: ''
        }));
        existingKeys[bKey] = true;
        queuedIds.push(bQid);
        queuedBirthdays++;
      }
    }

    if (c.anniversary && birthdayInYear_(c.anniversary, todayYear) === todayYmd) {
      var aKey = 'anniv:' + c.contact_id + ':' + todayYear;
      if (existingKeys[aKey]) {
        skippedExisting++;
      } else {
        var aDraft = buildTemplateDraft_(templates, c, 'anniversary', channel, todayYear, '');
        var aQid = genQueueId_();
        toAppend.push(rowToArray_('DraftQueue', {
          queue_id: aQid, contact_id: c.contact_id, trigger_type: 'anniversary', trigger_key: aKey,
          due_date: todayYmd, channel: channel, draft_text: aDraft.text, draft_subject: aDraft.subject,
          draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
          created_at: nowIso, updated_at: nowIso, closed_reason: ''
        }));
        existingKeys[aKey] = true;
        queuedIds.push(aQid);
        queuedAnniversaries++;
      }
    }
  }

  if (toAppend.length > 0) {
    appendRowsSafe_(qSh, toAppend, 1, 0);
  }
  var res = {
    date: todayYmd,
    queued_birthdays: queuedBirthdays,
    queued_anniversaries: queuedAnniversaries,
    skipped_existing: skippedExisting,
    queued_ids: queuedIds
  };
  writeAudit_(ss, actor, 'dates.queue_today', (req && req.request_id) || '', 'queue_batch', todayYmd, null, res, 'ok');
  return res;
}

var CAMPAIGN_TEMPLATES = {
  new_years: {
    label: "New Year's",
    text: "Happy New Year {first_name}! Hope this year brings great things for you and yours.",
    subject: "Happy New Year!"
  },
  thanksgiving: {
    label: "Thanksgiving",
    text: "Happy Thanksgiving {first_name}! Grateful to have you in my corner — hope you have a great day.",
    subject: "Happy Thanksgiving!"
  },
  christmas: {
    label: "Christmas",
    text: "Merry Christmas {first_name}! Wishing you and your family a wonderful holiday.",
    subject: "Merry Christmas!"
  },
  custom: {
    label: "Custom",
    text: "Hey {first_name}, hope you're doing great! Just wanted to check in.",
    subject: "Checking in"
  }
};

function normalizeCampaignOccasion_(raw) {
  var s = String(raw || 'custom').trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_|_$/g, '');
  return s || 'custom';
}

function renderCampaignMessage_(templateStr, contact) {
  var first = String(contact.first_name || String(contact.name || '').split(/\s+/)[0] || '').trim();
  return String(templateStr || '')
    .replace(/\{first_name\}/g, first)
    .replace(/\{first\}/g, first)
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function evaluateCampaignMatches_(ss, req) {
  var occasion = normalizeCampaignOccasion_(req.occasion);
  var tpl = CAMPAIGN_TEMPLATES[occasion] || { label: String(req.occasion || 'Campaign'), text: CAMPAIGN_TEMPLATES.custom.text, subject: 'Checking in' };
  var customMsg = req.custom_message !== undefined ? String(req.custom_message).trim() : '';
  if (occasion === 'custom' && !customMsg) {
    throw makeError_('VALIDATION', 'custom_message is required for custom campaign');
  }
  var messageTpl = customMsg || tpl.text;
  var subjectTpl = req.custom_subject !== undefined && String(req.custom_subject).trim()
    ? String(req.custom_subject).trim()
    : tpl.subject;

  var rawTiers = Array.isArray(req.tiers) ? req.tiers : splitCsv_(req.tiers || '');
  var tierSet = {};
  var filterByTier = false;
  for (var t = 0; t < rawTiers.length; t++) {
    var normT = normalizeTierInput_(rawTiers[t]);
    if (normT) { tierSet[normT] = true; filterByTier = true; }
  }

  var rawTags = Array.isArray(req.tags) ? req.tags : splitCsv_(req.tags || '');
  var tags = rawTags.map(function(x) { return String(x).trim().toLowerCase(); }).filter(Boolean);

  var now = (req && req.override_date) ? parseIsoDate_(req.override_date) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var todayYear = Number(todayYmd.slice(0, 4));

  var contacts = readTable_(ss, 'Contacts', 0);
  var qRows = readTable_(ss, 'DraftQueue', 0);

  // Index existing queue items for this occasion/year (both camp: and hol: keys)
  var existingByCid = {};
  var manualByCid = {};
  for (var q = 0; q < qRows.length; q++) {
    var qr = qRows[q];
    var tk = String(qr.trigger_key || '');
    var sameOccasion = (tk === ('camp:' + occasion + ':' + qr.contact_id + ':' + todayYear)) ||
      (tk === ('hol:' + occasion + ':' + qr.contact_id + ':' + todayYear));
    if (sameOccasion) {
      if (qr.draft_source === 'manual' && (qr.status === 'pending' || qr.status === 'opened' || qr.status === 'snoozed')) {
        manualByCid[qr.contact_id] = true;
      } else {
        existingByCid[qr.contact_id] = true;
      }
    }
  }

  var matched = [];
  var toQueue = [];
  var skippedExisting = 0;
  var skippedManual = 0;

  for (var i = 0; i < contacts.length; i++) {
    var c = contacts[i];
    if (toBool_(c.archived) || toBool_(c.muted)) continue;
    if (filterByTier && !tierSet[String(c.tier || '')]) continue;
    if (tags.length > 0) {
      var hay = (String(c.context_note || '') + ' ' + String(c.holiday_override || '') + ' ' + String(c.spouse_kids || '') + ' ' + String(c.tags || '') + ' ' + String(c.how_we_know || '')).toLowerCase();
      var tagHit = false;
      for (var tg = 0; tg < tags.length; tg++) {
        if (contactHasTag_(c, tags[tg]) || hay.indexOf(tags[tg]) !== -1) { tagHit = true; break; }
      }
      if (!tagHit) continue;
    }
    matched.push(c);
    if (manualByCid[c.contact_id]) {
      skippedManual++;
    } else if (existingByCid[c.contact_id]) {
      skippedExisting++;
    } else {
      toQueue.push(c);
    }
  }

  return {
    occasion: occasion,
    label: tpl.label,
    todayYmd: todayYmd,
    todayYear: todayYear,
    messageTpl: messageTpl,
    subjectTpl: subjectTpl,
    matched: matched,
    toQueue: toQueue,
    skippedExisting: skippedExisting,
    skippedManual: skippedManual
  };
}

function handleCampaignPreview_(ss, req) {
  var ev = evaluateCampaignMatches_(ss, req || {});
  var sampleContact = ev.toQueue[0] || ev.matched[0] || { first_name: 'Friend', name: 'Friend' };
  return {
    occasion: ev.occasion,
    label: ev.label,
    match_count: ev.matched.length,
    will_queue_count: ev.toQueue.length,
    already_queued_count: ev.skippedExisting,
    manual_protected_count: ev.skippedManual,
    preview_names: ev.matched.slice(0, 8).map(function(c) { return c.name; }),
    sample_draft: renderCampaignMessage_(ev.messageTpl, sampleContact)
  };
}

function handleCampaignQueue_(ss, actor, req) {
  var ev = evaluateCampaignMatches_(ss, req || {});
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  var toAppend = [];
  var queueIds = [];

  for (var i = 0; i < ev.toQueue.length; i++) {
    var c = ev.toQueue[i];
    var channel = c.preferred_channel || (c.phone_e164 ? 'iMessage' : 'Gmail');
    var qid = genQueueId_();
    var cKey = 'camp:' + ev.occasion + ':' + c.contact_id + ':' + ev.todayYear;
    var text = renderCampaignMessage_(ev.messageTpl, c);
    var subj = channel === 'Gmail' ? renderCampaignMessage_(ev.subjectTpl, c) : '';
    toAppend.push(rowToArray_('DraftQueue', {
      queue_id: qid, contact_id: c.contact_id, trigger_type: 'campaign', trigger_key: cKey,
      due_date: ev.todayYmd, channel: channel, draft_text: text, draft_subject: subj,
      draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
      created_at: nowIso, updated_at: nowIso, closed_reason: ''
    }));
    queueIds.push(qid);
  }

  if (toAppend.length > 0) {
    appendRowsSafe_(qSh, toAppend, 1, 0);
  }

  var res = {
    occasion: ev.occasion,
    label: ev.label,
    queued: queueIds.length,
    skipped_existing: ev.skippedExisting,
    skipped_manual: ev.skippedManual,
    queue_ids: queueIds
  };
  writeAudit_(ss, actor, 'campaign.queue', (req && req.request_id) || '', 'campaign', ev.occasion + ':' + ev.todayYear, null, res, 'ok');
  return res;
}
