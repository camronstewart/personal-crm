/**
 * Personal CRM API — v5 Phase B: Manual Life-Event Nudges.
 * Draft-and-approve only; zero automated sending; gentle tone for illness & loss.
 */

var VALID_LIFE_EVENT_KINDS = ['mission', 'baby', 'job', 'move', 'illness', 'loss', 'wedding', 'promise', 'custom'];
var GENTLE_LIFE_EVENT_KINDS = ['illness', 'loss'];
var LIFE_LABEL_MAX = 120;
var LIFE_BACKDATE_GRACE_DAYS = 14;

function isGentleLifeKind_(kind) {
  return GENTLE_LIFE_EVENT_KINDS.indexOf(String(kind || '').toLowerCase()) !== -1;
}

function normalizeLifeKind_(raw) {
  var k = String(raw || '').trim().toLowerCase();
  if (VALID_LIFE_EVENT_KINDS.indexOf(k) === -1) {
    throw makeError_('VALIDATION', 'Invalid life event kind: ' + k);
  }
  return k;
}

function normalizeYmdStrict_(raw, fieldName) {
  var s = String(raw || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    throw makeError_('VALIDATION', (fieldName || 'date') + ' must be YYYY-MM-DD: ' + s);
  }
  var p = s.split('-').map(Number);
  var dt = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
  if (isNaN(dt.getTime()) || dt.getUTCFullYear() !== p[0] || (dt.getUTCMonth() + 1) !== p[1] || dt.getUTCDate() !== p[2]) {
    throw makeError_('VALIDATION', 'Invalid calendar date for ' + (fieldName || 'date') + ': ' + s);
  }
  return s;
}

function defaultLifeOffsets_(kind, eventDate, opts) {
  var k = normalizeLifeKind_(kind);
  var o = opts || {};
  if (k === 'mission') {
    var months = String(o.missionary_type || 'elder').toLowerCase() === 'sister' ? 18 : 24;
    var homeDate = o.homecoming_date ? normalizeYmdStrict_(o.homecoming_date, 'homecoming_date') : addMonthsYmd_(eventDate, months);
    return ['1mo', '3mo', '12mo', { date: homeDate, label: 'homecoming' }];
  }
  if (k === 'baby') return ['2w', '3mo', '12mo'];
  if (k === 'job') return ['1mo', '6mo'];
  if (k === 'move') return ['2w', '3mo'];
  if (k === 'illness') return ['3d', '2w'];
  if (k === 'loss') return ['1w', '1mo', '12mo'];
  if (k === 'wedding') return ['1mo', '12mo'];
  if (k === 'promise') return ['3d', 'weekly'];
  return ['1w'];
}

function parseOffsetsInput_(raw, kind, eventDate, opts) {
  var arr = null;
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === 'string' && raw.trim()) {
    try {
      var parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed;
    } catch (e) {
      throw makeError_('VALIDATION', 'checkin_offsets must be a valid JSON array');
    }
  }
  if (!arr || arr.length === 0) {
    arr = defaultLifeOffsets_(kind, eventDate, opts);
  }
  var clean = [];
  for (var i = 0; i < arr.length; i++) {
    var item = arr[i];
    if (typeof item === 'string') {
      var s = item.trim();
      if (!s) continue;
      if (s === 'weekly' || /^\d+(d|w|mo|y)$/i.test(s) || /^\d{4}-\d{2}-\d{2}$/.test(s)) {
        clean.push(s === 'weekly' ? 'weekly' : (/^\d{4}-/.test(s) ? normalizeYmdStrict_(s, 'checkin_date') : s.toLowerCase()));
      } else {
        throw makeError_('VALIDATION', 'Invalid check-in offset: ' + s);
      }
    } else if (item && typeof item === 'object' && item.date) {
      var entry = { date: normalizeYmdStrict_(item.date, 'checkin_date') };
      if (item.label) entry.label = String(item.label).trim().slice(0, 40);
      clean.push(entry);
    } else {
      throw makeError_('VALIDATION', 'Unsupported check-in offset entry');
    }
  }
  if (clean.length === 0) {
    throw makeError_('VALIDATION', 'At least one check-in is required');
  }
  return clean;
}

function computeOffsetDate_(eventDate, spec, prevDate) {
  if (!spec) return '';
  if (typeof spec === 'object' && spec.date) return String(spec.date).slice(0, 10);
  var s = String(spec).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (s === 'weekly') return addDaysYmd_(prevDate || eventDate, 7);
  var m = /^(\d+)(d|w|mo|y)$/i.exec(s);
  if (!m) return '';
  var n = Number(m[1]);
  var unit = m[2].toLowerCase();
  if (unit === 'd') return addDaysYmd_(eventDate, n);
  if (unit === 'w') return addDaysYmd_(eventDate, n * 7);
  if (unit === 'mo') return addMonthsYmd_(eventDate, n);
  if (unit === 'y') return addMonthsYmd_(eventDate, n * 12);
  return '';
}

function isPromiseOffsets_(kind, offsets) {
  if (String(kind) === 'promise') return true;
  return Array.isArray(offsets) && offsets.indexOf('weekly') !== -1;
}

