/**
 * Personal CRM API — v5 Phase A: Manual Group Nudges & One-Card-Per-Contact Priority.
 * Draft-and-approve only; zero automated sending.
 */

var VALID_GROUP_REASONS = ['game_win', 'holiday', 'check_in', 'custom'];
var GROUP_DEFAULT_LIMIT = 15;
var GROUP_EXPIRY_DAYS = 3;
var GROUP_RECENT_TOUCH_DAYS = 3;

/**
 * Idempotent v5 Phase A schema migration.
 * - Creates GroupNudges tab if missing (never clears/reorders existing data).
 * - Appends DraftQueue.nudge_id (col P / col 16) if blank; throws SCHEMA on mismatch.
 */
function ensureV5Schema_(ss) {
  ensureTabWithHeaders_(ss, 'GroupNudges');
  ensureTabWithHeaders_(ss, 'LifeEvents');
  var qSh = getTab_(ss, 'DraftQueue');
  var colsToEnsure = ['nudge_id', 'event_id'];
  for (var i = 0; i < colsToEnsure.length; i++) {
    var colName = colsToEnsure[i];
    var colIdx = CRM_TABS.DraftQueue.indexOf(colName) + 1;
    if (colIdx <= 0) continue;
    if (qSh.getMaxColumns() < colIdx) {
      qSh.insertColumnsAfter(qSh.getMaxColumns(), colIdx - qSh.getMaxColumns());
    }
    var cur = String(qSh.getRange(1, colIdx).getValue() || '').trim();
    if (!cur) {
      qSh.getRange(1, colIdx).setValue(colName);
    } else if (cur !== colName) {
      throw makeError_('SCHEMA', 'Header mismatch on DraftQueue col ' + colIdx + ': expected ' + colName + ', got ' + cur);
    }
  }
  // Phase C: append life-event suggestion columns to NoteSuggestions
  var nsSh = ss.getSheetByName('NoteSuggestions');
  if (nsSh) {
    var nsCols = ['event_type', 'event_date', 'checkin_offsets', 'source_ref', 'dedupe_key'];
    for (var j = 0; j < nsCols.length; j++) {
      var nName = nsCols[j];
      var nIdx = CRM_TABS.NoteSuggestions.indexOf(nName) + 1;
      if (nIdx <= 0) continue;
      if (nsSh.getMaxColumns() < nIdx) {
        nsSh.insertColumnsAfter(nsSh.getMaxColumns(), nIdx - nsSh.getMaxColumns());
      }
      var curNs = String(nsSh.getRange(1, nIdx).getValue() || '').trim();
      if (!curNs) {
        nsSh.getRange(1, nIdx).setValue(nName);
      } else if (curNs !== nName) {
        throw makeError_('SCHEMA', 'Header mismatch on NoteSuggestions col ' + nIdx + ': expected ' + nName + ', got ' + curNs);
      }
    }
  }
}

/**
 * Priority rank for one-card-per-person-per-day (Design §4.2, DF-3):
 * 1: birthday / anniversary / birthday_heads_up / holiday / campaign
 * 2: life_event
 * 3: group
 * 4: overdue
 */
function outreachPriorityRank_(triggerType) {
  var t = String(triggerType || '');
  if (t === 'birthday' || t === 'anniversary' || t === 'birthday_heads_up' || t === 'holiday' || t === 'campaign') return 1;
  if (t === 'life_event') return 2;
  if (t === 'group') return 3;
  return 4;
}

/**
 * Returns true if a DraftQueue row is currently open for Today.
 */
function isQueueRowOpenForToday_(q, todayYmd) {
  if (!q) return false;
  if (q.status === 'pending' || q.status === 'opened') return true;
  if (q.status === 'snoozed' && String(q.snoozed_until || '') <= todayYmd) return true;
  return false;
}

/**
 * Shared one-card-per-person-per-day enforcement (Design §4.2, AC-S1).
 * - Lower rows stay untouched unless they are overdue + pending + draft_source != 'manual'
 *   AND the keeper is a life_event or an added-back group row (opts.supersedeContactIds).
 * - refreshCalc_ applies the same ranking so Today/Calc_Today never show 2 open cards per person.
 */
