/**
 * Personal CRM API — Materializes Calc_Today, Calc_Summary, and Stage 1 Today tab.
 */

function badgeForTrigger_(triggerType, triggerKey) {
  if (triggerType === 'birthday') return '🎂 Birthday';
  if (triggerType === 'anniversary') return '💍 Anniversary';
  if (triggerType === 'campaign') {
    var ck = String(triggerKey || '');
    if (ck.indexOf('new_years') !== -1) return '🎆 New Year';
    if (ck.indexOf('thanksgiving') !== -1) return '🦃 Thanksgiving';
    if (ck.indexOf('christmas') !== -1) return '🎄 Christmas';
    return '📣 Campaign';
  }
  if (triggerType === 'birthday_heads_up') return '🎂-2d Heads-up';
  if (triggerType === 'holiday') {
    var k = String(triggerKey || '');
    if (k.indexOf('christmas') !== -1) return '🎄 Christmas';
    if (k.indexOf('thanksgiving') !== -1) return '🦃 Thanksgiving';
    if (k.indexOf('new_years') !== -1) return '🎆 New Year';
    if (k.indexOf('easter') !== -1) return '🐣 Easter';
    if (k.indexOf('mothers_day') !== -1) return '💐 Mother Day';
    if (k.indexOf('fathers_day') !== -1) return '👔 Father Day';
    return '🎉 Holiday';
  }
  if (triggerType === 'life_event') return '🌱 Follow-up';
  if (triggerType === 'group') return '👥 Group nudge';
  return '⏰ Overdue';
}

function triggerSortRank_(triggerType) {
  if (triggerType === 'birthday' || triggerType === 'anniversary') return 1;
  if (triggerType === 'holiday' || triggerType === 'campaign') return 2;
  if (triggerType === 'birthday_heads_up') return 3;
  if (triggerType === 'life_event') return 4;
  if (triggerType === 'group') return 5;
  return 6;
}

