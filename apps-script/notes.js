/**
 * Personal CRM API — Schema v4 per-contact notes, tags, and AI-suggested facts.
 * All personal data stays in the private Google Sheet. Suggestions stay pending
 * until Camron Accepts or Dismisses them in the PWA.
 */

var NOTES_MAX_PER_CONTACT = 40;
var NOTES_PULL_PER_CONTACT = 8;
var SUGGESTIONS_MAX_PENDING_PER_CONTACT = 12;
var NOTE_TEXT_MAX = 400;
var TAG_NAME_MAX = 40;
var REMEMBER_FIELD_MAX = 240;

function ensureTabWithHeaders_(ss, name) {
  var headers = CRM_TABS[name];
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    try { sh.setFrozenRows(1); } catch (e) {}
    return sh;
  }
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]);
    try { sh.setFrozenRows(1); } catch (e) {}
  }
  return sh;
}

function ensureContactsNotesCols_(ss) {
  var sh = getTab_(ss, 'Contacts');
  var needed = CRM_TABS.Contacts.length;
  var maxC = 0;
  try { maxC = sh.getMaxColumns(); } catch (e) { maxC = 0; }
  if (maxC > 0 && maxC < needed) {
    try { sh.insertColumnsAfter(maxC, needed - maxC); } catch (e2) {}
  }
  var extra = ['tags', 'spouse_name', 'kids', 'how_we_know'];
  for (var i = 0; i < extra.length; i++) {
    var colIdx = CRM_TABS.Contacts.indexOf(extra[i]) + 1;
    if (colIdx <= 0) continue;
    var cur = String(sh.getRange(1, colIdx).getValue() || '').trim();
    if (!cur) sh.getRange(1, colIdx).setValue(extra[i]);
  }
}

function seedDefaultTags_(ss) {
  var sh = ensureTabWithHeaders_(ss, 'TagCatalog');
  var rows = [];
  try { rows = readTable_(ss, 'TagCatalog', 0); } catch (e) { rows = []; }
  if (rows.length > 0) return;
  var nowIso = formatIsoMt_(nowDate_());
  var toAppend = [];
  for (var i = 0; i < DEFAULT_CONTACT_TAGS.length; i++) {
    toAppend.push([DEFAULT_CONTACT_TAGS[i], nowIso]);
  }
  appendRowsSafe_(sh, toAppend, 1, 0);
}

function ensureNotesSchema_(ss) {
  ensureContactsNotesCols_(ss);
  ensureTabWithHeaders_(ss, 'ContactNotes');
  ensureTabWithHeaders_(ss, 'ContactNotesArchive');
  ensureTabWithHeaders_(ss, 'NoteSuggestions');
  ensureTabWithHeaders_(ss, 'TagCatalog');
  seedDefaultTags_(ss);
}