function enforceOneCardPerContact_(ss, todayYmd, opts) {
  var today = todayYmd || formatDateMt_(nowDate_());
  var supersedeMap = (opts && opts.supersedeContactIds) ? opts.supersedeContactIds : {};
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var nowIso = formatIsoMt_(nowDate_());

  var openByCid = {};
  for (var i = 0; i < qRows.length; i++) {
    var q = qRows[i];
    if (!isQueueRowOpenForToday_(q, today)) continue;
    var cid = String(q.contact_id || '');
    if (!cid) continue;
    if (!openByCid[cid]) openByCid[cid] = [];
    openByCid[cid].push(q);
  }

  var supersededCount = 0;
  var cids = Object.keys(openByCid);
  for (var ci = 0; ci < cids.length; ci++) {
    var list = openByCid[cids[ci]];
    if (list.length <= 1) continue;
    list.sort(function(a, b) {
      var ra = outreachPriorityRank_(a.trigger_type);
      var rb = outreachPriorityRank_(b.trigger_type);
      if (ra !== rb) return ra - rb;
      var sa = a.status === 'opened' ? 0 : 1;
      var sb = b.status === 'opened' ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });

    var keeper = list[0];
    var canSupersedeOverdue = (keeper.trigger_type === 'life_event') ||
      (keeper.trigger_type === 'group' && Boolean(supersedeMap[cids[ci]]));

    if (!canSupersedeOverdue) continue;

    for (var k = 1; k < list.length; k++) {
      var lower = list[k];
      if (lower.trigger_type === 'overdue' && lower.status === 'pending' && String(lower.draft_source || '') !== 'manual') {
        qSh.getRange(lower._row, 11).setValue('superseded');
        qSh.getRange(lower._row, 14).setValue(nowIso);
        qSh.getRange(lower._row, 15).setValue('superseded');
        supersededCount++;
      }
    }
  }

  return { superseded: supersededCount };
}

/**
 * Resolves single-recipient outreach channel for a contact:
 * preferred_channel if valid address exists, else iMessage if phone exists, else Gmail if email exists, else ''.
 */
function resolveContactChannel_(contact) {
  if (!contact) return '';
  var hasPhone = Boolean(String(contact.phone_e164 || contact.phone_raw || '').trim());
  var hasEmail = Boolean(String(contact.email || '').trim());
  var pref = String(contact.preferred_channel || '').trim();
  if (pref === 'iMessage' && hasPhone) return 'iMessage';
  if (pref === 'Gmail' && hasEmail) return 'Gmail';
  if (hasPhone) return 'iMessage';
  if (hasEmail) return 'Gmail';
  return '';
}

/**
 * Exact case-insensitive tag lookup against TagCatalog.
 * Throws VALIDATION if the tag is not in TagCatalog.
 */
function findCatalogTagExact_(ss, rawTag) {
  var want = normalizeTagName_(rawTag);
  if (!want) throw makeError_('VALIDATION', 'tag is required');
  var catalog = listCatalogTags_(ss);
  var lower = want.toLowerCase();
  for (var i = 0; i < catalog.length; i++) {
    if (String(catalog[i]).toLowerCase() === lower) {
      return String(catalog[i]);
    }
  }
  throw makeError_('VALIDATION', 'Tag not found in TagCatalog: ' + want);
}

/**
 * Exact case-insensitive tag match against Contacts.tags (never substring search in notes).
 */
function groupMembers_(ss, tag) {
  var catalogTag = findCatalogTagExact_(ss, tag);
  var contacts = readTable_(ss, 'Contacts', 0);
  var matches = [];
  for (var i = 0; i < contacts.length; i++) {
    var c = contacts[i];
    if (contactHasTag_(c, catalogTag)) {
      matches.push(c);
    }
  }
  return { tag: catalogTag, contacts: matches };
}

function normalizeGroupReason_(raw) {
  var r = String(raw || 'check_in').trim().toLowerCase();
  if (VALID_GROUP_REASONS.indexOf(r) === -1) {
    throw makeError_('VALIDATION', 'Invalid group nudge reason: ' + r);
  }
  return r;
}

function defaultGroupTemplate_(reason, reasonText) {
  var line = String(reasonText || '').trim();
  if (reason === 'game_win') {
    return line
      ? 'Cougs!! {reason_text}. Were you watching, {first_name}?'
      : 'What a win!! Were you watching, {first_name}?';
  }
  if (reason === 'holiday') {
    return line
      ? 'Happy {reason_text}, {first_name}! Hope you and the family are having a great one.'
      : 'Happy holidays, {first_name}! Hope you and the family are doing great.';
  }
  if (reason === 'custom') {
    return line
      ? 'Hey {first_name} — {reason_text}'
      : 'Hey {first_name}, hope you are doing well!';
  }
  // check_in
  return line
    ? 'Hey {first_name}, {reason_text} — how have things been lately?'
    : 'Hey {first_name}, been thinking about you! How have things been lately?';
}