/**
 * Computes date for a 1-based check-in number n.
 * Returns '' if n is past the end of a finite schedule.
 */
function checkinDateForN_(eventDate, kind, offsets, n, lastCompletedDate) {
  var idx = Number(n || 1);
  if (idx < 1) idx = 1;
  if (isPromiseOffsets_(kind, offsets)) {
    var firstSpec = offsets[0] && offsets[0] !== 'weekly' ? offsets[0] : '3d';
    var firstDate = computeOffsetDate_(eventDate, firstSpec, eventDate);
    if (idx === 1) return firstDate;
    if (lastCompletedDate) return addDaysYmd_(lastCompletedDate, 7);
    return addDaysYmd_(firstDate, 7 * (idx - 1));
  }
  if (idx > offsets.length) return '';
  return computeOffsetDate_(eventDate, offsets[idx - 1], eventDate);
}

/**
 * Returns full schedule preview for finite events, or next 4 dates for promise events.
 */
function expandLifeSchedule_(eventDate, kind, offsets) {
  var out = [];
  if (isPromiseOffsets_(kind, offsets)) {
    var d1 = checkinDateForN_(eventDate, kind, offsets, 1);
    out.push({ n: 1, date: d1, label: '+3d', spec: offsets[0] || '3d' });
    out.push({ n: 2, date: addDaysYmd_(d1, 7), label: 'weekly', spec: 'weekly' });
    return out;
  }
  for (var i = 0; i < offsets.length; i++) {
    var spec = offsets[i];
    var dt = computeOffsetDate_(eventDate, spec, eventDate);
    var lbl = typeof spec === 'object' ? (spec.label || dt) : String(spec);
    out.push({ n: i + 1, date: dt, label: lbl, spec: spec });
  }
  return out;
}

/**
 * Applies DF-5 (backdated event):
 * Past check-ins are skipped, except the latest one if it was due <= 14 days ago; that one fires today.
 */
function resolveInitialCheckin_(eventDate, kind, offsets, todayYmd) {
  if (isPromiseOffsets_(kind, offsets)) {
    var d1 = checkinDateForN_(eventDate, kind, offsets, 1);
    if (d1 >= todayYmd) return { checkin_n: 1, next_checkin_on: d1, status: 'active' };
    var daysPast = daysBetweenDates_(d1, todayYmd);
    if (daysPast <= LIFE_BACKDATE_GRACE_DAYS) {
      return { checkin_n: 1, next_checkin_on: todayYmd, status: 'active' };
    }
    // For older promise, fire next weekly check-in on today
    var weeksElapsed = Math.floor(daysPast / 7) + 1;
    return { checkin_n: weeksElapsed + 1, next_checkin_on: todayYmd, status: 'active' };
  }

  var sched = expandLifeSchedule_(eventDate, kind, offsets);
  var latestPast = null;
  var firstUpcoming = null;
  for (var i = 0; i < sched.length; i++) {
    var item = sched[i];
    if (!item.date) continue;
    if (item.date < todayYmd) {
      latestPast = item;
    } else if (!firstUpcoming) {
      firstUpcoming = item;
    }
  }
  if (latestPast && daysBetweenDates_(latestPast.date, todayYmd) <= LIFE_BACKDATE_GRACE_DAYS) {
    return { checkin_n: latestPast.n, next_checkin_on: todayYmd, status: 'active' };
  }
  if (firstUpcoming) {
    return { checkin_n: firstUpcoming.n, next_checkin_on: firstUpcoming.date, status: 'active' };
  }
  return { checkin_n: sched.length, next_checkin_on: '', status: 'done' };
}

function stripExclamationMarks_(text) {
  return String(text || '').replace(/!+/g, '.').replace(/\.\./g, '.').trim();
}

function formatOffsetHuman_(spec, kind) {
  if (!spec) return 'check-in';
  if (typeof spec === 'object') return spec.label || spec.date || 'check-in';
  var s = String(spec).trim().toLowerCase();
  if (s === 'weekly') return 'weekly follow-up';
  if (s === '12mo' && kind === 'baby') return 'first birthday';
  if (s === '12mo' && kind === 'wedding') return 'first anniversary';
  if (s === '12mo' && kind === 'loss') return '1-year mark';
  var m = /^(\d+)(d|w|mo|y)$/.exec(s);
  if (!m) return s;
  var n = Number(m[1]);
  var u = m[2];
  if (u === 'd') return n === 1 ? '1 day' : (n + ' days');
  if (u === 'w') return n === 1 ? '1 week' : (n + ' weeks');
  if (u === 'mo') return n === 1 ? '1 month' : (n + ' months');
  if (u === 'y') return n === 1 ? '1 year' : (n + ' years');
  return s;
}