function normalizeTagName_(raw) {
  var s = String(raw || '').replace(/[\r\n,]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  if (s.length > TAG_NAME_MAX) s = s.slice(0, TAG_NAME_MAX).trim();
  return s;
}

function parseTagsInput_(raw) {
  var list = [];
  if (Array.isArray(raw)) list = raw;
  else if (raw !== undefined && raw !== null && raw !== '') list = splitCsv_(raw);
  var out = [];
  var seen = {};
  for (var i = 0; i < list.length; i++) {
    var name = normalizeTagName_(list[i]);
    if (!name) continue;
    var key = name.toLowerCase();
    if (seen[key]) continue;
    seen[key] = true;
    out.push(name);
  }
  return out;
}

function tagsToCsv_(tags) {
  return parseTagsInput_(tags).join(', ');
}

function contactHasTag_(contact, tag) {
  var want = normalizeTagName_(tag).toLowerCase();
  if (!want) return false;
  var tags = parseTagsInput_(contact && contact.tags);
  for (var i = 0; i < tags.length; i++) {
    if (tags[i].toLowerCase() === want) return true;
  }
  return false;
}

function composeSpouseKids_(spouseName, kids, legacy) {
  var s = String(spouseName || '').trim();
  var k = String(kids || '').trim();
  if (s && k) return s + ' and ' + k;
  if (s) return s;
  if (k) return k;
  return String(legacy || '').trim();
}

function clipRememberField_(raw) {
  var s = String(raw || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length > REMEMBER_FIELD_MAX) s = s.slice(0, REMEMBER_FIELD_MAX).trim();
  return s;
}

function findContactRow_(ss, contactId) {
  var contacts = readTable_(ss, 'Contacts', 0);
  for (var i = 0; i < contacts.length; i++) {
    if (contacts[i].contact_id === contactId) return contacts[i];
  }
  return null;
}

function rememberCatalogTag_(ss, tagName) {
  var name = normalizeTagName_(tagName);
  if (!name) return;
  ensureNotesSchema_(ss);
  var rows = readTable_(ss, 'TagCatalog', 0);
  var key = name.toLowerCase();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].tag_name || '').trim().toLowerCase() === key) return;
  }
  appendRowsSafe_(getTab_(ss, 'TagCatalog'), [[name, formatIsoMt_(nowDate_())]], 1, 0);
}

function rememberCatalogTags_(ss, tags) {
  var list = parseTagsInput_(tags);
  for (var i = 0; i < list.length; i++) rememberCatalogTag_(ss, list[i]);
}

function listCatalogTags_(ss) {
  ensureNotesSchema_(ss);
  var rows = readTable_(ss, 'TagCatalog', 0);
  var seen = {};
  var out = [];
  function add(name) {
    var n = normalizeTagName_(name);
    if (!n) return;
    var key = n.toLowerCase();
    if (seen[key]) return;
    seen[key] = true;
    out.push(n);
  }
  for (var d = 0; d < DEFAULT_CONTACT_TAGS.length; d++) add(DEFAULT_CONTACT_TAGS[d]);
  for (var i = 0; i < rows.length; i++) add(rows[i].tag_name);
  var contacts = readTable_(ss, 'Contacts', 0);
  for (var c = 0; c < contacts.length; c++) {
    if (toBool_(contacts[c].archived)) continue;
    var tags = parseTagsInput_(contacts[c].tags);
    for (var t = 0; t < tags.length; t++) add(tags[t]);
  }
  return out;
}

function readNotesForContact_(ss, contactId, limit) {
  ensureNotesSchema_(ss);
  var rows = readTable_(ss, 'ContactNotes', 0).filter(function(n) {
    return String(n.contact_id) === String(contactId) && String(n.note_text || '').trim();
  });
  rows.sort(function(a, b) {
    var da = String(b.noted_on || b.created_at || '').localeCompare(String(a.noted_on || a.created_at || ''));
    if (da !== 0) return da;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });
  var max = limit || NOTES_MAX_PER_CONTACT;
  return rows.slice(0, max).map(function(n) {
    return {
      note_id: String(n.note_id || ''),
      contact_id: String(n.contact_id || ''),
      noted_on: String(n.noted_on || '').slice(0, 10),
      note_text: String(n.note_text || ''),
      created_at: String(n.created_at || '')
    };
  });
}

