/**
 * Personal CRM API — Contact CRUD, mute, archive, last_touched recomputation.
 */

function getCadenceForContact_(contact, config) {
  if (contact.cadence_days_override !== '' && contact.cadence_days_override !== null && contact.cadence_days_override !== undefined) {
    var ov = Number(contact.cadence_days_override);
    if (!isNaN(ov) && ov > 0) return ov;
  }
  var tier = String(contact.tier || '');
  var raw = '';
  if (tier === 'Inner Circle') raw = config.cadence_inner_circle || '30';
  else if (tier === 'Close Friends & Family') raw = config.cadence_close || '75';
  else if (tier === 'Professional Network') raw = config.cadence_professional || '120';
  else if (tier === 'Occasional') raw = config.cadence_occasional || '';
  if (raw === '' || raw === null || raw === undefined) return null;
  var n = Number(raw);
  return !isNaN(n) && n > 0 ? n : null;
}

function computeDaysSince_(contact, todayYmd) {
  var base = contact.last_touched_at || contact.created_at || '';
  if (!base) return 0;
  var d = parseIsoDate_(base);
  var baseYmd = d ? formatDateMt_(d) : String(base).slice(0, 10);
  var diff = daysBetweenDates_(baseYmd, todayYmd);
  return diff < 0 ? 0 : diff;
}

function handleContactsList_(ss, req) {
  var contacts = readTable_(ss, 'Contacts', 0);
  var config = readConfigMap_(ss);
  var todayYmd = formatDateMt_(nowDate_());
  var q = req.q ? String(req.q).trim().toLowerCase() : '';
  var tier = req.tier ? String(req.tier).trim() : '';
  var tag = req.tag ? String(req.tag).trim() : '';
  var includeMuted = toBool_(req.include_muted);
  ensureNotesSchema_(ss);
  var pendingMap = pendingSuggestionCountMap_(ss);

  var out = [];
  for (var i = 0; i < contacts.length; i++) {
    var c = contacts[i];
    if (toBool_(c.archived)) continue;
    if (!includeMuted && toBool_(c.muted)) continue;
    if (tier && c.tier !== tier) continue;
    if (tag && !contactHasTag_(c, tag)) continue;
    if (q) {
      var hay = (c.name + ' ' + c.email + ' ' + c.phone_e164 + ' ' + c.context_note + ' ' + c.tags + ' ' + c.spouse_name + ' ' + c.kids + ' ' + c.how_we_know + ' ' + c.spouse_kids).toLowerCase();
      if (hay.indexOf(q) === -1) continue;
    }
    var cadence = getCadenceForContact_(c, config);
    var daysSince = computeDaysSince_(c, todayYmd);
    var remember = publicContactRemember_(c);
    out.push({
      contact_id: c.contact_id,
      name: c.name,
      first_name: c.first_name,
      phone_e164: c.phone_e164,
      email: c.email,
      preferred_channel: c.preferred_channel,
      tier: c.tier,
      cadence_days: cadence,
      cadence_days_override: c.cadence_days_override,
      birthday: c.birthday,
      anniversary: c.anniversary || '',
      spouse_kids: remember.spouse_kids,
      spouse_name: remember.spouse_name,
      kids: remember.kids,
      how_we_know: remember.how_we_know,
      tags: remember.tags,
      context_note: c.context_note,
      holiday_override: c.holiday_override,
      muted: toBool_(c.muted),
      snoozed_until: c.snoozed_until,
      last_touched_at: c.last_touched_at,
      last_touched_channel: c.last_touched_channel,
      days_since: daysSince,
      overdue: cadence !== null && daysSince > cadence && !toBool_(c.muted),
      pending_suggestions: pendingMap[String(c.contact_id)] || 0
    });
  }
  return { contacts: out, count: out.length, tags: listCatalogTags_(ss) };
}