function renderGroupDraft_(templateStr, contact, reason, reasonText) {
  var first = String((contact && (contact.first_name || contact.name)) || '').trim().split(/\s+/)[0] || 'friend';
  var line = String(reasonText || '').trim();
  var tpl = String(templateStr || '').trim() || defaultGroupTemplate_(reason, line);
  var text = tpl
    .replace(/\{first_name\}/g, first)
    .replace(/\{first\}/g, first)
    .replace(/\{reason_text\}/g, line);
  text = text.replace(/\s{2,}/g, ' ').trim();
  return text;
}

function groupDraftSubject_(reason, reasonText, tag) {
  var line = String(reasonText || '').trim();
  if (reason === 'game_win') return line ? line : 'What a game!';
  if (reason === 'holiday') return line ? ('Happy ' + line + '!') : 'Happy holidays!';
  if (reason === 'custom' && line) return line.slice(0, 80);
  return tag ? ('Checking in (' + tag + ')') : 'Checking in';
}

function buildGroupDedupeKey_(catalogTag, reason, reasonText, createdOn) {
  return 'manual:' + String(catalogTag || '').trim().toLowerCase() +
    ':' + String(reason || '').trim().toLowerCase() +
    ':' + String(reasonText || '').trim().toLowerCase() +
    ':' + String(createdOn || '').slice(0, 10);
}

function readGroupNudgesSafe_(ss) {
  if (!ss.getSheetByName('GroupNudges')) return [];
  return readTable_(ss, 'GroupNudges', 0);
}

function findGroupNudgeById_(ss, nudgeId) {
  if (!nudgeId) throw makeError_('VALIDATION', 'nudge_id is required');
  var rows = readGroupNudgesSafe_(ss);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].nudge_id) === String(nudgeId)) return rows[i];
  }
  throw makeError_('NOT_FOUND', 'Group nudge not found: ' + nudgeId);
}

function findGroupNudgeByDedupe_(ss, dedupeKey) {
  var rows = readGroupNudgesSafe_(ss);
  for (var i = rows.length - 1; i >= 0; i--) {
    if (String(rows[i].dedupe_key) === String(dedupeKey)) return rows[i];
  }
  return null;
}

