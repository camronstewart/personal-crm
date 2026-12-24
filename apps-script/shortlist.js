/**
 * Personal CRM API — Apple Contacts shortlist staging, review & commit (§8.3).
 */

function updateShortlistControls_(ss) {
  var sh = getTab_(ss, 'Shortlist_Review');
  var rows = readTable_(ss, 'Shortlist_Review', 2);
  var kept = 0, dropped = 0, added = 0, committed = 0;
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].committed_contact_id) committed++;
    if (toBool_(rows[i].keep)) kept++; else dropped++;
    if (rows[i].source === 'manual') added++;
  }
  var status = committed > 0
    ? ('Committed ' + committed + ' contacts')
    : (rows.length > 0 ? 'Ready for Camron review' : 'Awaiting Mac shortlist push');
  sh.getRange('X2').setValue(status);
  sh.getRange('X3').setValue(kept + ' kept / ' + dropped + ' dropped / ' + added + ' added');
  return { total: rows.length, kept: kept, dropped: dropped, added: added, committed: committed };
}

function handleShortlistPush_(ss, actor, req) {
  var candidates = Array.isArray(req.candidates) ? req.candidates : [];
  var config = readConfigMap_(ss);
  var maxAllowed = Number(config.shortlist_max || 100);
  var prekeep = Number(config.shortlist_prekeep || 60);
  if (candidates.length > maxAllowed) {
    throw makeError_('VALIDATION', 'Too many candidates (' + candidates.length + ' > ' + maxAllowed + ')');
  }

  var sh = getTab_(ss, 'Shortlist_Review');
  var existing = readTable_(ss, 'Shortlist_Review', 2);
  // Preserve manual rows and already-committed rows
  var preserved = existing.filter(function(r) {
    return r.source === 'manual' || Boolean(r.committed_contact_id);
  });

  var nowIso = formatIsoMt_(nowDate_());
  var newRows = [];
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    newRows.push(rowToArray_('Shortlist_Review', {
      keep: i < prekeep,
      suggested_tier: VALID_TIERS.indexOf(c.suggested_tier) !== -1 ? c.suggested_tier : 'Close Friends & Family',
      name: String(c.name || '').trim(),
      phone_raw: String(c.phone_raw || ''),
      phone_e164: normalizePhoneE164_(c.phone_e164 || c.phone_raw || ''),
      alt_phones_e164: String(c.alt_phones_e164 || ''),
      email: normalizeEmail_(c.email || ''),
      alt_emails: String(c.alt_emails || ''),
      birthday: String(c.birthday || ''),
      spouse_kids: String(c.spouse_kids || ''),
      last_interaction: String(c.last_interaction || ''),
      interactions_12m: Number(c.interactions_12m || 0),
      score: Number(c.score || 0),
      score_reason: String(c.score_reason || ''),
      mothers_day: false,
      fathers_day: false,
      review_note: '',
      apple_contact_id: String(c.apple_contact_id || ''),
      source: 'shortlist',
      imported_at: nowIso,
      committed_contact_id: ''
    }));
  }

  var preservedArrays = preserved.map(function(p) { return rowToArray_('Shortlist_Review', p); });
  var combined = newRows.concat(preservedArrays);

  // Clear existing data rows (columns A..U only, preserving W1:X3 controls)
  var clearRows = Math.max(lastDataRow_(sh, 1, 2) - 1, combined.length, 1);
  sh.getRange(2, 1, clearRows, CRM_TABS.Shortlist_Review.length).clearContent();
  if (combined.length > 0) {
    sh.getRange(2, 1, combined.length, CRM_TABS.Shortlist_Review.length).setValues(combined);
  }

  var counts = updateShortlistControls_(ss);
  var res = { pushed: newRows.length, preserved: preservedArrays.length, counts: counts };
  writeAudit_(ss, actor, 'shortlist.push', req.request_id || '', 'shortlist', 'batch', null, res, 'ok');
  return res;
}