function handleContactGet_(ss, req) {
  if (!req.contact_id) throw makeError_('VALIDATION', 'contact_id required');
  var contacts = readTable_(ss, 'Contacts', 0);
  var contact = null;
  for (var i = 0; i < contacts.length; i++) {
    if (contacts[i].contact_id === req.contact_id) { contact = contacts[i]; break; }
  }
  if (!contact) throw makeError_('NOT_FOUND', 'Contact not found: ' + req.contact_id);

  var touches = readTable_(ss, 'TouchLog', 0).filter(function(t) {
    return t.contact_id === req.contact_id;
  });
  touches.sort(function(a, b) {
    return String(b.touched_at).localeCompare(String(a.touched_at));
  });
  var contextMap = getRecentContextByContactMap_(ss);
  ensureNotesSchema_(ss);
  var remember = publicContactRemember_(contact);
  contact.tags = remember.tags;
  contact.spouse_name = remember.spouse_name;
  contact.kids = remember.kids;
  contact.how_we_know = remember.how_we_know;
  contact.spouse_kids = remember.spouse_kids;
  return {
    contact: contact,
    recent_touches: touches.slice(0, 5),
    recent_context: contextMap[String(req.contact_id)] || [],
    notes: readNotesForContact_(ss, req.contact_id, NOTES_MAX_PER_CONTACT),
    suggestions: readPendingSuggestions_(ss, req.contact_id),
    life_events: readActiveLifeEventsForContact_(ss, req.contact_id),
    tags: listCatalogTags_(ss)
  };
}

function nextContactId_(contacts) {
  var maxNum = 0;
  for (var i = 0; i < contacts.length; i++) {
    var m = /^P-(\d+)$/.exec(String(contacts[i].contact_id || ''));
    if (m) {
      var n = Number(m[1]);
      if (n > maxNum) maxNum = n;
    }
  }
  return 'P-' + pad3_(maxNum + 1);
}