function evaluateGroupPreview_(ss, req, overrideDate) {
  var now = overrideDate ? parseIsoDate_(overrideDate) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var res = groupMembers_(ss, req.tag);
  var catalogTag = res.tag;
  var matchedContacts = res.contacts;

  var reason = normalizeGroupReason_(req.reason);
  var reasonText = String(req.reason_text || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 160);
  var templateText = String(req.template_text || '').trim() || defaultGroupTemplate_(reason, reasonText);
  var offset = Math.max(0, Number(req.offset || 0) || 0);
  var limit = GROUP_DEFAULT_LIMIT;

  var dedupeKey = buildGroupDedupeKey_(catalogTag, reason, reasonText, todayYmd);
  var existingNudge = findGroupNudgeByDedupe_(ss, dedupeKey);

  var qRows = readTable_(ss, 'DraftQueue', 0);
  var openCardByCid = {};
  var snoozedRowByCid = {};
  var alreadyInNudgeByCid = {};

  for (var i = 0; i < qRows.length; i++) {
    var q = qRows[i];
    var cid = String(q.contact_id || '');
    if (!cid) continue;
    if (existingNudge && String(q.trigger_key || '') === ('group:' + existingNudge.nudge_id + ':' + cid)) {
      alreadyInNudgeByCid[cid] = q;
    }
    if (isQueueRowOpenForToday_(q, todayYmd)) {
      if (!openCardByCid[cid] || outreachPriorityRank_(q.trigger_type) < outreachPriorityRank_(openCardByCid[cid].trigger_type)) {
        openCardByCid[cid] = q;
      }
    } else if (q.status === 'snoozed' && String(q.snoozed_until || '') > todayYmd) {
      snoozedRowByCid[cid] = q;
    }
  }

  var eligibleAll = [];
  var skipped = [];
  var alreadyInNudgeCount = 0;

  for (var j = 0; j < matchedContacts.length; j++) {
    var c = matchedContacts[j];
    // Muted and archived contacts never appear in group nudges (Design §4.1, §7)
    if (toBool_(c.archived) || toBool_(c.muted)) continue;

    var cidStr = String(c.contact_id);
    if (alreadyInNudgeByCid[cidStr]) {
      alreadyInNudgeCount++;
      continue;
    }

    var daysSince = c.last_touched_at ? computeDaysSince_(c, todayYmd) : 9999;
    var channel = resolveContactChannel_(c);

    if (!channel) {
      skipped.push({
        contact_id: cidStr,
        name: c.name,
        first_name: c.first_name || String(c.name || '').split(/\s+/)[0],
        reason: 'no_channel',
        reason_label: 'No phone or email',
        can_add_back: false,
        days_since: c.last_touched_at ? daysSince : null
      });
      continue;
    }

    if (c.last_touched_at && daysSince >= 0 && daysSince <= GROUP_RECENT_TOUCH_DAYS) {
      skipped.push({
        contact_id: cidStr,
        name: c.name,
        first_name: c.first_name || String(c.name || '').split(/\s+/)[0],
        channel: channel,
        reason: 'recent_touch',
        reason_label: daysSince === 0 ? 'touched today' : ('touched ' + daysSince + 'd ago'),
        can_add_back: true,
        days_since: daysSince
      });
      continue;
    }

    var contactSnoozed = String(c.snoozed_until || '').trim() > todayYmd;
    if (contactSnoozed || snoozedRowByCid[cidStr]) {
      skipped.push({
        contact_id: cidStr,
        name: c.name,
        first_name: c.first_name || String(c.name || '').split(/\s+/)[0],
        channel: channel,
        reason: 'snoozed',
        reason_label: 'snoozed',
        can_add_back: true,
        days_since: c.last_touched_at ? daysSince : null
      });
      continue;
    }

    if (openCardByCid[cidStr]) {
      var existingCard = openCardByCid[cidStr];
      var cardKind = String(existingCard.trigger_type || 'card');
      skipped.push({
        contact_id: cidStr,
        name: c.name,
        first_name: c.first_name || String(c.name || '').split(/\s+/)[0],
        channel: channel,
        reason: 'has_card',
        reason_label: 'already on Today (' + cardKind + ')',
        existing_trigger_type: cardKind,
        can_add_back: true,
        days_since: c.last_touched_at ? daysSince : null
      });
      continue;
    }

    eligibleAll.push({
      contact_id: cidStr,
      name: c.name,
      first_name: c.first_name || String(c.name || '').split(/\s+/)[0],
      channel: channel,
      days_since: c.last_touched_at ? daysSince : null,
      _sort_days: daysSince,
      _contact: c
    });
  }

  eligibleAll.sort(function(a, b) {
    if (b._sort_days !== a._sort_days) return b._sort_days - a._sort_days;
    return String(a.name).localeCompare(String(b.name));
  });

  var page = eligibleAll.slice(offset, offset + limit).map(function(m) {
    return {
      contact_id: m.contact_id,
      name: m.name,
      first_name: m.first_name,
      channel: m.channel,
      days_since: m.days_since,
      draft_preview: renderGroupDraft_(templateText, m._contact, reason, reasonText)
    };
  });

  var moreCount = Math.max(0, eligibleAll.length - (offset + page.length));
  var sampleContact = page.length > 0
    ? { first_name: page[0].first_name, name: page[0].name }
    : { first_name: 'Alex', name: 'Alex' };
  var sampleDraft = renderGroupDraft_(templateText, sampleContact, reason, reasonText);

  return {
    tag: catalogTag,
    reason: reason,
    reason_text: reasonText,
    template_text: templateText,
    dedupe_key: dedupeKey,
    today_ymd: todayYmd,
    expires_on: addDaysYmd_(todayYmd, GROUP_EXPIRY_DAYS),
    offset: offset,
    limit: limit,
    nudge: existingNudge ? {
      nudge_id: existingNudge.nudge_id,
      tag: existingNudge.tag,
      reason: existingNudge.reason,
      reason_text: existingNudge.reason_text,
      created_on: existingNudge.created_on,
      expires_on: existingNudge.expires_on,
      status: existingNudge.status
    } : null,
    members: page,
    skipped: skipped,
    more_count: moreCount,
    total_eligible: eligibleAll.length,
    already_in_nudge_count: alreadyInNudgeCount,
    sample_draft: sampleDraft
  };
}