function handleShortlistGet_(ss) {
  var rows = readTable_(ss, 'Shortlist_Review', 2);
  var counts = updateShortlistControls_(ss);
  return { rows: rows, counts: counts };
}

function handleShortlistUpdate_(ss, actor, req) {
  var sh = getTab_(ss, 'Shortlist_Review');
  var rows = readTable_(ss, 'Shortlist_Review', 2);
  var updates = Array.isArray(req.rows) ? req.rows : [];
  var updated = 0;

  for (var i = 0; i < updates.length; i++) {
    var u = updates[i];
    var target = null;
    for (var j = 0; j < rows.length; j++) {
      if ((u._row && rows[j]._row === Number(u._row)) || (u.apple_contact_id && rows[j].apple_contact_id === u.apple_contact_id)) {
        target = rows[j];
        break;
      }
    }
    if (!target || target.committed_contact_id) continue;
    if (u.keep !== undefined) target.keep = toBool_(u.keep);
    if (u.suggested_tier !== undefined && VALID_TIERS.indexOf(u.suggested_tier) !== -1) target.suggested_tier = u.suggested_tier;
    if (u.mothers_day !== undefined) target.mothers_day = toBool_(u.mothers_day);
    if (u.fathers_day !== undefined) target.fathers_day = toBool_(u.fathers_day);
    if (u.review_note !== undefined) target.review_note = String(u.review_note);
    if (u.birthday !== undefined) target.birthday = String(u.birthday);
    if (u.spouse_kids !== undefined) target.spouse_kids = String(u.spouse_kids);
    sh.getRange(target._row, 1, 1, CRM_TABS.Shortlist_Review.length).setValues([rowToArray_('Shortlist_Review', target)]);
    updated++;
  }

  var adds = Array.isArray(req.add) ? req.add : [];
  var addedRows = [];
  var nowIso = formatIsoMt_(nowDate_());
  for (var k = 0; k < adds.length; k++) {
    var a = adds[k];
    var nm = String(a.name || '').trim();
    var ph = normalizePhoneE164_(a.phone_e164 || a.phone_raw || '');
    var em = normalizeEmail_(a.email || '');
    if (!nm || (!ph && !em)) throw makeError_('VALIDATION', 'Manual shortlist row needs name and phone or email');
    addedRows.push(rowToArray_('Shortlist_Review', {
      keep: a.keep !== undefined ? toBool_(a.keep) : true,
      suggested_tier: VALID_TIERS.indexOf(a.suggested_tier) !== -1 ? a.suggested_tier : 'Close Friends & Family',
      name: nm,
      phone_raw: String(a.phone_raw || ph),
      phone_e164: ph,
      alt_phones_e164: '',
      email: em,
      alt_emails: '',
      birthday: String(a.birthday || ''),
      spouse_kids: String(a.spouse_kids || ''),
      last_interaction: '',
      interactions_12m: 0,
      score: 0,
      score_reason: 'manual',
      mothers_day: toBool_(a.mothers_day),
      fathers_day: toBool_(a.fathers_day),
      review_note: String(a.review_note || ''),
      apple_contact_id: '',
      source: 'manual',
      imported_at: nowIso,
      committed_contact_id: ''
    }));
  }
  if (addedRows.length > 0) {
    appendRowsSafe_(sh, addedRows, 1, 2);
  }
  var counts = updateShortlistControls_(ss);
  var res = { updated: updated, added: addedRows.length, counts: counts };
  writeAudit_(ss, actor, 'shortlist.update', req.request_id || '', 'shortlist', 'edit', null, res, 'ok');
  return res;
}

function buildHolidayOverrideFromShortlist_(tier, mothersDay, fathersDay) {
  if (!mothersDay && !fathersDay) return '';
  var keys = [];
  if (tier === 'Inner Circle' || tier === 'Close Friends & Family') {
    keys = ['christmas', 'thanksgiving', 'new_years', 'easter'];
  }
  if (mothersDay) keys.push('mothers_day');
  if (fathersDay) keys.push('fathers_day');
  return keys.join(',');
}