function getNotesByContactMap_(ss, limit) {
  ensureNotesSchema_(ss);
  var rows = readTable_(ss, 'ContactNotes', 0);
  var map = {};
  for (var i = 0; i < rows.length; i++) {
    var n = rows[i];
    var cid = String(n.contact_id || '');
    if (!cid || !String(n.note_text || '').trim()) continue;
    if (!map[cid]) map[cid] = [];
    map[cid].push({
      note_id: String(n.note_id || ''),
      noted_on: String(n.noted_on || '').slice(0, 10),
      note_text: String(n.note_text || ''),
      created_at: String(n.created_at || '')
    });
  }
  var cids = Object.keys(map);
  var max = limit || NOTES_PULL_PER_CONTACT;
  for (var j = 0; j < cids.length; j++) {
    map[cids[j]].sort(function(a, b) {
      var d = String(b.noted_on || '').localeCompare(String(a.noted_on || ''));
      if (d !== 0) return d;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
    if (map[cids[j]].length > max) map[cids[j]] = map[cids[j]].slice(0, max);
  }
  return map;
}

function readPendingSuggestions_(ss, contactId) {
  ensureNotesSchema_(ss);
  var rows = readTable_(ss, 'NoteSuggestions', 0).filter(function(s) {
    if (String(s.status || 'pending') !== 'pending') return false;
    if (contactId && String(s.contact_id) !== String(contactId)) return false;
    return Boolean(String(s.fact_text || '').trim());
  });
  rows.sort(function(a, b) {
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });
  return rows.map(function(s) {
    var offsets = [];
    if (s.checkin_offsets) {
      try { offsets = JSON.parse(String(s.checkin_offsets)); } catch (e) { offsets = []; }
    }
    return {
      suggestion_id: String(s.suggestion_id || ''),
      contact_id: String(s.contact_id || ''),
      fact_text: String(s.fact_text || ''),
      field_hint: String(s.field_hint || ''),
      source: String(s.source || ''),
      source_date: String(s.source_date || ''),
      status: 'pending',
      created_at: String(s.created_at || ''),
      event_type: String(s.event_type || ''),
      event_date: String(s.event_date || ''),
      checkin_offsets: Array.isArray(offsets) ? offsets : [],
      source_ref: String(s.source_ref || ''),
      dedupe_key: String(s.dedupe_key || '')
    };
  });
}

function pendingSuggestionCountMap_(ss) {
  var pending = readPendingSuggestions_(ss);
  var map = {};
  for (var i = 0; i < pending.length; i++) {
    var cid = pending[i].contact_id;
    map[cid] = (map[cid] || 0) + 1;
  }
  return map;
}

function appendContactNoteRow_(ss, contactId, noteText, notedOn) {
  ensureNotesSchema_(ss);
  var text = String(noteText || '').replace(/[\r\n]+/g, ' ').trim().slice(0, NOTE_TEXT_MAX);
  if (!text) throw makeError_('VALIDATION', 'note is required');
  var now = nowDate_();
  var day = notedOn || formatDateMt_(now);
  var nowIso = formatIsoMt_(now);
  var row = {
    note_id: genNoteId_(),
    contact_id: contactId,
    noted_on: day,
    note_text: text,
    created_at: nowIso
  };
  appendRowsSafe_(getTab_(ss, 'ContactNotes'), [rowToArray_('ContactNotes', row)], 1, 0);
  pruneOldNotes_(ss, contactId);
  return row;
}

function pruneOldNotes_(ss, contactId) {
  var sh = getTab_(ss, 'ContactNotes');
  var rows = readTable_(ss, 'ContactNotes', 0).filter(function(n) {
    return String(n.contact_id) === String(contactId);
  });
  if (rows.length <= NOTES_MAX_PER_CONTACT) return;
  rows.sort(function(a, b) {
    return String(a.created_at || a.noted_on || '').localeCompare(String(b.created_at || b.noted_on || ''));
  });
  var drop = rows.length - NOTES_MAX_PER_CONTACT;
  var nowIso = formatIsoMt_(nowDate_());
  var archiveRows = [];
  for (var i = 0; i < drop; i++) {
    archiveRows.push([
      rows[i].note_id, rows[i].contact_id, rows[i].noted_on,
      rows[i].note_text, rows[i].created_at, nowIso
    ]);
  }
  appendRowsSafe_(getTab_(ss, 'ContactNotesArchive'), archiveRows, 1, 0);
  for (var j = 0; j < drop; j++) {
    sh.getRange(rows[j]._row, 1, 1, CRM_TABS.ContactNotes.length).clearContent();
  }
}

function composeRememberContext_(contact, notes) {
  var bits = [];
  var how = String((contact && contact.how_we_know) || '').trim();
  if (how) bits.push('How we know them: ' + how);
  var family = composeSpouseKids_(contact && contact.spouse_name, contact && contact.kids, contact && contact.spouse_kids);
  if (family) bits.push('Family: ' + family);
  var tags = parseTagsInput_(contact && contact.tags);
  if (tags.length) bits.push('Tags: ' + tags.join(', '));
  var summary = String((contact && contact.context_note) || '').trim();
  if (summary) bits.push(summary);
  var noteList = Array.isArray(notes) ? notes : [];
  if (noteList.length) {
    var lines = [];
    for (var i = 0; i < noteList.length && i < NOTES_PULL_PER_CONTACT; i++) {
      var n = noteList[i];
      var day = String(n.noted_on || '').slice(5).replace('-', '/');
      lines.push((day ? day + ': ' : '') + String(n.note_text || '').trim());
    }
    if (lines.length) bits.push('Recent notes: ' + lines.join(' | '));
  }
  return bits.join('\n');
}

function publicContactRemember_(contact) {
  return {
    tags: parseTagsInput_(contact && contact.tags),
    spouse_name: String((contact && contact.spouse_name) || ''),
    kids: String((contact && contact.kids) || ''),
    how_we_know: String((contact && contact.how_we_know) || ''),
    spouse_kids: composeSpouseKids_(contact && contact.spouse_name, contact && contact.kids, contact && contact.spouse_kids)
  };
}

function extractHintValue_(hint, fact) {
  var s = clipRememberField_(fact);
  if (hint === 'spouse_name') {
    var m = /^(?:spouse|wife|husband|partner)\s*(?:is|:)\s*(.+)$/i.exec(s);
    if (m) return clipRememberField_(m[1]);
  }
  return s;
}

function applyAcceptedSuggestion_(ss, contact, suggestion) {
  var hint = String(suggestion.field_hint || '').trim();
  var fact = extractHintValue_(hint, suggestion.fact_text);
  var sh = getTab_(ss, 'Contacts');
  var nowIso = formatIsoMt_(nowDate_());
  var changed = {};

  if (hint === 'spouse_name' && fact && !String(contact.spouse_name || '').trim()) {
    var spouseCol = CRM_TABS.Contacts.indexOf('spouse_name') + 1;
    sh.getRange(contact._row, spouseCol).setValue(fact);
    contact.spouse_name = fact;
    changed.spouse_name = fact;
  } else if (hint === 'kids' && fact && !String(contact.kids || '').trim()) {
    var kidsCol = CRM_TABS.Contacts.indexOf('kids') + 1;
    sh.getRange(contact._row, kidsCol).setValue(fact);
    contact.kids = fact;
    changed.kids = fact;
  } else if (hint === 'how_we_know' && fact && !String(contact.how_we_know || '').trim()) {
    var howCol = CRM_TABS.Contacts.indexOf('how_we_know') + 1;
    sh.getRange(contact._row, howCol).setValue(fact);
    contact.how_we_know = fact;
    changed.how_we_know = fact;
  } else if (hint === 'tags' && fact) {
    var nextTags = parseTagsInput_(contact.tags).concat(parseTagsInput_(fact));
    var csv = tagsToCsv_(nextTags);
    var tagsCol = CRM_TABS.Contacts.indexOf('tags') + 1;
    sh.getRange(contact._row, tagsCol).setValue(csv);
    contact.tags = csv;
    rememberCatalogTags_(ss, nextTags);
    changed.tags = csv;
  }

  var spouseKids = composeSpouseKids_(contact.spouse_name, contact.kids, contact.spouse_kids);
  if (spouseKids !== String(contact.spouse_kids || '')) {
    sh.getRange(contact._row, 13).setValue(spouseKids);
    contact.spouse_kids = spouseKids;
    changed.spouse_kids = spouseKids;
  }
  sh.getRange(contact._row, 24).setValue(nowIso);
  return changed;
}

function handleTagsList_(ss) {
  return { tags: listCatalogTags_(ss) };
}

function handleSuggestionPush_(ss, actor, req) {
  ensureNotesSchema_(ss);
  ensureV5Schema_(ss);
  var items = Array.isArray(req.items) ? req.items : (Array.isArray(req.suggestions) ? req.suggestions : []);
  if (items.length === 0 && (req.contact_id || req.fact_text || req.fact)) {
    items = [req];
  }
  if (items.length === 0) throw makeError_('VALIDATION', 'items array is required');
  if (items.length > 50) throw makeError_('VALIDATION', 'suggestion.push is limited to 50 items');

  var contacts = readTable_(ss, 'Contacts', 0);
  var byId = {};
  for (var i = 0; i < contacts.length; i++) byId[String(contacts[i].contact_id)] = contacts[i];

  var now = nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);

  var existing = readTable_(ss, 'NoteSuggestions', 0);
  var pendingKeys = {};
  var pendingCount = {};
  var allLifeDedupeKeys = {};
  var todayLifeCount = 0;

  for (var e = 0; e < existing.length; e++) {
    var ex = existing[e];
    var exHint = String(ex.field_hint || '');
    var exStatus = String(ex.status || 'pending');
    if (exHint === 'life_event') {
      var exDk = String(ex.dedupe_key || '').trim().toLowerCase();
      if (!exDk && ex.contact_id && ex.event_type && ex.event_date) {
        exDk = (String(ex.contact_id) + '|' + String(ex.event_type) + '|' + String(ex.event_date)).toLowerCase();
      }
      if (exDk) allLifeDedupeKeys[exDk] = true;
      if (String(ex.created_at || '').slice(0, 10) === todayYmd) {
        todayLifeCount++;
      }
    }
    if (exStatus !== 'pending') continue;
    var ek = String(ex.contact_id) + '|' + String(ex.fact_text || '').trim().toLowerCase();
    pendingKeys[ek] = true;
    pendingCount[ex.contact_id] = (pendingCount[ex.contact_id] || 0) + 1;
  }

  var existingLifeKeys = {};
  var lifeRows = readLifeEventsSafe_(ss);
  for (var li = 0; li < lifeRows.length; li++) {
    var lr = lifeRows[li];
    var ldk = (String(lr.contact_id || '') + '|' + String(lr.kind || '') + '|' + String(lr.event_date || '')).toLowerCase();
    if (lr.contact_id && lr.kind && lr.event_date) existingLifeKeys[ldk] = true;
  }

  var accepted = [];
  var skipped = [];
  var toAppend = [];

  for (var j = 0; j < items.length; j++) {
    var it = items[j] || {};
    var cid = String(it.contact_id || '').trim();
    var fact = String(it.fact_text !== undefined ? it.fact_text : (it.fact || it.note || '')).replace(/[\r\n]+/g, ' ').trim().slice(0, NOTE_TEXT_MAX);
    var contact = byId[cid];
    if (!cid || !contact || toBool_(contact.archived)) {
      skipped.push({ index: j, reason: 'unknown_contact' });
      continue;
    }
    if (!fact) {
      skipped.push({ index: j, contact_id: cid, reason: 'missing_fact' });
      continue;
    }

    var rawHint = String(it.field_hint || it.field || '').trim();
    var isLife = rawHint === 'life_event';
    var hint = VALID_SUGGESTION_HINTS.indexOf(rawHint) !== -1 ? rawHint : '';
    var source = String(it.source || 'bot').replace(/[\r\n]+/g, ' ').trim().slice(0, 80) || 'bot';
    var sourceDate = String(it.source_date || it.date || '').trim().slice(0, 10);
    var sourceRef = String(it.source_ref || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 80);

    var eventType = '';
    var eventDate = '';
    var offsetsJson = '';
    var dedupeKey = '';

    if (isLife) {
      eventType = String(it.event_type || it.kind || '').trim().toLowerCase();
      if (VALID_LIFE_EVENT_KINDS.indexOf(eventType) === -1) {
        skipped.push({ index: j, contact_id: cid, reason: 'invalid_event_type' });
        continue;
      }
      var rawEvDate = String(it.event_date || '').trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rawEvDate)) {
        skipped.push({ index: j, contact_id: cid, reason: 'invalid_event_date' });
        continue;
      }
      try {
        eventDate = normalizeYmdStrict_(rawEvDate, 'event_date');
      } catch (eDate) {
        skipped.push({ index: j, contact_id: cid, reason: 'invalid_event_date' });
        continue;
      }
      var parsedOffsets;
      try {
        parsedOffsets = (it.checkin_offsets !== undefined && it.checkin_offsets !== null && it.checkin_offsets !== '')
          ? parseOffsetsInput_(it.checkin_offsets, eventType)
          : defaultLifeOffsets_(eventType, eventDate);
      } catch (eOff) {
        skipped.push({ index: j, contact_id: cid, reason: 'invalid_checkin_offsets' });
        continue;
      }
      offsetsJson = JSON.stringify(parsedOffsets);
      dedupeKey = (cid + '|' + eventType + '|' + eventDate).toLowerCase();

      if (allLifeDedupeKeys[dedupeKey]) {
        skipped.push({ index: j, contact_id: cid, reason: 'duplicate_life_event' });
        continue;
      }
      if (existingLifeKeys[dedupeKey]) {
        skipped.push({ index: j, contact_id: cid, reason: 'existing_life_event' });
        continue;
      }
      if (todayLifeCount >= LIFE_SUGGESTIONS_MAX_PER_DAY) {
        skipped.push({ index: j, contact_id: cid, reason: 'daily_cap' });
        continue;
      }
    } else {
      var key = cid + '|' + fact.toLowerCase();
      if (pendingKeys[key]) {
        skipped.push({ index: j, contact_id: cid, reason: 'duplicate' });
        continue;
      }
      if ((pendingCount[cid] || 0) >= SUGGESTIONS_MAX_PENDING_PER_CONTACT) {
        skipped.push({ index: j, contact_id: cid, reason: 'pending_limit' });
        continue;
      }
    }

    var row = {
      suggestion_id: genSuggestionId_(),
      contact_id: cid,
      fact_text: fact,
      field_hint: hint,
      source: source,
      source_date: sourceDate,
      status: 'pending',
      created_at: nowIso,
      resolved_at: '',
      event_type: eventType,
      event_date: eventDate,
      checkin_offsets: offsetsJson,
      source_ref: sourceRef,
      dedupe_key: dedupeKey
    };
    toAppend.push(rowToArray_('NoteSuggestions', row));
    if (isLife) {
      allLifeDedupeKeys[dedupeKey] = true;
      todayLifeCount++;
    } else {
      pendingKeys[cid + '|' + fact.toLowerCase()] = true;
      pendingCount[cid] = (pendingCount[cid] || 0) + 1;
    }
    accepted.push({ suggestion_id: row.suggestion_id, contact_id: cid, field_hint: hint });
  }

  if (toAppend.length > 0) {
    appendRowsSafe_(getTab_(ss, 'NoteSuggestions'), toAppend, 1, 0);
  }
  var res = {
    inserted: accepted.length,
    skipped: skipped.length,
    suggestions: accepted,
    skipped_items: skipped,
    life_suggestions_used_today: todayLifeCount,
    life_suggestions_daily_cap: LIFE_SUGGESTIONS_MAX_PER_DAY
  };
  writeAudit_(ss, actor, 'suggestion.push', req.request_id || '', 'suggestion_batch', 'bot', null, { inserted: res.inserted, skipped: res.skipped }, 'ok');
  return res;
}