function buildLifeEventReasonLine_(ev, contact, checkinN) {
  var first = String((contact && (contact.first_name || contact.name)) || '').trim().split(/\s+/)[0] || 'them';
  var label = String(ev.label || ev.kind || 'life event').trim();
  var offsets = [];
  try { offsets = JSON.parse(String(ev.checkin_offsets || '[]')); } catch (e) {}
  var n = Number(checkinN || ev.checkin_n || 1);
  var spec = isPromiseOffsets_(ev.kind, offsets) ? (n === 1 ? offsets[0] : 'weekly') : offsets[n - 1];
  var timePhrase = formatOffsetHuman_(spec, ev.kind);

  if (ev.kind === 'mission') {
    if (timePhrase === 'homecoming') return label + ' — homecoming time. Check in with ' + first + '?';
    return label + ' (' + timePhrase + ' out). Check in with ' + first + '?';
  }
  if (ev.kind === 'promise') {
    return 'Promise: ' + label + '. Follow up with ' + first + '?';
  }
  return label + ' (' + timePhrase + '). Check in with ' + first + '?';
}

var GENTLE_LOSS_TEMPLATES = [
  '{greet} been thinking about you since {subject}. No need to reply, just wanted you to know I care.',
  'Thinking of you today{comma_first}, especially with {subject}. Wishing you and your family peace and comfort.',
  '{greet} you\'ve been on my mind since {subject}. Just wanted to check in gently and let you know I\'m here.',
  'Just a quiet note to say I\'m thinking of you{comma_first} with {subject}. Hope you\'re feeling supported today.',
  '{greet} sending love to you and your family since {subject}. Always here if you want to talk or just sit.'
];

var GENTLE_ILLNESS_TEMPLATES = [
  '{greet} been thinking about you since {subject}. How are you holding up?',
  '{greet} just checking in on you since {subject}. No need to reply, just hoping today feels a little easier.',
  '{greet} you\'ve been on my mind with {subject}. Let me know if there\'s anything practical I can help with.',
  'Thinking of you today{comma_first} with {subject}. Wishing you steady strength and rest.',
  '{greet} wanted to check in on how you\'re doing with {subject}. Here whenever you feel up to talking.'
];

function safeFirstName_(contact) {
  var raw = String((contact && contact.first_name) || '').trim();
  if (!raw && contact && contact.name) {
    raw = String(contact.name).replace(/^EXAMPLE\s+/i, '').trim().split(/\s+/)[0] || '';
  }
  raw = raw.replace(/^EXAMPLE\s+/i, '').trim();
  // Reject blank, raw IDs (P-001, I2, C12), numbers, or placeholder braces
  if (!raw) return '';
  if (/^[A-Za-z]-?\d+$/.test(raw) || /^\d+$/.test(raw) || /[{}]/.test(raw)) return '';
  if (!/[A-Za-z]/.test(raw)) return '';
  return raw;
}