function handleContactSave_(ss, actor, req) {
  ensureNotesSchema_(ss);
  var sh = getTab_(ss, 'Contacts');
  var contacts = readTable_(ss, 'Contacts', 0);
  var nowIso = formatIsoMt_(nowDate_());
  var existing = null;
  if (req.contact_id) {
    for (var i = 0; i < contacts.length; i++) {
      if (contacts[i].contact_id === req.contact_id) { existing = contacts[i]; break; }
    }
    if (!existing) throw makeError_('NOT_FOUND', 'Contact not found: ' + req.contact_id);
  }

  var name = String(req.name !== undefined ? req.name : (existing ? existing.name : '')).trim();
  if (!name) throw makeError_('VALIDATION', 'name is required');
  var firstName = String(req.first_name !== undefined ? req.first_name : (existing ? existing.first_name : '')).trim() || name.split(/\s+/)[0];

  var phoneInput = req.phone_raw !== undefined ? req.phone_raw : req.phone;
  var phoneRaw = phoneInput !== undefined ? String(phoneInput).trim() : (existing ? existing.phone_raw : '');
  var phoneE164 = req.phone_e164 !== undefined ? normalizePhoneE164_(req.phone_e164) : (phoneRaw ? normalizePhoneE164_(phoneRaw) : (existing ? existing.phone_e164 : ''));
  var altPhones = req.alt_phones_e164 !== undefined
    ? splitCsv_(req.alt_phones_e164).map(normalizePhoneE164_).filter(Boolean).join(',')
    : (existing ? existing.alt_phones_e164 : '');
  var email = req.email !== undefined ? normalizeEmail_(req.email) : (existing ? existing.email : '');
  var altEmails = req.alt_emails !== undefined
    ? splitCsv_(req.alt_emails).map(normalizeEmail_).filter(Boolean).join(',')
    : (existing ? existing.alt_emails : '');

  var tier = req.tier !== undefined ? normalizeTierInput_(req.tier) : (existing ? existing.tier : 'Close Friends & Family');
  if (VALID_TIERS.indexOf(tier) === -1) throw makeError_('VALIDATION', 'Invalid tier: ' + tier);

  var pref = req.preferred_channel !== undefined
    ? String(req.preferred_channel)
    : (existing ? existing.preferred_channel : (phoneE164 ? 'iMessage' : 'Gmail'));
  if (VALID_PREF_CHANNELS.indexOf(pref) === -1) throw makeError_('VALIDATION', 'Invalid preferred_channel: ' + pref);

  var updated = {
    contact_id: existing ? existing.contact_id : nextContactId_(contacts),
    name: name,
    first_name: firstName,
    phone_raw: phoneRaw,
    phone_e164: phoneE164,
    alt_phones_e164: altPhones,
    email: email,
    alt_emails: altEmails,
    preferred_channel: pref,
    tier: tier,
    cadence_days_override: req.cadence_days_override !== undefined ? req.cadence_days_override : (req.cadence_days !== undefined ? req.cadence_days : (existing ? existing.cadence_days_override : '')),
    birthday: req.birthday !== undefined ? normalizeMonthDay_(req.birthday) : (existing ? existing.birthday : ''),
    spouse_name: req.spouse_name !== undefined ? clipRememberField_(req.spouse_name) : (existing ? String(existing.spouse_name || '') : ''),
    kids: req.kids !== undefined ? clipRememberField_(req.kids) : (existing ? String(existing.kids || '') : ''),
    how_we_know: req.how_we_know !== undefined ? clipRememberField_(req.how_we_know) : (existing ? String(existing.how_we_know || '') : ''),
    tags: req.tags !== undefined ? tagsToCsv_(req.tags) : (existing ? tagsToCsv_(existing.tags) : ''),
    spouse_kids: '',
    context_note: req.context_note !== undefined ? String(req.context_note).trim() : (req.notes !== undefined ? String(req.notes).trim() : (existing ? existing.context_note : '')),
    holiday_override: req.holiday_override !== undefined ? String(req.holiday_override).trim() : (existing ? existing.holiday_override : ''),
    muted: req.muted !== undefined ? toBool_(req.muted) : (existing ? toBool_(existing.muted) : false),
    snoozed_until: req.snoozed_until !== undefined ? String(req.snoozed_until).trim() : (existing ? existing.snoozed_until : ''),
    last_touched_at: existing ? existing.last_touched_at : '',
    last_touched_channel: existing ? existing.last_touched_channel : '',
    last_touched_source: existing ? existing.last_touched_source : '',
    apple_contact_id: existing ? existing.apple_contact_id : (req.apple_contact_id || ''),
    archived: existing ? toBool_(existing.archived) : false,
    created_at: existing ? existing.created_at : nowIso,
    updated_at: nowIso,
    anniversary: req.anniversary !== undefined ? normalizeMonthDay_(req.anniversary) : (existing ? (existing.anniversary || '') : '')
  };

  var legacySpouse = req.spouse_kids !== undefined ? String(req.spouse_kids).trim() : (existing ? String(existing.spouse_kids || '') : '');
  if (!updated.spouse_name && !updated.kids && legacySpouse && req.spouse_name === undefined && req.kids === undefined) {
    updated.spouse_name = clipRememberField_(legacySpouse);
  }
  updated.spouse_kids = composeSpouseKids_(updated.spouse_name, updated.kids, legacySpouse);
  if (updated.tags) rememberCatalogTags_(ss, updated.tags);

  if (existing) {
    sh.getRange(existing._row, 1, 1, CRM_TABS.Contacts.length).setValues([rowToArray_('Contacts', updated)]);
  } else {
    appendRowsSafe_(sh, [rowToArray_('Contacts', updated)], 1, 0);
  }
  writeAudit_(ss, actor, 'contact.save', req.request_id || '', 'contact', updated.contact_id, existing, updated, 'ok');
  var remember = publicContactRemember_(updated);
  updated.tags = remember.tags;
  updated.spouse_kids = remember.spouse_kids;
  return { contact: updated };
}