function findSuggestionRow_(ss, suggestionId) {
  if (!suggestionId) throw makeError_('VALIDATION', 'suggestion_id required');
  ensureNotesSchema_(ss);
  var rows = readTable_(ss, 'NoteSuggestions', 0);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].suggestion_id) === String(suggestionId)) return rows[i];
  }
  throw makeError_('NOT_FOUND', 'Suggestion not found: ' + suggestionId);
}

function handleSuggestionAccept_(ss, actor, req) {
  var sug = findSuggestionRow_(ss, req.suggestion_id);
  if (String(sug.status || 'pending') !== 'pending') {
    throw makeError_('VALIDATION', 'Suggestion is already ' + sug.status);
  }
  var contact = findContactRow_(ss, sug.contact_id);
  if (!contact) throw makeError_('NOT_FOUND', 'Contact not found: ' + sug.contact_id);

  if (String(sug.field_hint || '') === 'life_event') {
    var prefOffsets = [];
    if (sug.checkin_offsets) {
      try { prefOffsets = JSON.parse(String(sug.checkin_offsets)); } catch (e) { prefOffsets = []; }
    }
    return {
      suggestion_id: sug.suggestion_id,
      contact_id: sug.contact_id,
      status: 'pending',
      requires_form_save: true,
      prefill: {
        suggestion_id: sug.suggestion_id,
        contact_id: sug.contact_id,
        kind: String(sug.event_type || 'custom'),
        label: String(sug.fact_text || ''),
        event_date: String(sug.event_date || ''),
        checkin_offsets: Array.isArray(prefOffsets) ? prefOffsets : [],
        source_ref: String(sug.source_ref || ''),
        source: String(sug.source || ''),
        source_date: String(sug.source_date || '')
      }
    };
  }

  var changed = applyAcceptedSuggestion_(ss, contact, sug);
  var note = appendContactNoteRow_(ss, contact.contact_id, sug.fact_text, formatDateMt_(nowDate_()));

  var prevNote = String(contact.context_note || '').trim();
  var stamped = '[' + note.noted_on + '] ' + note.note_text;
  var combined = prevNote ? (stamped + '\n' + prevNote) : stamped;
  if (combined.length > 2000) combined = combined.slice(0, 2000);
  getTab_(ss, 'Contacts').getRange(contact._row, 14).setValue(combined);

  var nowIso = formatIsoMt_(nowDate_());
  var sugSh = getTab_(ss, 'NoteSuggestions');
  sugSh.getRange(sug._row, 7).setValue('accepted');
  sugSh.getRange(sug._row, 9).setValue(nowIso);

  var res = {
    suggestion_id: sug.suggestion_id,
    contact_id: contact.contact_id,
    status: 'accepted',
    note: note,
    context_note: combined,
    updated_fields: changed
  };
  writeAudit_(ss, actor, 'suggestion.accept', req.request_id || '', 'suggestion', sug.suggestion_id, { status: 'pending' }, res, 'ok');
  return res;
}

function handleSuggestionDismiss_(ss, actor, req) {
  var sug = findSuggestionRow_(ss, req.suggestion_id);
  if (String(sug.status || 'pending') !== 'pending') {
    throw makeError_('VALIDATION', 'Suggestion is already ' + sug.status);
  }
  var nowIso = formatIsoMt_(nowDate_());
  var sugSh = getTab_(ss, 'NoteSuggestions');
  sugSh.getRange(sug._row, 7).setValue('dismissed');
  sugSh.getRange(sug._row, 9).setValue(nowIso);
  var res = { suggestion_id: sug.suggestion_id, contact_id: sug.contact_id, status: 'dismissed' };
  writeAudit_(ss, actor, 'suggestion.dismiss', req.request_id || '', 'suggestion', sug.suggestion_id, { status: 'pending' }, res, 'ok');
  return res;
}