function refreshCalc_(ss) {
  var now = nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);
  var config = readConfigMap_(ss);

  var contacts = readTable_(ss, 'Contacts', 0);
  var byId = {};
  var activeCount = 0;
  var mutedCount = 0;
  var overdueCount = 0;
  var bdaysNext7d = 0;
  var yearNow = Number(todayYmd.slice(0, 4));
  var plus7Ymd = addDaysYmd_(todayYmd, 7);

  for (var i = 0; i < contacts.length; i++) {
    var c = contacts[i];
    byId[c.contact_id] = c;
    if (toBool_(c.archived)) continue;
    if (toBool_(c.muted)) { mutedCount++; continue; }
    activeCount++;
    var cad = getCadenceForContact_(c, config);
    if (cad !== null && computeDaysSince_(c, todayYmd) > cad) overdueCount++;
    if (c.birthday) {
      var b1 = birthdayInYear_(c.birthday, yearNow);
      var b2 = birthdayInYear_(c.birthday, yearNow + 1);
      if ((b1 >= todayYmd && b1 <= plus7Ymd) || (b2 >= todayYmd && b2 <= plus7Ymd)) bdaysNext7d++;
    }
  }

  // Open queue items (enforce one outreach card per contact per day, Design §4.2 / AC-S1)
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var bestByCid = {};
  for (var j = 0; j < qRows.length; j++) {
    var q = qRows[j];
    var isOpen = (q.status === 'pending' || q.status === 'opened' || (q.status === 'snoozed' && String(q.snoozed_until || '') <= todayYmd));
    if (!isOpen) continue;
    var contact = byId[q.contact_id];
    if (!contact || toBool_(contact.archived) || toBool_(contact.muted)) continue;
    var cidKey = String(q.contact_id);
    var existingBest = bestByCid[cidKey];
    if (existingBest) {
      var rNew = outreachPriorityRank_(q.trigger_type);
      var rOld = outreachPriorityRank_(existingBest.trigger_type);
      if (rNew > rOld) continue;
      if (rNew === rOld) {
        var sNew = q.status === 'opened' ? 0 : 1;
        var sOld = existingBest.status === 'opened' ? 0 : 1;
        if (sNew > sOld) continue;
        if (sNew === sOld && String(q.created_at || '') >= String(existingBest.created_at || '')) continue;
      }
    }
    bestByCid[cidKey] = q;
  }
  var chosenRows = Object.keys(bestByCid).map(function(k) { return bestByCid[k]; });
  var openItems = [];
  for (var j2 = 0; j2 < chosenRows.length; j2++) {
    var q = chosenRows[j2];
    var contact = byId[q.contact_id];
    var cadence = getCadenceForContact_(contact, config);
    var daysSince = computeDaysSince_(contact, todayYmd);
    var daysOverdue = (cadence !== null && daysSince > cadence) ? (daysSince - cadence) : 0;

    openItems.push({
      queue_id: q.queue_id,
      contact_id: q.contact_id,
      name: contact.name,
      trigger_type: q.trigger_type,
      badge: badgeForTrigger_(q.trigger_type, q.trigger_key),
      due_date: q.due_date,
      days_overdue: daysOverdue,
      channel: q.channel,
      phone_e164: contact.phone_e164 || '',
      email: contact.email || '',
      draft_text: q.draft_text || '',
      draft_subject: q.draft_subject || '',
      status: q.status,
      last_touched_at: contact.last_touched_at || '',
      context_note: contact.context_note || ''
    });
  }

  openItems.sort(function(a, b) {
    var ra = triggerSortRank_(a.trigger_type);
    var rb = triggerSortRank_(b.trigger_type);
    if (ra !== rb) return ra - rb;
    if (b.days_overdue !== a.days_overdue) return b.days_overdue - a.days_overdue;
    return String(a.name).localeCompare(String(b.name));
  });

  // Write Calc_Today
  var ctSh = getTab_(ss, 'Calc_Today');
  var ctClear = Math.max(lastDataRow_(ctSh, 1, 0) - 1, openItems.length, 1);
  ctSh.getRange(2, 1, ctClear, CRM_TABS.Calc_Today.length).clearContent();
  if (openItems.length > 0) {
    ctSh.getRange(2, 1, openItems.length, CRM_TABS.Calc_Today.length).setValues(
      openItems.map(function(it) { return rowToArray_('Calc_Today', it); })
    );
  }

  // Next holiday
  var holidays = readTable_(ss, 'Holidays', 0);
  var nextHol = '';
  for (var h = 0; h < holidays.length; h++) {
    if (toBool_(holidays[h].enabled) && String(holidays[h].date) >= todayYmd) {
      nextHol = holidays[h].label + ' (' + holidays[h].date + ')';
      break;
    }
  }

  // Touches in last 7 days
  var touches = readTable_(ss, 'TouchLog', 0);
  var sevenDaysAgoMs = now.getTime() - 7 * 86400000;
  var touches7d = 0;
  for (var t = 0; t < touches.length; t++) {
    var td = parseIsoDate_(touches[t].touched_at);
    if (td && td.getTime() >= sevenDaysAgoMs) touches7d++;
  }

  // Mac sync stale check (OC-1 v1.1: 5-day threshold, configurable)
  var staleDays = Number(config.mac_sync_stale_days || 5);
  var lastMacDt = parseIsoDate_(config.last_mac_sync_at);
  var macStale = !lastMacDt || ((now.getTime() - lastMacDt.getTime()) > staleDays * 86400000);

  // Shortlist state
  var slRows = readTable_(ss, 'Shortlist_Review', 2);
  var shortlistState = config.shortlist_committed_at ? 'committed' : (slRows.length > 0 ? 'review' : 'empty');

  var summaryRows = [
    ['contacts_active', activeCount],
    ['contacts_muted', mutedCount],
    ['overdue_count', overdueCount],
    ['due_today_count', openItems.length],
    ['birthdays_next_7d', bdaysNext7d],
    ['next_holiday', nextHol],
    ['touches_7d', touches7d],
    ['queue_open', openItems.length],
    ['last_mac_sync_at', config.last_mac_sync_at || ''],
    ['last_gmail_sync_at', config.last_gmail_sync_at || ''],
    ['last_cal_sync_at', config.last_cal_sync_at || ''],
    ['mac_sync_stale', macStale],
    ['shortlist_state', shortlistState],
    ['refreshed_at', nowIso]
  ];

  var csSh = getTab_(ss, 'Calc_Summary');
  csSh.getRange(2, 1, summaryRows.length, 2).setValues(summaryRows);

  // Update Stage 1 Today tab
  var todaySh = getTab_(ss, 'Today');
  var macLabel = config.last_mac_sync_at ? ('Mac ' + String(config.last_mac_sync_at).slice(5, 16).replace('T', ' ') + (macStale ? ' ⚠' : ' ✓')) : 'Mac not synced';
  var gmailLabel = config.last_gmail_sync_at ? ('Gmail ' + String(config.last_gmail_sync_at).slice(5, 16).replace('T', ' ') + ' ✓') : 'Gmail pending';
  todaySh.getRange('C1').setValue(macLabel + ' · ' + gmailLabel);
  todaySh.getRange('E1').setValue(openItems.length);

  var todayClear = Math.max(lastDataRow_(todaySh, 4, 0) - 4, openItems.length, 1);
  todaySh.getRange(5, 1, todayClear, CRM_TABS.Today.length).clearContent();
  if (openItems.length > 0) {
    var displayRows = openItems.map(function(it) {
      return [
        it.queue_id, it.contact_id, it.name, it.badge, it.days_overdue, it.channel,
        it.draft_text, false, false, false, false, false
      ];
    });
    todaySh.getRange(5, 1, displayRows.length, CRM_TABS.Today.length).setValues(displayRows);
  }

  return { queue_open: openItems.length, mac_sync_stale: macStale };
}