function handleGroupPreview_(ss, req) {
  return evaluateGroupPreview_(ss, req || {}, req && req.override_date ? req.override_date : null);
}

function handleGroupQueue_(ss, actor, req) {
  var r = req || {};
  var now = r.override_date ? parseIsoDate_(r.override_date) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);

  var preview = evaluateGroupPreview_(ss, r, r.override_date || null);
  var includeIds = Array.isArray(r.include_ids) ? r.include_ids.map(String) : [];
  var excludeMap = {};
  if (Array.isArray(r.exclude_ids)) {
    for (var ei = 0; ei < r.exclude_ids.length; ei++) {
      excludeMap[String(r.exclude_ids[ei])] = true;
    }
  }

  // Collect target contact IDs: page members minus excluded, plus valid include_ids
  var targetIds = [];
  var seenTarget = {};
  for (var mi = 0; mi < preview.members.length; mi++) {
    var mcid = String(preview.members[mi].contact_id);
    if (excludeMap[mcid] || seenTarget[mcid]) continue;
    seenTarget[mcid] = true;
    targetIds.push(mcid);
  }

  var addedBackMap = {};
  var allContacts = readTable_(ss, 'Contacts', 0);
  var contactById = {};
  for (var ci = 0; ci < allContacts.length; ci++) {
    contactById[String(allContacts[ci].contact_id)] = allContacts[ci];
  }

  for (var ii = 0; ii < includeIds.length; ii++) {
    var icid = includeIds[ii];
    if (excludeMap[icid] || seenTarget[icid]) continue;
    var ic = contactById[icid];
    if (!ic || toBool_(ic.archived) || toBool_(ic.muted)) continue;
    if (!contactHasTag_(ic, preview.tag)) continue;
    if (!resolveContactChannel_(ic)) continue;
    seenTarget[icid] = true;
    addedBackMap[icid] = true;
    targetIds.push(icid);
  }

  // Create or reuse GroupNudges row
  var nudgeSh = getTab_(ss, 'GroupNudges');
  var existingNudge = findGroupNudgeByDedupe_(ss, preview.dedupe_key);
  var nudgeId = '';
  var nudgeObj = null;

  if (existingNudge) {
    nudgeId = String(existingNudge.nudge_id);
    nudgeObj = existingNudge;
    if (existingNudge.status !== 'open' && targetIds.length > 0) {
      nudgeSh.getRange(existingNudge._row, 10).setValue('open');
      nudgeSh.getRange(existingNudge._row, 12).setValue(nowIso);
      nudgeObj.status = 'open';
    }
  } else {
    nudgeId = genNudgeId_();
    nudgeObj = {
      nudge_id: nudgeId,
      tag: preview.tag,
      reason: preview.reason,
      reason_text: preview.reason_text,
      template_text: preview.template_text,
      trigger: 'manual',
      created_on: todayYmd,
      expires_on: addDaysYmd_(todayYmd, GROUP_EXPIRY_DAYS),
      dedupe_key: preview.dedupe_key,
      status: targetIds.length > 0 ? 'open' : 'done',
      created_at: nowIso,
      updated_at: nowIso
    };
    appendRowsSafe_(nudgeSh, [rowToArray_('GroupNudges', nudgeObj)], 1, 0);
  }

  // Check existing trigger_keys across ALL DraftQueue rows (any status) to guarantee AC-G3
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var existingKeys = {};
  for (var qi = 0; qi < qRows.length; qi++) {
    if (qRows[qi].trigger_key) existingKeys[String(qRows[qi].trigger_key)] = true;
  }

  var toAppend = [];
  var queueIds = [];
  var alreadyQueuedCount = 0;

  for (var ti = 0; ti < targetIds.length; ti++) {
    var tid = targetIds[ti];
    var c = contactById[tid];
    if (!c) continue;
    var triggerKey = 'group:' + nudgeId + ':' + tid;
    if (existingKeys[triggerKey]) {
      alreadyQueuedCount++;
      continue;
    }
    var channel = resolveContactChannel_(c);
    if (!channel) continue;
    var draftText = renderGroupDraft_(preview.template_text, c, preview.reason, preview.reason_text);
    var draftSubj = channel === 'Gmail' ? groupDraftSubject_(preview.reason, preview.reason_text, preview.tag) : '';
    var qid = genQueueId_();
    toAppend.push(rowToArray_('DraftQueue', {
      queue_id: qid,
      contact_id: tid,
      trigger_type: 'group',
      trigger_key: triggerKey,
      due_date: todayYmd,
      channel: channel,
      draft_text: draftText,
      draft_subject: draftSubj,
      draft_source: 'template',
      gmail_draft_id: '',
      status: 'pending',
      snoozed_until: '',
      created_at: nowIso,
      updated_at: nowIso,
      closed_reason: '',
      nudge_id: nudgeId
    }));
    existingKeys[triggerKey] = true;
    queueIds.push(qid);
  }

  if (toAppend.length > 0) {
    appendRowsSafe_(qSh, toAppend, 1, 0);
  }

  // Enforce one-card-per-person-per-day; added-back contacts may supersede unedited pending overdue rows (DF-2)
  var oneCardRes = enforceOneCardPerContact_(ss, todayYmd, { supersedeContactIds: addedBackMap });

  var result = {
    nudge_id: nudgeId,
    nudge: {
      nudge_id: nudgeId,
      tag: nudgeObj.tag,
      reason: nudgeObj.reason,
      reason_text: nudgeObj.reason_text,
      created_on: nudgeObj.created_on,
      expires_on: nudgeObj.expires_on,
      status: nudgeObj.status
    },
    queued_count: queueIds.length,
    already_queued_count: alreadyQueuedCount,
    skipped_count: preview.skipped.length,
    superseded_count: oneCardRes.superseded,
    queue_ids: queueIds
  };

  writeAudit_(ss, actor, 'group.queue', r.request_id || '', 'group_nudge', nudgeId, null, {
    tag: preview.tag,
    reason: preview.reason,
    queued_count: queueIds.length,
    already_queued_count: alreadyQueuedCount,
    superseded_count: oneCardRes.superseded
  }, 'ok');

  return result;
}

