/**
 * Personal CRM API — Touch logging, Mac sync lookup/push/report, auto-close rule.
 */

function handleSyncLookup_(ss) {
  var contacts = readTable_(ss, 'Contacts', 0);
  var config = readConfigMap_(ss);
  var list = [];
  for (var i = 0; i < contacts.length; i++) {
    var c = contacts[i];
    if (toBool_(c.archived)) continue;
    // Privacy: identifiers ONLY (no names, notes, tiers, birthdays, or drafts). Muted contacts ARE included.
    list.push({
      contact_id: c.contact_id,
      phone_e164: c.phone_e164 || '',
      alt_phones_e164: c.alt_phones_e164 || '',
      email: c.email || '',
      alt_emails: c.alt_emails || ''
    });
  }
  return {
    contacts: list,
    last_mac_sync_at: config.last_mac_sync_at || ''
  };
}

function insertTouchesBatch_(ss, rowsToInsert, contactsById, autoCloseSource) {
  var tSh = getTab_(ss, 'TouchLog');
  var existing = readTable_(ss, 'TouchLog', 0);
  var dedupeSet = {};
  for (var i = 0; i < existing.length; i++) {
    if (existing[i].dedupe_key) dedupeSet[String(existing[i].dedupe_key)] = true;
  }

  var now = nowDate_();
  var maxAllowedMs = now.getTime() + 86400000; // <= 1 day in future
  var nowIso = formatIsoMt_(now);
  var accepted = [];
  var duplicates = 0;
  var rejected = 0;
  var outgoingByContact = {};
  var anyTouchByContact = {};

  for (var j = 0; j < rowsToInsert.length; j++) {
    var item = rowsToInsert[j];
    var cid = String(item.contact_id || '');
    var c = contactsById[cid];
    if (!c || toBool_(c.archived)) { rejected++; continue; }
    var ch = String(item.channel || '');
    var dir = String(item.direction || 'unknown');
    var src = String(item.source || 'mac_sync');
    if (VALID_TOUCH_CHANNELS.indexOf(ch) === -1 || VALID_DIRECTIONS.indexOf(dir) === -1 || VALID_SOURCES.indexOf(src) === -1) {
      rejected++;
      continue;
    }
    var dt = parseIsoDate_(item.touched_at);
    if (!dt || dt.getTime() > maxAllowedMs) { rejected++; continue; }

    var dKey = item.dedupe_key ? String(item.dedupe_key) : (src + ':' + cid + ':' + ch + ':' + formatUtcMinuteKey_(dt));
    if (dedupeSet[dKey]) { duplicates++; continue; }
    dedupeSet[dKey] = true;

    var touchedIso = formatIsoMt_(dt);
    accepted.push([
      genTouchId_(),
      cid,
      touchedIso,
      ch,
      dir,
      src,
      item.note ? String(item.note).slice(0, 240) : '',
      dKey,
      nowIso
    ]);

    advanceContactLastTouched_(ss, c, touchedIso, ch, src);

    if (dir === 'out') {
      if (!outgoingByContact[cid] || dt.getTime() > outgoingByContact[cid].getTime()) {
        outgoingByContact[cid] = dt;
      }
    }

    // CB-3: any synced touch (incoming or outgoing) counts as contact for overdue auto-close
    if (dir === 'in' || dir === 'out') {
      if (!anyTouchByContact[cid] || dt.getTime() > anyTouchByContact[cid].getTime()) {
        anyTouchByContact[cid] = dt;
      }
    }
  }

  if (accepted.length > 0) {
    appendRowsSafe_(tSh, accepted, 1, 0);
  }

  // Auto-close queue items when a synced touch shows contact happened outside the app:
  //  - CB-3: overdue items in pending/opened/snoozed close on ANY synced touch (in or out,
  //    matching handleTouchLog_) with touched_at strictly later than the item's created_at.
  //    Closed as status 'sent', closed_reason 'synced_touch'.
  //  - Non-overdue items keep prior behavior: only 'opened' items close on an outgoing touch
  //    at/after the item was opened, with closed_reason = autoCloseSource.
  var autoClosed = 0;
  var outKeys = Object.keys(outgoingByContact);
  var anyKeys = Object.keys(anyTouchByContact);
  if (anyKeys.length > 0 || (outKeys.length > 0 && autoCloseSource)) {
    var qSh = getTab_(ss, 'DraftQueue');
    var qRows = readTable_(ss, 'DraftQueue', 0);
    for (var k = 0; k < qRows.length; k++) {
      var q = qRows[k];
      var isOpen = q.status === 'pending' || q.status === 'opened' || q.status === 'snoozed';
      if (!isOpen) continue;

      if (q.trigger_type === 'overdue') {
        var anyDt = anyTouchByContact[q.contact_id];
        if (!anyDt) continue;
        var createdAt = parseIsoDate_(q.created_at);
        if (createdAt && anyDt.getTime() > createdAt.getTime()) {
          qSh.getRange(q._row, 11).setValue('sent');
          if (q.status === 'snoozed') qSh.getRange(q._row, 12).setValue('');
          qSh.getRange(q._row, 14).setValue(nowIso);
          qSh.getRange(q._row, 15).setValue('synced_touch');
          autoClosed++;
        }
        continue;
      }

      // v5 Phase B: life_event rows NEVER auto-close from synced touches (Camron marks Done)
      if (q.trigger_type === 'life_event') continue;
      if (!autoCloseSource) continue;
      if (q.status !== 'opened') continue;
      var outDt = outgoingByContact[q.contact_id];
      if (!outDt) continue;
      var openedAt = parseIsoDate_(q.updated_at) || parseIsoDate_(q.created_at);
      if (openedAt && outDt.getTime() >= openedAt.getTime()) {
        qSh.getRange(q._row, 11).setValue('sent');
        qSh.getRange(q._row, 14).setValue(nowIso);
        qSh.getRange(q._row, 15).setValue(autoCloseSource);
        autoClosed++;
      }
    }
  }

  // CB-3: make sure Today reflects closures even on sync paths that don't refresh afterwards
  if (autoClosed > 0) refreshCalc_(ss);

  return {
    received: rowsToInsert.length,
    inserted: accepted.length,
    duplicates: duplicates,
    rejected: rejected,
    auto_closed: autoClosed
  };
}