function handleContactMute_(ss, actor, req) {
  if (!req.contact_id) throw makeError_('VALIDATION', 'contact_id required');
  var sh = getTab_(ss, 'Contacts');
  var contacts = readTable_(ss, 'Contacts', 0);
  var c = null;
  for (var i = 0; i < contacts.length; i++) {
    if (contacts[i].contact_id === req.contact_id) { c = contacts[i]; break; }
  }
  if (!c) throw makeError_('NOT_FOUND', 'Contact not found: ' + req.contact_id);
  var muted = toBool_(req.muted);
  var nowIso = formatIsoMt_(nowDate_());
  sh.getRange(c._row, 16).setValue(muted);
  sh.getRange(c._row, 24).setValue(nowIso);

  var closed = 0;
  if (muted) {
    var qSh = getTab_(ss, 'DraftQueue');
    var qRows = readTable_(ss, 'DraftQueue', 0);
    for (var j = 0; j < qRows.length; j++) {
      var q = qRows[j];
      if (q.contact_id === c.contact_id && (q.status === 'pending' || q.status === 'opened' || q.status === 'snoozed')) {
        qSh.getRange(q._row, 11).setValue('dismissed');
        qSh.getRange(q._row, 14).setValue(nowIso);
        qSh.getRange(q._row, 15).setValue('muted');
        closed++;
      }
    }
  }
  writeAudit_(ss, actor, 'contact.mute', req.request_id || '', 'contact', c.contact_id, { muted: toBool_(c.muted) }, { muted: muted, closed_queue: closed }, 'ok');
  return { contact_id: c.contact_id, muted: muted, closed_queue: closed };
}

function handleContactArchive_(ss, actor, req) {
  if (!req.contact_id) throw makeError_('VALIDATION', 'contact_id required');
  var sh = getTab_(ss, 'Contacts');
  var contacts = readTable_(ss, 'Contacts', 0);
  var c = null;
  for (var i = 0; i < contacts.length; i++) {
    if (contacts[i].contact_id === req.contact_id) { c = contacts[i]; break; }
  }
  if (!c) throw makeError_('NOT_FOUND', 'Contact not found: ' + req.contact_id);
  var nowIso = formatIsoMt_(nowDate_());
  sh.getRange(c._row, 22).setValue(true);
  sh.getRange(c._row, 24).setValue(nowIso);
  writeAudit_(ss, actor, 'contact.archive', req.request_id || '', 'contact', c.contact_id, { archived: false }, { archived: true }, 'ok');
  return { contact_id: c.contact_id, archived: true };
}

/**
 * Updates Contacts.last_touched_* forward-only if candidate timestamp is newer.
 */
function advanceContactLastTouched_(ss, contactRow, touchedAtIso, channel, source) {
  var sh = getTab_(ss, 'Contacts');
  var cur = parseIsoDate_(contactRow.last_touched_at);
  var cand = parseIsoDate_(touchedAtIso);
  if (!cand) return false;
  if (cur && cand.getTime() <= cur.getTime()) return false;
  var iso = formatIsoMt_(cand);
  sh.getRange(contactRow._row, 18, 1, 3).setValues([[iso, channel, source]]);
  sh.getRange(contactRow._row, 24).setValue(formatIsoMt_(nowDate_()));
  contactRow.last_touched_at = iso;
  contactRow.last_touched_channel = channel;
  contactRow.last_touched_source = source;
  return true;
}


function handleContactAdd_(ss, actor, req) {
  var addReq = Object.assign({}, req);
  delete addReq.contact_id;
  return handleContactSave_(ss, actor, addReq);
}

function normalizeImportNameKey_(name) {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ');
}

function importPhoneKey_(raw) {
  var e164 = normalizePhoneE164_(raw);
  if (e164) return e164;
  var digits = String(raw || '').replace(/[^0-9]/g, '');
  if (digits.length === 11 && digits.charAt(0) === '1') return '+1' + digits.slice(1);
  if (digits.length === 10) return '+1' + digits;
  return digits;
}

/**
 * Bulk-create contacts from the PWA import sheet. Reuses handleContactSave_
 * defaults (tier Close Friends & Family, channel from phone/email). Inner
 * saves omit request_id so the batch request_id stays the idempotency key.
 */