function handleGroupUpdateMember_(ss, actor, req) {
  var r = req || {};
  var q = findQueueRow_(ss, r.queue_id);
  if (String(q.trigger_type) !== 'group') {
    throw makeError_('VALIDATION', 'Queue item is not a group nudge row: ' + q.queue_id);
  }
  var rawAct = r.member_action !== undefined ? r.member_action : (r.op !== undefined ? r.op : (r.action !== 'group.update_member' ? r.action : ''));
  var action = String(rawAct || '').trim().toLowerCase();
  if (action !== 'skip' && action !== 'remove' && action !== 'edit') {
    throw makeError_('VALIDATION', 'member_action must be skip, remove, or edit');
  }

  var qSh = getTab_(ss, 'DraftQueue');
  var nowIso = formatIsoMt_(nowDate_());

  if (action === 'edit') {
    var text = String(r.draft_text || '').trim();
    if (!text) throw makeError_('VALIDATION', 'draft_text is required for edit');
    var newSubj = r.draft_subject !== undefined ? String(r.draft_subject) : q.draft_subject;
    qSh.getRange(q._row, 7, 1, 3).setValues([[text, newSubj, 'manual']]);
    qSh.getRange(q._row, 14).setValue(nowIso);
    writeAudit_(ss, actor, 'group.update_member', r.request_id || '', 'queue', q.queue_id, { draft_source: q.draft_source }, { action: 'edit', draft_source: 'manual' }, 'ok');
    return { queue_id: q.queue_id, action: 'edit', draft_source: 'manual' };
  }

  var closedReason = action === 'skip' ? 'group_skipped' : 'group_removed';
  qSh.getRange(q._row, 11).setValue('dismissed');
  qSh.getRange(q._row, 14, 1, 2).setValues([[nowIso, closedReason]]);

  syncGroupNudgeStatus_(ss, q.nudge_id, nowIso);
  writeAudit_(ss, actor, 'group.update_member', r.request_id || '', 'queue', q.queue_id, { status: q.status }, { action: action, status: 'dismissed', closed_reason: closedReason }, 'ok');
  return { queue_id: q.queue_id, action: action, status: 'dismissed', closed_reason: closedReason };
}