function cleanEventSubject_(label) {
  var s = String(label || '').replace(/^EXAMPLE\s+/i, '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  return s || 'everything going on';
}

function parseMissionLabel_(subject) {
  // Matches "Josh mission to Brazil" or "Josh left on his mission to Brazil" or "Sarah's mission to Peru"
  var m = /^(.+?)(?:'s)?\s+(?:left\s+on\s+(?:his|her|their)\s+)?mission\s+(?:to|in)\s+(.+)$/i.exec(subject);
  if (m) return { person: m[1].trim(), place: m[2].trim() };
  var m2 = /^(.+?)(?:'s)?\s+mission$/i.exec(subject);
  if (m2) return { person: m2[1].trim(), place: '' };
  return { person: '', place: '' };
}

function normalizeSubjectPhrase_(subject, kind) {
  var s = cleanEventSubject_(subject);
  if (kind === 'loss' || kind === 'illness') {
    if (/^(the|his|her|their|your|my|a|an)\s+/i.test(s)) return s.charAt(0).toLowerCase() + s.slice(1);
    if (/^(passing|loss|surgery|hospital|recovery|diagnosis|chemo|treatment)/i.test(s)) return 'the ' + s.charAt(0).toLowerCase() + s.slice(1);
  }
  return s;
}

function buildLifeEventDraft_(ev, contact, channel, checkinN) {
  var first = safeFirstName_(contact);
  var greetHey = first ? ('Hey ' + first + ',') : 'Hey there,';
  var greetHi = first ? ('Hi ' + first + ',') : 'Hi,';
  var commaFirst = first ? (', ' + first) : '';
  var rawLabel = cleanEventSubject_(ev.label || '');
  var kind = String(ev.kind || 'custom').toLowerCase();
  var tone = String(ev.tone || (isGentleLifeKind_(kind) ? 'gentle' : 'normal')).toLowerCase();
  var n = Number(checkinN || ev.checkin_n || 1);
  var seed = (String(ev.event_id || '').charCodeAt(2) || 0) + n;

  var text = '';
  var subject = 'Thinking of you';

  if (tone === 'gentle' || kind === 'loss' || kind === 'illness') {
    var pool = kind === 'loss' ? GENTLE_LOSS_TEMPLATES : GENTLE_ILLNESS_TEMPLATES;
    var tpl = pool[Math.abs(seed) % pool.length];
    var subjPhrase = normalizeSubjectPhrase_(rawLabel, kind);
    text = tpl
      .replace(/\{greet\}/g, greetHi)
      .replace(/\{comma_first\}/g, commaFirst)
      .replace(/\{subject\}/g, subjPhrase);
    text = stripExclamationMarks_(text);
    subject = 'Thinking of you';
  } else if (kind === 'mission') {
    var offsets = [];
    try { offsets = JSON.parse(String(ev.checkin_offsets || '[]')); } catch (e) {}
    var spec = offsets[n - 1];
    var span = formatOffsetHuman_(spec, kind);
    var parsed = parseMissionLabel_(rawLabel);
    if (span === 'homecoming') {
      if (parsed.person && parsed.place) {
        text = greetHey + ' can\'t believe it\'s homecoming time for ' + parsed.person + ' from ' + parsed.place + '. How\'s the family doing?';
      } else if (parsed.person) {
        text = greetHey + ' can\'t believe it\'s homecoming time for ' + parsed.person + '. How\'s the family doing?';
      } else {
        text = greetHey + ' can\'t believe it\'s homecoming time already. How\'s everything going?';
      }
    } else if (parsed.person && parsed.place) {
      text = greetHey + ' can\'t believe it\'s been ' + span + ' since ' + parsed.person + ' left for ' + parsed.place + '. How\'s it going out there?';
    } else if (parsed.person) {
      text = greetHey + ' can\'t believe it\'s been ' + span + ' since ' + parsed.person + ' left on the mission. How\'s it going?';
    } else {
      text = greetHey + ' can\'t believe it\'s been ' + span + ' already with ' + rawLabel + '. How\'s it going?';
    }
    subject = 'Checking in';
  } else if (kind === 'baby') {
    var bOffsets = [];
    try { bOffsets = JSON.parse(String(ev.checkin_offsets || '[]')); } catch (e) {}
    var bSpan = formatOffsetHuman_(bOffsets[n - 1], kind);
    text = bSpan === 'first birthday'
      ? (greetHey + ' can\'t believe it\'s already the first birthday (' + rawLabel + '). How\'s the little one doing?')
      : (greetHey + ' been thinking about you guys since ' + rawLabel + '. How\'s the little one doing?');
    subject = 'Checking in on the family';
  } else if (kind === 'job') {
    text = greetHey + ' how\'s ' + rawLabel + ' going so far? Hope you\'re loving it.';
    subject = 'How\'s the new role going?';
  } else if (kind === 'move') {
    text = greetHey + ' how are you settling in since ' + rawLabel + '? Hope it\'s starting to feel like home.';
    subject = 'Checking in on the move';
  } else if (kind === 'wedding') {
    text = greetHey + ' thinking of you guys since ' + rawLabel + '. How\'s married life been?';
    subject = 'Checking in';
  } else if (kind === 'promise') {
    text = greetHey + ' just following up on ' + rawLabel + '.';
    subject = 'Following up';
  } else {
    text = greetHey + ' been thinking of you with ' + rawLabel + '. How have things been?';
    subject = 'Checking in';
  }

  text = text.replace(/[{}]/g, '').replace(/\s{2,}/g, ' ').trim();
  if (tone === 'gentle') {
    text = stripExclamationMarks_(text);
    subject = stripExclamationMarks_(subject);
  }
  return { text: text, subject: channel === 'Gmail' ? subject : '' };
}

function readLifeEventsSafe_(ss) {
  if (!ss.getSheetByName('LifeEvents')) return [];
  return readTable_(ss, 'LifeEvents', 0);
}

function findLifeEventById_(ss, eventId) {
  if (!eventId) throw makeError_('VALIDATION', 'event_id is required');
  var rows = readLifeEventsSafe_(ss);
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].event_id) === String(eventId)) return rows[i];
  }
  throw makeError_('NOT_FOUND', 'Life event not found: ' + eventId);
}

function formatLifeEventPublic_(ev) {
  var offsets = [];
  try { offsets = JSON.parse(String(ev.checkin_offsets || '[]')); } catch (e) {}
  return {
    event_id: String(ev.event_id),
    contact_id: String(ev.contact_id),
    kind: String(ev.kind),
    label: String(ev.label),
    event_date: String(ev.event_date),
    checkin_offsets: offsets,
    schedule: expandLifeSchedule_(String(ev.event_date), String(ev.kind), offsets),
    next_checkin_on: String(ev.next_checkin_on || ''),
    checkin_n: Number(ev.checkin_n || 1),
    status: String(ev.status || 'active'),
    source_note_id: String(ev.source_note_id || ''),
    tone: String(ev.tone || (isGentleLifeKind_(ev.kind) ? 'gentle' : 'normal')),
    created_at: String(ev.created_at || ''),
    updated_at: String(ev.updated_at || '')
  };
}

function readActiveLifeEventsForContact_(ss, contactId) {
  var rows = readLifeEventsSafe_(ss);
  var out = [];
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].contact_id) === String(contactId) && String(rows[i].status) === 'active') {
      out.push(formatLifeEventPublic_(rows[i]));
    }
  }
  out.sort(function(a, b) {
    return String(a.next_checkin_on || '9999-99-99').localeCompare(String(b.next_checkin_on || '9999-99-99'));
  });
  return out;
}

function handleLifeList_(ss, req) {
  var r = req || {};
  var rows = readLifeEventsSafe_(ss);
  var out = [];
  var includeClosed = Boolean(r.include_closed);
  for (var i = 0; i < rows.length; i++) {
    var ev = rows[i];
    if (r.contact_id && String(ev.contact_id) !== String(r.contact_id)) continue;
    if (!includeClosed && String(ev.status) !== 'active') continue;
    out.push(formatLifeEventPublic_(ev));
  }
  out.sort(function(a, b) {
    return String(a.next_checkin_on || '9999-99-99').localeCompare(String(b.next_checkin_on || '9999-99-99'));
  });
  return { events: out };
}