function handleContactsImport_(ss, actor, req) {
  var items = Array.isArray(req.contacts) ? req.contacts : [];
  if (items.length === 0) throw makeError_('VALIDATION', 'contacts array is required');
  if (items.length > 50) throw makeError_('VALIDATION', 'Import is limited to 50 contacts at a time');

  var skipExisting = req.skip_existing !== false && req.skip_existing !== 'false';
  var defaultTier = req.tier ? normalizeTierInput_(req.tier) : '';
  var existing = readTable_(ss, 'Contacts', 0).filter(function(c) { return !toBool_(c.archived); });
  var created = [];
  var skipped = [];

  for (var i = 0; i < items.length; i++) {
    var item = items[i] || {};
    var name = String(item.name || '').trim();
    if (!name) {
      skipped.push({ index: i, name: '', reason: 'missing_name' });
      continue;
    }

    if (skipExisting) {
      var nameKey = normalizeImportNameKey_(name);
      var emailKey = normalizeEmail_(item.email);
      var phoneKey = importPhoneKey_(item.phone_raw || item.phone || item.phone_e164);
      var hit = null;
      for (var j = 0; j < existing.length; j++) {
        var c = existing[j];
        if (emailKey && normalizeEmail_(c.email) === emailKey) { hit = c; break; }
        if (phoneKey && importPhoneKey_(c.phone_e164 || c.phone_raw) === phoneKey) { hit = c; break; }
        if (nameKey && normalizeImportNameKey_(c.name) === nameKey) { hit = c; break; }
      }
      if (hit) {
        skipped.push({ index: i, name: name, reason: 'duplicate', contact_id: hit.contact_id });
        continue;
      }
    }

    var saveReq = {
      name: name,
      phone_raw: item.phone_raw !== undefined ? item.phone_raw : (item.phone || ''),
      email: item.email || '',
      context_note: item.context_note !== undefined ? item.context_note : (item.note || ''),
      tier: item.tier || defaultTier || undefined
    };
    var saved = handleContactSave_(ss, actor, saveReq);
    created.push(saved.contact);
    existing.push(saved.contact);
  }

  var res = { created: created, created_count: created.length, skipped: skipped, skipped_count: skipped.length };
  writeAudit_(ss, actor, 'contacts.import', req.request_id || '', 'contacts', 'import', null, res, 'ok');
  return res;
}

function handleContactUpdate_(ss, actor, req) {
  if (!req.contact_id) throw makeError_('VALIDATION', 'contact_id required');
  return handleContactSave_(ss, actor, req);
}

/**
 * v3: Appends a concise dated 1-line Quick Note into Contacts.context_note
 * (preserving existing notes) so draft.pull immediately surfaces it for AI drafts.
 */
function handleContactNote_(ss, actor, req) {
  if (!req.contact_id) throw makeError_('VALIDATION', 'contact_id required');
  var rawNote = String(req.note !== undefined ? req.note : (req.text || '')).trim();
  if (!rawNote) throw makeError_('VALIDATION', 'note is required');
  var cleanNote = rawNote.replace(/[\r\n]+/g, ' ').slice(0, 400);

  ensureNotesSchema_(ss);
  var sh = getTab_(ss, 'Contacts');
  var contacts = readTable_(ss, 'Contacts', 0);
  var c = null;
  for (var i = 0; i < contacts.length; i++) {
    if (contacts[i].contact_id === req.contact_id) { c = contacts[i]; break; }
  }
  if (!c) throw makeError_('NOT_FOUND', 'Contact not found: ' + req.contact_id);

  var now = nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);
  var stamped = '[' + todayYmd + '] ' + cleanNote;
  var prev = String(c.context_note || '').trim();
  var combined = prev ? (stamped + '\n' + prev) : stamped;
  if (combined.length > 2000) combined = combined.slice(0, 2000);

  sh.getRange(c._row, 14).setValue(combined);
  sh.getRange(c._row, 24).setValue(nowIso);
  var noteRow = appendContactNoteRow_(ss, c.contact_id, cleanNote, todayYmd);
  writeAudit_(ss, actor, 'contact.note', req.request_id || '', 'contact', c.contact_id, { context_note: prev }, { context_note: combined }, 'ok');
  return { contact_id: c.contact_id, context_note: combined, added_note: stamped, note: noteRow };
}