function handleShortlistCommit_(ss, actor, req) {
  var sh = getTab_(ss, 'Shortlist_Review');
  var rows = readTable_(ss, 'Shortlist_Review', 2);
  var toPromote = rows.filter(function(r) {
    return toBool_(r.keep) && !r.committed_contact_id && String(r.name || '').trim() !== '';
  });

  var force = toBool_(req.force);
  if (!force && (toPromote.length < 30 || toPromote.length > 80)) {
    throw makeError_('VALIDATION', 'Kept rows (' + toPromote.length + ') outside 30–80 target; pass force=true to confirm');
  }

  var existingContacts = readTable_(ss, 'Contacts', 0);
  var existingAppleIds = {};
  var existingPhones = {};
  var maxNum = 0;
  for (var i = 0; i < existingContacts.length; i++) {
    var ec = existingContacts[i];
    if (ec.apple_contact_id) existingAppleIds[String(ec.apple_contact_id)] = true;
    if (ec.phone_e164) existingPhones[String(ec.phone_e164)] = true;
    var m = /^P-(\d+)$/.exec(String(ec.contact_id || ''));
    if (m && Number(m[1]) > maxNum) maxNum = Number(m[1]);
  }

  var nowIso = formatIsoMt_(nowDate_());
  var newContactArrays = [];
  var promotedIds = [];
  var skippedDuplicates = 0;

  for (var j = 0; j < toPromote.length; j++) {
    var r = toPromote[j];
    var phoneE164 = normalizePhoneE164_(r.phone_e164 || r.phone_raw || '');
    var email = normalizeEmail_(r.email || '');
    var appleId = String(r.apple_contact_id || '').trim();
    if ((appleId && existingAppleIds[appleId]) || (phoneE164 && existingPhones[phoneE164])) {
      skippedDuplicates++;
      continue;
    }

    maxNum++;
    var cid = 'P-' + pad3_(maxNum);
    var tier = VALID_TIERS.indexOf(r.suggested_tier) !== -1 ? r.suggested_tier : 'Close Friends & Family';
    var pref = phoneE164 ? 'iMessage' : 'Gmail';
    var holOv = buildHolidayOverrideFromShortlist_(tier, toBool_(r.mothers_day), toBool_(r.fathers_day));
    var firstName = String(r.name).trim().split(/\s+/)[0] || String(r.name).trim();

    newContactArrays.push(rowToArray_('Contacts', {
      contact_id: cid,
      name: String(r.name).trim(),
      first_name: firstName,
      phone_raw: String(r.phone_raw || ''),
      phone_e164: phoneE164,
      alt_phones_e164: String(r.alt_phones_e164 || ''),
      email: email,
      alt_emails: String(r.alt_emails || ''),
      preferred_channel: pref,
      tier: tier,
      cadence_days_override: '',
      birthday: String(r.birthday || ''),
      spouse_kids: String(r.spouse_kids || ''),
      context_note: String(r.review_note || ''),
      holiday_override: holOv,
      muted: false,
      snoozed_until: '',
      last_touched_at: '',
      last_touched_channel: '',
      last_touched_source: '',
      apple_contact_id: appleId,
      archived: false,
      created_at: nowIso,
      updated_at: nowIso
    }));

    if (appleId) existingAppleIds[appleId] = true;
    if (phoneE164) existingPhones[phoneE164] = true;
    sh.getRange(r._row, 21).setValue(cid);
    promotedIds.push(cid);
  }

  if (newContactArrays.length > 0) {
    appendRowsSafe_(getTab_(ss, 'Contacts'), newContactArrays, 1, 0);
    setConfigKey_(ss, 'shortlist_committed_at', nowIso);
  }

  sh.getRange('W2').setValue(false);
  updateShortlistControls_(ss);

  var res = { committed: promotedIds.length, skipped_duplicates: skippedDuplicates, contact_ids: promotedIds };
  writeAudit_(ss, actor, 'shortlist.commit', req.request_id || '', 'shortlist', 'commit', null, res, 'ok');
  return res;
}