function handleLifeSave_(ss, actor, req) {
  var r = req || {};
  var now = r.override_date ? parseIsoDate_(r.override_date) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);

  var kind = normalizeLifeKind_(r.kind);
  var label = String(r.label || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!label) throw makeError_('VALIDATION', 'label is required');
  if (label.length > LIFE_LABEL_MAX) label = label.slice(0, LIFE_LABEL_MAX).trim();

  var eventDate = normalizeYmdStrict_(r.event_date || todayYmd, 'event_date');
  var offsets = parseOffsetsInput_(r.checkin_offsets, kind, eventDate, {
    missionary_type: r.missionary_type,
    homecoming_date: r.homecoming_date
  });
  var tone = r.tone ? (String(r.tone).toLowerCase() === 'gentle' ? 'gentle' : 'normal') : (isGentleLifeKind_(kind) ? 'gentle' : 'normal');
  var sh = getTab_(ss, 'LifeEvents');

  // Edit existing event
  if (r.event_id) {
    var existing = findLifeEventById_(ss, r.event_id);
    var curN = Math.max(1, Number(existing.checkin_n || 1));
    var nextDate = checkinDateForN_(eventDate, kind, offsets, curN);
    var newStatus = existing.status === 'active' ? (nextDate ? 'active' : 'done') : existing.status;

    var updated = {
      event_id: existing.event_id,
      contact_id: existing.contact_id,
      kind: kind,
      label: label,
      event_date: eventDate,
      checkin_offsets: JSON.stringify(offsets),
      next_checkin_on: newStatus === 'active' ? nextDate : '',
      checkin_n: curN,
      status: newStatus,
      source_note_id: existing.source_note_id || '',
      created_at: existing.created_at || nowIso,
      updated_at: nowIso,
      tone: tone,
      source_suggestion_id: existing.source_suggestion_id || ''
    };
    sh.getRange(existing._row, 1, 1, CRM_TABS.LifeEvents.length).setValues([rowToArray_('LifeEvents', updated)]);
    writeAudit_(ss, actor, 'life.save', r.request_id || '', 'life_event', existing.event_id, {
      kind: existing.kind, label: existing.label, next_checkin_on: existing.next_checkin_on
    }, {
      kind: kind, label: label, next_checkin_on: updated.next_checkin_on, status: newStatus
    }, 'ok');
    return { event: formatLifeEventPublic_(updated), created: false };
  }

  // Create new event
  if (!r.contact_id) throw makeError_('VALIDATION', 'contact_id is required');
  var contacts = readTable_(ss, 'Contacts', 0);
  var contact = null;
  for (var i = 0; i < contacts.length; i++) {
    if (String(contacts[i].contact_id) === String(r.contact_id)) { contact = contacts[i]; break; }
  }
  if (!contact) throw makeError_('NOT_FOUND', 'Contact not found: ' + r.contact_id);

  var init = resolveInitialCheckin_(eventDate, kind, offsets, todayYmd);
  var eventId = genEventId_();
  var rec = {
    event_id: eventId,
    contact_id: String(contact.contact_id),
    kind: kind,
    label: label,
    event_date: eventDate,
    checkin_offsets: JSON.stringify(offsets),
    next_checkin_on: init.next_checkin_on,
    checkin_n: init.checkin_n,
    status: init.status,
    source_note_id: String(r.source_note_id || '').trim(),
    created_at: nowIso,
    updated_at: nowIso,
    tone: tone,
    source_suggestion_id: String(r.suggestion_id || '').trim()
  };
  appendRowsSafe_(sh, [rowToArray_('LifeEvents', rec)], 1, 0);

  if (rec.source_suggestion_id) {
    try {
      var sugRow = findSuggestionRow_(ss, rec.source_suggestion_id);
      if (String(sugRow.status || 'pending') === 'pending') {
        var sugSh = getTab_(ss, 'NoteSuggestions');
        sugSh.getRange(sugRow._row, 7).setValue('accepted');
        sugSh.getRange(sugRow._row, 9).setValue(nowIso);
      }
    } catch (e) {}
  }

  writeAudit_(ss, actor, 'life.save', r.request_id || '', 'life_event', eventId, null, {
    contact_id: rec.contact_id, kind: kind, label: label, next_checkin_on: rec.next_checkin_on, checkin_n: rec.checkin_n, status: rec.status
  }, 'ok');
  return { event: formatLifeEventPublic_(rec), created: true };
}

/**
 * Advances a LifeEvents row by 1 check-in (used by life.done, queue.mark_sent, and DF-7 queue.dismiss).
 * Returns before/after snapshot for Audit + Undo.
 */