/**
 * v3: 1-tap Snooze on a contact (+1w / +1m), pushing snoozed_until and deferring
 * any open pending/opened DraftQueue items without marking sent or touching manual drafts.
 */
function handleContactSnooze_(ss, actor, req) {
  if (!req.contact_id) throw makeError_('VALIDATION', 'contact_id required');
  var period = String(req.period || '1w').toLowerCase();
  var now = nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);
  var until = (period === '1m' || period === '+30d' || period === '30d')
    ? addMonthsYmd_(todayYmd, 1)
    : addDaysYmd_(todayYmd, 7);

  var sh = getTab_(ss, 'Contacts');
  var contacts = readTable_(ss, 'Contacts', 0);
  var c = null;
  for (var i = 0; i < contacts.length; i++) {
    if (contacts[i].contact_id === req.contact_id) { c = contacts[i]; break; }
  }
  if (!c) throw makeError_('NOT_FOUND', 'Contact not found: ' + req.contact_id);

  sh.getRange(c._row, 17).setValue(until);
  sh.getRange(c._row, 24).setValue(nowIso);

  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var snoozedIds = [];
  for (var j = 0; j < qRows.length; j++) {
    var q = qRows[j];
    if (q.contact_id === c.contact_id && (q.status === 'pending' || q.status === 'opened')) {
      qSh.getRange(q._row, 11, 1, 2).setValues([['snoozed', until]]);
      qSh.getRange(q._row, 14).setValue(nowIso);
      snoozedIds.push(q.queue_id);
    }
  }

  var res = { contact_id: c.contact_id, snoozed_until: until, snoozed_queue_ids: snoozedIds };
  writeAudit_(ss, actor, 'contact.snooze', req.request_id || '', 'contact', c.contact_id, { snoozed_until: c.snoozed_until }, res, 'ok');
  return res;
}

/**
 * v3: Mac sync endpoint to fill blank birthday/anniversary values on active contacts
 * without ever overwriting existing user-edited values in the Sheet.
 */
function handleSyncPushDates_(ss, actor, req) {
  var items = Array.isArray(req.dates) ? req.dates : [];
  var sh = getTab_(ss, 'Contacts');
  var contacts = readTable_(ss, 'Contacts', 0);
  var byId = {};
  for (var i = 0; i < contacts.length; i++) byId[contacts[i].contact_id] = contacts[i];

  var nowIso = formatIsoMt_(nowDate_());
  var updatedBday = 0;
  var updatedAnniv = 0;
  var skipped = 0;
  var annivCol = CRM_TABS.Contacts.indexOf('anniversary') + 1;

  for (var j = 0; j < items.length; j++) {
    var it = items[j];
    var c = byId[String(it.contact_id || '')];
    if (!c || toBool_(c.archived)) { skipped++; continue; }
    var touched = false;
    if (it.birthday && !String(c.birthday || '').trim()) {
      try {
        var normB = normalizeMonthDay_(it.birthday);
        if (normB) {
          sh.getRange(c._row, 12).setValue(normB);
          c.birthday = normB;
          updatedBday++;
          touched = true;
        }
      } catch (e) {}
    }
    if (it.anniversary && !String(c.anniversary || '').trim() && annivCol > 0) {
      try {
        var normA = normalizeMonthDay_(it.anniversary);
        if (normA) {
          sh.getRange(c._row, annivCol).setValue(normA);
          c.anniversary = normA;
          updatedAnniv++;
          touched = true;
        }
      } catch (e) {}
    }
    if (touched) {
      sh.getRange(c._row, 24).setValue(nowIso);
    } else {
      skipped++;
    }
  }

  var res = { updated_birthdays: updatedBday, updated_anniversaries: updatedAnniv, skipped: skipped };
  writeAudit_(ss, actor, 'sync.push_dates', req.request_id || '', 'sync', 'mac_dates', null, res, 'ok');
  return res;
}