function handleGroupAddBack_(ss, actor, req) {
  var r = req || {};
  var now = r.override_date ? parseIsoDate_(r.override_date) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);

  var nudge = findGroupNudgeById_(ss, r.nudge_id);
  if (String(nudge.status) === 'expired' || String(nudge.expires_on || '') <= todayYmd) {
    throw makeError_('VALIDATION', 'Group nudge has expired');
  }
  if (!r.contact_id) throw makeError_('VALIDATION', 'contact_id is required');

  var contacts = readTable_(ss, 'Contacts', 0);
  var c = null;
  for (var i = 0; i < contacts.length; i++) {
    if (String(contacts[i].contact_id) === String(r.contact_id)) { c = contacts[i]; break; }
  }
  if (!c) throw makeError_('NOT_FOUND', 'Contact not found: ' + r.contact_id);
  if (toBool_(c.archived) || toBool_(c.muted)) {
    throw makeError_('VALIDATION', 'Muted or archived contacts cannot be added to a group nudge');
  }
  if (!contactHasTag_(c, nudge.tag)) {
    throw makeError_('VALIDATION', 'Contact does not have tag: ' + nudge.tag);
  }
  var channel = resolveContactChannel_(c);
  if (!channel) throw makeError_('VALIDATION', 'Contact has no phone or email');

  var triggerKey = 'group:' + nudge.nudge_id + ':' + c.contact_id;
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var existingRow = null;
  for (var qi = 0; qi < qRows.length; qi++) {
    if (String(qRows[qi].trigger_key) === triggerKey) {
      existingRow = qRows[qi];
      break;
    }
  }

  var queueId = '';
  var reopened = false;

  if (existingRow) {
    queueId = existingRow.queue_id;
    if (existingRow.status === 'dismissed') {
      qSh.getRange(existingRow._row, 11, 1, 2).setValues([['pending', '']]);
      qSh.getRange(existingRow._row, 14, 1, 2).setValues([[nowIso, '']]);
      reopened = true;
    }
  } else {
    queueId = genQueueId_();
    var draftText = renderGroupDraft_(nudge.template_text, c, nudge.reason, nudge.reason_text);
    var draftSubj = channel === 'Gmail' ? groupDraftSubject_(nudge.reason, nudge.reason_text, nudge.tag) : '';
    appendRowsSafe_(qSh, [rowToArray_('DraftQueue', {
      queue_id: queueId,
      contact_id: c.contact_id,
      trigger_type: 'group',
      trigger_key: triggerKey,
      due_date: todayYmd,
      channel: channel,
      draft_text: draftText,
      draft_subject: draftSubj,
      draft_source: 'template',
      gmail_draft_id: '',
      status: 'pending',
      snoozed_until: '',
      created_at: nowIso,
      updated_at: nowIso,
      closed_reason: '',
      nudge_id: nudge.nudge_id
    })], 1, 0);
  }

  if (nudge.status !== 'open') {
    var nudgeSh = getTab_(ss, 'GroupNudges');
    nudgeSh.getRange(nudge._row, 10).setValue('open');
    nudgeSh.getRange(nudge._row, 12).setValue(nowIso);
  }

  var supersedeMap = {};
  supersedeMap[String(c.contact_id)] = true;
  var oneCardRes = enforceOneCardPerContact_(ss, todayYmd, { supersedeContactIds: supersedeMap });

  writeAudit_(ss, actor, 'group.add_back', r.request_id || '', 'group_nudge', nudge.nudge_id, null, {
    contact_id: c.contact_id,
    queue_id: queueId,
    reopened: reopened,
    superseded_count: oneCardRes.superseded
  }, 'ok');

  return {
    nudge_id: nudge.nudge_id,
    contact_id: c.contact_id,
    queue_id: queueId,
    reopened: reopened,
    superseded_count: oneCardRes.superseded
  };
}

function handleGroupClose_(ss, actor, req) {
  var r = req || {};
  var nudge = findGroupNudgeById_(ss, r.nudge_id);
  var nowIso = formatIsoMt_(nowDate_());
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var closedCount = 0;

  for (var i = 0; i < qRows.length; i++) {
    var q = qRows[i];
    if (String(q.nudge_id || '') !== String(nudge.nudge_id)) continue;
    if (q.status === 'pending' || q.status === 'opened' || q.status === 'snoozed') {
      qSh.getRange(q._row, 11).setValue('dismissed');
      qSh.getRange(q._row, 14, 1, 2).setValues([[nowIso, 'group_closed']]);
      closedCount++;
    }
  }

  var nudgeSh = getTab_(ss, 'GroupNudges');
  nudgeSh.getRange(nudge._row, 10).setValue('done');
  nudgeSh.getRange(nudge._row, 12).setValue(nowIso);

  writeAudit_(ss, actor, 'group.close', r.request_id || '', 'group_nudge', nudge.nudge_id, { status: nudge.status }, { status: 'done', closed_count: closedCount }, 'ok');
  return { nudge_id: nudge.nudge_id, status: 'done', closed_count: closedCount };
}