function advanceLifeEventCheckin_(ss, eventId, todayYmd, nowIso) {
  var ev = findLifeEventById_(ss, eventId);
  var before = {
    event_id: ev.event_id,
    checkin_n: Number(ev.checkin_n || 1),
    next_checkin_on: String(ev.next_checkin_on || ''),
    event_status: String(ev.status || 'active')
  };
  if (ev.status !== 'active') {
    return { before: before, after: before, event: formatLifeEventPublic_(ev) };
  }

  var offsets = [];
  try { offsets = JSON.parse(String(ev.checkin_offsets || '[]')); } catch (e) {}
  var nextN = before.checkin_n + 1;
  var nextDate = checkinDateForN_(String(ev.event_date), String(ev.kind), offsets, nextN, todayYmd);
  var nextStatus = nextDate ? 'active' : 'done';

  var sh = getTab_(ss, 'LifeEvents');
  sh.getRange(ev._row, 7, 1, 3).setValues([[nextDate, nextN, nextStatus]]);
  sh.getRange(ev._row, 12).setValue(nowIso);

  ev.next_checkin_on = nextDate;
  ev.checkin_n = nextN;
  ev.status = nextStatus;
  ev.updated_at = nowIso;

  var after = {
    event_id: ev.event_id,
    checkin_n: nextN,
    next_checkin_on: nextDate,
    event_status: nextStatus
  };
  return { before: before, after: after, event: formatLifeEventPublic_(ev) };
}

function handleLifeDone_(ss, actor, req) {
  var r = req || {};
  var now = r.override_date ? parseIsoDate_(r.override_date) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);

  var q = null;
  var eventId = String(r.event_id || '').trim();
  if (r.queue_id) {
    q = findQueueRow_(ss, r.queue_id);
    if (String(q.trigger_type) !== 'life_event') {
      throw makeError_('VALIDATION', 'Queue item is not a life_event row: ' + q.queue_id);
    }
    if (!eventId) eventId = String(q.event_id || '');
  }
  if (!eventId) throw makeError_('VALIDATION', 'queue_id or event_id is required');

  var qSh = getTab_(ss, 'DraftQueue');
  if (!q) {
    var qRows = readTable_(ss, 'DraftQueue', 0);
    for (var i = 0; i < qRows.length; i++) {
      if (String(qRows[i].event_id) === eventId && isQueueRowOpenForToday_(qRows[i], todayYmd)) {
        q = qRows[i];
        break;
      }
    }
  }

  var prevQueueStatus = q ? q.status : '';
  if (q) {
    qSh.getRange(q._row, 11, 1, 2).setValues([['sent', '']]);
    qSh.getRange(q._row, 14, 1, 2).setValues([[nowIso, 'life_done']]);
  }

  var adv = advanceLifeEventCheckin_(ss, eventId, todayYmd, nowIso);
  // Done does NOT log a touch (Design §4.3)
  var entity = q ? 'queue' : 'life_event';
  var entityId = q ? q.queue_id : eventId;
  writeAudit_(ss, actor, 'life.done', r.request_id || '', entity, entityId, {
    status: prevQueueStatus,
    event_id: eventId,
    checkin_n: adv.before.checkin_n,
    next_checkin_on: adv.before.next_checkin_on,
    event_status: adv.before.event_status
  }, {
    status: q ? 'sent' : adv.after.event_status,
    closed_reason: q ? 'life_done' : '',
    event_id: eventId,
    checkin_n: adv.after.checkin_n,
    next_checkin_on: adv.after.next_checkin_on,
    event_status: adv.after.event_status
  }, 'ok');

  return {
    queue_id: q ? q.queue_id : '',
    event: adv.event,
    status: q ? 'sent' : adv.after.event_status
  };
}

function handleLifeSnooze_(ss, actor, req) {
  var r = req || {};
  var q = findQueueRow_(ss, r.queue_id);
  if (String(q.trigger_type) !== 'life_event') {
    throw makeError_('VALIDATION', 'Queue item is not a life_event row: ' + q.queue_id);
  }
  var now = r.override_date ? parseIsoDate_(r.override_date) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var nowIso = formatIsoMt_(now);
  var period = String(r.period || '1w');
  var until = period === '1m' ? addMonthsYmd_(todayYmd, 1) : addDaysYmd_(todayYmd, 7);

  // Snooze only the queue row; checkin_n, LifeEvents, and Contacts.snoozed_until stay unchanged (AC-L2)
  var qSh = getTab_(ss, 'DraftQueue');
  qSh.getRange(q._row, 11, 1, 2).setValues([['snoozed', until]]);
  qSh.getRange(q._row, 14).setValue(nowIso);

  writeAudit_(ss, actor, 'life.snooze', r.request_id || '', 'queue', q.queue_id, { status: q.status, snoozed_until: q.snoozed_until || '' }, { status: 'snoozed', snoozed_until: until }, 'ok');
  return { queue_id: q.queue_id, event_id: q.event_id || '', status: 'snoozed', snoozed_until: until };
}

