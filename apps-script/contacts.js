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
  var includeMuted = toBool_(req.include_muted);

  var out = [];
  for (var i = 0; i < contacts.length; i++) {
    var c = contacts[i];
    if (toBool_(c.archived)) continue;
    if (!includeMuted && toBool_(c.muted)) continue;
    if (tier && c.tier !== tier) continue;
    if (q) {
      var hay = (c.name + ' ' + c.email + ' ' + c.phone_e164 + ' ' + c.context_note).toLowerCase();
      if (hay.indexOf(q) === -1) continue;
    }
    var cadence = getCadenceForContact_(c, config);
    var daysSince = computeDaysSince_(c, todayYmd);
    out.push({
      contact_id: c.contact_id,
      name: c.name,
      first_name: c.first_name,
      phone_e164: c.phone_e164,
      email: c.email,
      preferred_channel: c.preferred_channel,
      tier: c.tier,
      cadence_days: cadence,
      birthday: c.birthday,
      spouse_kids: c.spouse_kids,
      context_note: c.context_note,
      holiday_override: c.holiday_override,
      muted: toBool_(c.muted),
      snoozed_until: c.snoozed_until,
      last_touched_at: c.last_touched_at,
      last_touched_channel: c.last_touched_channel,
      days_since: daysSince,
      overdue: cadence !== null && daysSince > cadence && !toBool_(c.muted)
    });
  }
  return { contacts: out, count: out.length };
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
  contact.recent_context = recentContextForContact_(ss, req.contact_id);
  return { contact: contact, recent_touches: touches.slice(0, 5) };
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

  var phoneRaw = req.phone_raw !== undefined ? String(req.phone_raw).trim() : (existing ? existing.phone_raw : '');
  var phoneE164 = req.phone_e164 !== undefined ? normalizePhoneE164_(req.phone_e164) : (phoneRaw ? normalizePhoneE164_(phoneRaw) : (existing ? existing.phone_e164 : ''));
  var altPhones = req.alt_phones_e164 !== undefined
    ? splitCsv_(req.alt_phones_e164).map(normalizePhoneE164_).filter(Boolean).join(',')
    : (existing ? existing.alt_phones_e164 : '');
  var email = req.email !== undefined ? normalizeEmail_(req.email) : (existing ? existing.email : '');
  var altEmails = req.alt_emails !== undefined
    ? splitCsv_(req.alt_emails).map(normalizeEmail_).filter(Boolean).join(',')
    : (existing ? existing.alt_emails : '');

  var tier = req.tier !== undefined ? String(req.tier) : (existing ? existing.tier : 'Close Friends & Family');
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
    cadence_days_override: req.cadence_days_override !== undefined ? req.cadence_days_override : (existing ? existing.cadence_days_override : ''),
    birthday: req.birthday !== undefined ? String(req.birthday).trim() : (existing ? existing.birthday : ''),
    spouse_kids: req.spouse_kids !== undefined ? String(req.spouse_kids).trim() : (existing ? existing.spouse_kids : ''),
    context_note: req.context_note !== undefined ? String(req.context_note).trim() : (existing ? existing.context_note : ''),
    holiday_override: req.holiday_override !== undefined ? String(req.holiday_override).trim() : (existing ? existing.holiday_override : ''),
    muted: req.muted !== undefined ? toBool_(req.muted) : (existing ? toBool_(existing.muted) : false),
    snoozed_until: req.snoozed_until !== undefined ? String(req.snoozed_until).trim() : (existing ? existing.snoozed_until : ''),
    last_touched_at: existing ? existing.last_touched_at : '',
    last_touched_channel: existing ? existing.last_touched_channel : '',
    last_touched_source: existing ? existing.last_touched_source : '',
    apple_contact_id: existing ? existing.apple_contact_id : (req.apple_contact_id || ''),
    archived: existing ? toBool_(existing.archived) : false,
    created_at: existing ? existing.created_at : nowIso,
    updated_at: nowIso
  };

  if (existing) {
    sh.getRange(existing._row, 1, 1, CRM_TABS.Contacts.length).setValues([rowToArray_('Contacts', updated)]);
  } else {
    appendRowsSafe_(sh, [rowToArray_('Contacts', updated)], 1, 0);
  }
  writeAudit_(ss, actor, 'contact.save', req.request_id || '', 'contact', updated.contact_id, existing, updated, 'ok');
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