function handleSyncPushTouches_(ss, actor, req) {
  var touches = Array.isArray(req.touches) ? req.touches : [];
  var contacts = readTable_(ss, 'Contacts', 0);
  var byId = {};
  for (var i = 0; i < contacts.length; i++) byId[contacts[i].contact_id] = contacts[i];

  var normalized = touches.map(function(t) {
    return {
      contact_id: t.contact_id,
      touched_at: t.touched_at,
      channel: t.channel,
      direction: t.direction || 'unknown',
      source: 'mac_sync',
      note: '',
      dedupe_key: t.dedupe_key || ''
    };
  });

  if (toBool_(req.dry_run)) {
    return { dry_run: true, received: normalized.length, inserted: 0, duplicates: 0, rejected: 0, auto_closed: 0 };
  }

  var summary = insertTouchesBatch_(ss, normalized, byId, 'mac_sync_outgoing');
  if (Array.isArray(req.recent_context) && req.recent_context.length > 0) {
    summary.context = upsertRecentContext_(ss, req.recent_context);
  }
  var runTs = req.run_started_at ? formatIsoMt_(parseIsoDate_(req.run_started_at) || nowDate_()) : formatIsoMt_(nowDate_());
  setConfigKey_(ss, 'last_mac_sync_at', runTs);
  setConfigKey_(ss, 'last_mac_sync_result', 'ok (' + summary.inserted + ' new, ' + summary.duplicates + ' dup)');
  writeAudit_(ss, actor, 'sync.push_touches', req.request_id || '', 'touch_batch', 'mac_sync', null, summary, 'ok');
  return summary;
}

function handleSyncReport_(ss, actor, req) {
  var result = String(req.result || 'error');
  var code = String(req.code || '');
  var nowIso = formatIsoMt_(nowDate_());
  setConfigKey_(ss, 'last_mac_sync_result', result + (code ? ' (' + code + ')' : '') + ' @ ' + nowIso);
  writeAudit_(ss, actor, 'sync.report', req.request_id || '', 'sync', 'mac_sync', null, { result: result, code: code }, result === 'ok' ? 'ok' : 'error');
  return { recorded: true };
}

function handleTouchLog_(ss, actor, req) {
  var cid = String(req.contact_id || '');
  if (!cid) throw makeError_('VALIDATION', 'contact_id required');
  var kind = String(req.kind || 'call');
  var channel = kind === 'in_person' ? 'in_person' : (kind === 'imessage' ? 'imessage' : 'manual_call');
  var source = actor === 'sheet' ? 'sheet_manual' : 'pwa_manual';
  var direction = kind === 'imessage' ? 'out' : 'mutual';

  var contacts = readTable_(ss, 'Contacts', 0);
  var byId = {};
  for (var i = 0; i < contacts.length; i++) byId[contacts[i].contact_id] = contacts[i];
  var c = byId[cid];
  if (!c) throw makeError_('NOT_FOUND', 'Contact not found: ' + cid);

  var dt = req.touched_at ? parseIsoDate_(req.touched_at) : nowDate_();
  if (!dt) throw makeError_('VALIDATION', 'Invalid touched_at');
  var nowIso = formatIsoMt_(nowDate_());
  var touchedIso = formatIsoMt_(dt);
  var touchId = genTouchId_();
  var dKey = source + ':' + cid + ':' + channel + ':' + formatUtcMinuteKey_(dt) + ':' + randomBase36_(4);

  appendRowsSafe_(getTab_(ss, 'TouchLog'), [[
    touchId, cid, touchedIso, channel, direction, source,
    req.note ? String(req.note).slice(0, 240) : '', dKey, nowIso
  ]], 1, 0);

  advanceContactLastTouched_(ss, c, touchedIso, channel, source);

  // Close contact's open overdue item (birthday/holiday items stay open per §7.5)
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var closedOverdue = 0;
  for (var j = 0; j < qRows.length; j++) {
    var q = qRows[j];
    if (q.contact_id === cid && q.trigger_type === 'overdue' && (q.status === 'pending' || q.status === 'opened' || q.status === 'snoozed')) {
      qSh.getRange(q._row, 11).setValue('sent');
      qSh.getRange(q._row, 14).setValue(nowIso);
      qSh.getRange(q._row, 15).setValue('logged_touch');
      closedOverdue++;
    }
  }

  var res = { touch_id: touchId, contact_id: cid, touched_at: touchedIso, channel: channel, closed_overdue: closedOverdue };
  writeAudit_(ss, actor, 'touch.log', req.request_id || '', 'touch', touchId, null, res, 'ok');
  return res;
}