function handleLifeEnd_(ss, actor, req) {
  var r = req || {};
  var now = r.override_date ? parseIsoDate_(r.override_date) : nowDate_();
  var nowIso = formatIsoMt_(now);

  var eventId = String(r.event_id || '').trim();
  if (!eventId && r.queue_id) {
    var qLookup = findQueueRow_(ss, r.queue_id);
    eventId = String(qLookup.event_id || '');
  }
  var ev = findLifeEventById_(ss, eventId);
  var before = {
    event_id: ev.event_id,
    checkin_n: Number(ev.checkin_n || 1),
    next_checkin_on: String(ev.next_checkin_on || ''),
    event_status: String(ev.status || 'active')
  };

  var sh = getTab_(ss, 'LifeEvents');
  sh.getRange(ev._row, 7).setValue('');
  sh.getRange(ev._row, 9).setValue('ended');
  sh.getRange(ev._row, 12).setValue(nowIso);

  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var closedQueueId = '';
  var prevQStatus = '';
  for (var i = 0; i < qRows.length; i++) {
    var q = qRows[i];
    if (String(q.event_id) !== String(ev.event_id)) continue;
    if (q.status === 'pending' || q.status === 'opened' || q.status === 'snoozed') {
      prevQStatus = q.status;
      closedQueueId = q.queue_id;
      qSh.getRange(q._row, 11, 1, 2).setValues([['dismissed', '']]);
      qSh.getRange(q._row, 14, 1, 2).setValues([[nowIso, 'life_ended']]);
    }
  }

  var entity = closedQueueId ? 'queue' : 'life_event';
  var entityId = closedQueueId || ev.event_id;
  writeAudit_(ss, actor, 'life.end', r.request_id || '', entity, entityId, {
    status: prevQStatus,
    event_id: ev.event_id,
    checkin_n: before.checkin_n,
    next_checkin_on: before.next_checkin_on,
    event_status: before.event_status
  }, {
    status: closedQueueId ? 'dismissed' : 'ended',
    closed_reason: closedQueueId ? 'life_ended' : '',
    event_id: ev.event_id,
    event_status: 'ended'
  }, 'ok');

  return { event_id: ev.event_id, status: 'ended', closed_queue_id: closedQueueId };
}

/**
 * Daily queue builder helper for LifeEvents (Design §4.3).
 * Runs AFTER birthday/holiday tier and BEFORE overdue.
 */
function buildLifeEventQueueRows_(ss, todayYmd, nowIso, contactsById, existingKeys, qRows, birthdayTierByCid) {
  var events = readLifeEventsSafe_(ss);
  var dueEvents = [];
  for (var i = 0; i < events.length; i++) {
    var ev = events[i];
    if (String(ev.status) !== 'active') continue;
    var nextOn = String(ev.next_checkin_on || '').trim();
    if (!nextOn || nextOn > todayYmd) continue;
    var c = contactsById[String(ev.contact_id)];
    if (!c || toBool_(c.archived) || toBool_(c.muted)) continue;
    dueEvents.push(ev);
  }
  // Older due date goes first if two events are due for the same contact
  dueEvents.sort(function(a, b) {
    var d = String(a.next_checkin_on).localeCompare(String(b.next_checkin_on));
    if (d !== 0) return d;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });

  var openLifeByCid = {};
  var openOverdueByCid = {};
  for (var qi = 0; qi < qRows.length; qi++) {
    var q = qRows[qi];
    if (!isQueueRowOpenForToday_(q, todayYmd)) continue;
    var cid = String(q.contact_id);
    if (q.trigger_type === 'life_event') openLifeByCid[cid] = q;
    else if (q.trigger_type === 'overdue') openOverdueByCid[cid] = q;
    else if (outreachPriorityRank_(q.trigger_type) === 1) birthdayTierByCid[cid] = true;
  }

  var qSh = getTab_(ss, 'DraftQueue');
  var toAppend = [];
  var createdCount = 0;

  for (var ei = 0; ei < dueEvents.length; ei++) {
    var ev = dueEvents[ei];
    var cidStr = String(ev.contact_id);
    var n = Math.max(1, Number(ev.checkin_n || 1));
    var triggerKey = 'life:' + ev.event_id + ':' + n;

    // Each check-in fires once (any status)
    if (existingKeys[triggerKey]) continue;
    // Defer if contact has a birthday-tier card today (DF-4, AC-L4)
    if (birthdayTierByCid[cidStr]) continue;
    // One open life card per contact
    if (openLifeByCid[cidStr]) continue;

    // If contact has an open overdue card: replace only if pending & not manual; otherwise defer
    var openOv = openOverdueByCid[cidStr];
    if (openOv) {
      if (openOv.status === 'pending' && String(openOv.draft_source || '') !== 'manual') {
        qSh.getRange(openOv._row, 11).setValue('superseded');
        qSh.getRange(openOv._row, 14, 1, 2).setValues([[nowIso, 'superseded']]);
        openOv.status = 'superseded';
        delete openOverdueByCid[cidStr];
      } else {
        continue;
      }
    }

    var contact = contactsById[cidStr];
    var channel = resolveContactChannel_(contact);
    if (!channel) continue;
    var draft = buildLifeEventDraft_(ev, contact, channel, n);

    toAppend.push(rowToArray_('DraftQueue', {
      queue_id: genQueueId_(),
      contact_id: cidStr,
      trigger_type: 'life_event',
      trigger_key: triggerKey,
      due_date: todayYmd,
      channel: channel,
      draft_text: draft.text,
      draft_subject: draft.subject,
      draft_source: 'template',
      gmail_draft_id: '',
      status: 'pending',
      snoozed_until: '',
      created_at: nowIso,
      updated_at: nowIso,
      closed_reason: '',
      nudge_id: '',
      event_id: ev.event_id
    }));
    existingKeys[triggerKey] = true;
    openLifeByCid[cidStr] = true;
    createdCount++;
  }

  return { rows: toAppend, count: createdCount, openLifeByCid: openLifeByCid };
}