/**
 * Updates GroupNudges.status when all its rows are closed (or reopened).
 */
function syncGroupNudgeStatus_(ss, nudgeId, nowIso) {
  if (!nudgeId || !ss.getSheetByName('GroupNudges')) return;
  var nudges = readGroupNudgesSafe_(ss);
  var nudge = null;
  for (var i = 0; i < nudges.length; i++) {
    if (String(nudges[i].nudge_id) === String(nudgeId)) { nudge = nudges[i]; break; }
  }
  if (!nudge) return;

  var qRows = readTable_(ss, 'DraftQueue', 0);
  var openCount = 0;
  var sentCount = 0;
  var expiredCount = 0;
  for (var j = 0; j < qRows.length; j++) {
    var q = qRows[j];
    if (String(q.nudge_id || '') !== String(nudgeId)) continue;
    if (q.status === 'pending' || q.status === 'opened' || q.status === 'snoozed') openCount++;
    else if (q.status === 'sent') sentCount++;
    else if (q.status === 'expired') expiredCount++;
  }

  var desired = openCount > 0 ? 'open' : ((expiredCount > 0 && sentCount === 0) ? 'expired' : 'done');
  if (String(nudge.status) !== desired) {
    var nudgeSh = getTab_(ss, 'GroupNudges');
    nudgeSh.getRange(nudge._row, 10).setValue(desired);
    nudgeSh.getRange(nudge._row, 12).setValue(nowIso || formatIsoMt_(nowDate_()));
  }
}

/**
 * Closes unsent group rows whose nudge expires_on <= todayYmd as expired / expired_3d (AC-G4).
 */
function expireGroupNudges_(ss, todayYmd, nowIso) {
  if (!ss.getSheetByName('GroupNudges')) return { expired_rows: 0, expired_nudges: 0 };
  var today = todayYmd || formatDateMt_(nowDate_());
  var ts = nowIso || formatIsoMt_(nowDate_());

  var nudges = readGroupNudgesSafe_(ss);
  var expiredNudgeMap = {};
  for (var i = 0; i < nudges.length; i++) {
    var n = nudges[i];
    if (n.status === 'open' && String(n.expires_on || '') && String(n.expires_on) <= today) {
      expiredNudgeMap[String(n.nudge_id)] = n;
    }
  }
  var expiredNudgeIds = Object.keys(expiredNudgeMap);
  if (expiredNudgeIds.length === 0) return { expired_rows: 0, expired_nudges: 0 };

  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var expiredRows = 0;
  var sentByNudge = {};

  for (var qi = 0; qi < qRows.length; qi++) {
    var q = qRows[qi];
    var nid = String(q.nudge_id || '');
    if (!nid || !expiredNudgeMap[nid]) continue;
    if (q.status === 'sent') {
      sentByNudge[nid] = true;
    } else if (q.status === 'pending' || q.status === 'opened' || q.status === 'snoozed') {
      qSh.getRange(q._row, 11).setValue('expired');
      qSh.getRange(q._row, 14, 1, 2).setValues([[ts, 'expired_3d']]);
      expiredRows++;
    }
  }

  var nudgeSh = getTab_(ss, 'GroupNudges');
  for (var ni = 0; ni < expiredNudgeIds.length; ni++) {
    var id = expiredNudgeIds[ni];
    var rowObj = expiredNudgeMap[id];
    var newStatus = sentByNudge[id] ? 'done' : 'expired';
    nudgeSh.getRange(rowObj._row, 10).setValue(newStatus);
    nudgeSh.getRange(rowObj._row, 12).setValue(ts);
  }

  writeAudit_(ss, 'script', 'group.expire', '', 'group_nudge', today, null, {
    expired_rows: expiredRows,
    expired_nudges: expiredNudgeIds.length
  }, 'ok');

  return { expired_rows: expiredRows, expired_nudges: expiredNudgeIds.length };
}