/**
 * Phase C: draftbot-only endpoint (DRAFT_KEY) returning active contacts with recent notes
 * (ContactNotes + ContactNotesArchive, last 3 days) or RecentContext (5 snippets + email subjects),
 * tags, spouse/kids, active life events, and existing life suggestion dedupe keys.
 * Privacy: NEVER returns phone numbers or email addresses.
 */
function handleLifeExtractPull_(ss, req) {
  var r = req || {};
  var now = r.override_date ? parseIsoDate_(r.override_date) : nowDate_();
  var todayYmd = formatDateMt_(now);
  var cutoffYmd = addDaysYmd_(todayYmd, -3);

  ensureNotesSchema_(ss);
  ensureV5Schema_(ss);

  var contacts = readTable_(ss, 'Contacts', 0);
  var contextMap = getRecentContextByContactMap_(ss);

  // Read notes from BOTH ContactNotes and ContactNotesArchive within last 3 days
  var recentNotesByCid = {};
  var activeNotes = readTable_(ss, 'ContactNotes', 0);
  var archivedNotes = ss.getSheetByName('ContactNotesArchive') ? readTable_(ss, 'ContactNotesArchive', 0) : [];

  function collectRecentNote(n, isArchived) {
    var cid = String(n.contact_id || '');
    if (!cid || !String(n.note_text || '').trim()) return;
    var notedOn = String(n.noted_on || '').slice(0, 10);
    var createdOn = String(n.created_at || '').slice(0, 10);
    if ((notedOn && notedOn >= cutoffYmd) || (createdOn && createdOn >= cutoffYmd)) {
      if (!recentNotesByCid[cid]) recentNotesByCid[cid] = [];
      recentNotesByCid[cid].push({
        note_id: String(n.note_id || ''),
        noted_on: notedOn,
        note_text: String(n.note_text || ''),
        created_at: String(n.created_at || ''),
        archived: Boolean(isArchived)
      });
    }
  }
  for (var i = 0; i < activeNotes.length; i++) collectRecentNote(activeNotes[i], false);
  for (var a = 0; a < archivedNotes.length; a++) collectRecentNote(archivedNotes[a], true);

  // Active life events per contact
  var allLife = readLifeEventsSafe_(ss);
  var activeLifeByCid = {};
  for (var li = 0; li < allLife.length; li++) {
    var ev = allLife[li];
    if (String(ev.status) !== 'active') continue;
    var lcid = String(ev.contact_id);
    if (!activeLifeByCid[lcid]) activeLifeByCid[lcid] = [];
    activeLifeByCid[lcid].push({
      event_id: String(ev.event_id),
      kind: String(ev.kind),
      label: String(ev.label),
      event_date: String(ev.event_date),
      next_checkin_on: String(ev.next_checkin_on || '')
    });
  }

  // Existing life_event suggestion dedupe keys across ALL statuses + today's count
  var allSugs = readTable_(ss, 'NoteSuggestions', 0);
  var sugKeysByCid = {};
  var todayLifeSugCount = 0;
  for (var si = 0; si < allSugs.length; si++) {
    var sg = allSugs[si];
    if (String(sg.field_hint) !== 'life_event') continue;
    var scid = String(sg.contact_id || '');
    if (sg.dedupe_key) {
      if (!sugKeysByCid[scid]) sugKeysByCid[scid] = [];
      sugKeysByCid[scid].push(String(sg.dedupe_key));
    }
    if (String(sg.created_at || '').slice(0, 10) === todayYmd) {
      todayLifeSugCount++;
    }
  }

  var items = [];
  for (var ci = 0; ci < contacts.length; ci++) {
    var c = contacts[ci];
    if (toBool_(c.archived) || toBool_(c.muted)) continue;
    var cid = String(c.contact_id);
    var rNotes = recentNotesByCid[cid] || [];
    var rCtx = contextMap[cid] || [];
    if (rNotes.length === 0 && rCtx.length === 0) continue;

    var remember = publicContactRemember_(c);
    // Privacy: strictly NO phone_raw, phone_e164, alt_phones_e164, email, alt_emails
    items.push({
      contact_id: cid,
      name: String(c.name || ''),
      first_name: safeFirstName_(c),
      tier: String(c.tier || ''),
      spouse_name: remember.spouse_name,
      kids: remember.kids,
      spouse_kids: remember.spouse_kids,
      how_we_know: remember.how_we_know,
      tags: remember.tags,
      recent_notes: rNotes,
      recent_context: rCtx,
      active_life_events: activeLifeByCid[cid] || [],
      existing_life_suggestion_keys: sugKeysByCid[cid] || []
    });
  }

  return {
    today_ymd: todayYmd,
    cutoff_ymd: cutoffYmd,
    daily_cap: 5,
    used_today: todayLifeSugCount,
    remaining_today: Math.max(0, 5 - todayLifeSugCount),
    contacts: items
  };
}
