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
  var first = safeCheckinName_(contact);
  var label = String(ev.label || ev.kind || 'life event').replace(/[{}]/g, '').trim();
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
  '{greet} I\'ve been thinking about you and your family. How are you holding up?',
  '{greet} you and your family have been on my mind. No need to reply, just wanted you to know I care.',
  '{greet} just wanted to check in gently and let you know I\'m here for you and your family.',
  'Thinking of you and your family today{comma_first}. Wishing you peace and comfort.',
  '{greet} sending love to you and your family. I\'m always here if you want to talk or just sit.'
];

var GENTLE_ILLNESS_TEMPLATES = [
  '{greet} been thinking about you. How are you feeling after {subject}?',
  '{greet} just checking in on you. No need to reply, just hoping today feels a little easier.',
  '{greet} you\'ve been on my mind. Let me know if there\'s anything practical I can help with.',
  'Thinking of you today{comma_first}. Wishing you steady strength and rest.',
  '{greet} wanted to check in and see how you\'re doing. Here whenever you feel up to talking.'
];

function isUnsafeNameToken_(tok) {
  var t = String(tok || '').trim();
  if (!t) return true;
  if (/[{}<>]/.test(t)) return true;
  if (/^example$/i.test(t)) return true;
  if (/^(first_?name|last_?name|name|null|undefined|unknown|none|n\/a)$/i.test(t)) return true;
  if (/\d/.test(t)) return true;
  if (t.replace(/[^A-Za-z]/g, '').length < 2) return true;
  if (!/[A-Za-z]/.test(t)) return true;
  return false;
}

function safeFirstName_(contact) {
  var raw = String((contact && contact.first_name) || '').trim();
  if (!raw && contact && contact.name) {
    raw = String(contact.name).trim().split(/\s+/).filter(function(w) { return !/^example$/i.test(w); })[0] || '';
  }
  raw = raw.replace(/^EXAMPLE\s+/i, '').trim().split(/\s+/)[0] || '';
  if (isUnsafeNameToken_(raw)) return '';
  return raw;
}

/**
 * CRM-QA-v5-04: name for the reason line. Safe first name, else a safe display-name
 * first word, else 'them'. Never an ID, placeholder, braces, or EXAMPLE.
 */
function safeCheckinName_(contact) {
  var first = safeFirstName_(contact);
  if (first) return first;
  var words = String((contact && contact.name) || '').trim().split(/\s+/);
  for (var i = 0; i < words.length; i++) {
    if (/^example$/i.test(words[i])) continue;
    if (!isUnsafeNameToken_(words[i])) return words[i];
    break;
  }
  return 'them';
}

function cleanEventSubject_(label) {
  var s = String(label || '').replace(/^EXAMPLE\s+/i, '').replace(/\{[^}]*\}/g, '').replace(/[{}]/g, '');
  s = s.replace(/\bP-\d+\b/g, '').replace(/\s+/g, ' ').replace(/\s+([.,?!])/g, '$1').trim();
  s = s.replace(/[.!?,;:]+$/, '').trim();
  return s;
}

function parseMissionLabel_(subject) {
  // Matches "Josh mission to Brazil" or "Josh left on his mission to Brazil" or "Sarah's mission to Peru"
  var m = /^(.+?)(?:'s)?\s+(?:left\s+on\s+(?:his|her|their)\s+)?mission\s+(?:to|in)\s+(.+)$/i.exec(subject);
  if (m) return { person: m[1].trim(), place: m[2].trim() };
  var m2 = /^(.+?)(?:'s)?\s+mission$/i.exec(subject);
  if (m2) return { person: m2[1].trim(), place: '' };
  return { person: '', place: '' };
}

function lowerFirstUnlessName_(s) {
  // Keep capitalization for likely proper nouns is not needed mid-sentence for event labels;
  // lowercase the first letter unless the word is "I".
  if (!s) return s;
  if (/^I(\b|')/.test(s)) return s;
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/** "new job at Wasatch Tech" -> "the new job at Wasatch Tech"; keeps an existing article. */
function withTheArticle_(label) {
  var s = cleanEventSubject_(label);
  if (!s) return '';
  var m = /^(the|a|an)\s+(.*)$/i.exec(s);
  if (m) return 'the ' + m[2];
  if (/^(my|your|our|his|her|their)\s+/i.test(s)) return lowerFirstUnlessName_(s);
  return 'the ' + lowerFirstUnlessName_(s);
}

var PROMISE_VERBS_ = /^(?:to\s+)?(?:send|sending|bring|bringing|give|giving|call|calling|email|text|mail|lend|loan|share|drop\s+off|drop\s+by|get|buy|pick\s+up|return|deliver|pass\s+along|forward|show|tell|introduce|invite|help(?:\s+with)?|follow\s+up(?:\s+(?:on|about|with))?|check\s+in(?:\s+(?:on|about|with))?|remind)\b\s*(.*)$/i;

/** Promise label -> the thing itself: "send the book" -> "the book". */
function promiseThing_(label) {
  var s = cleanEventSubject_(label);
  s = s.replace(/^(?:i\s+)?(?:promised|promise)\s+(?:to\s+)?/i, '').trim();
  var m = PROMISE_VERBS_.exec(s);
  if (m) {
    s = String(m[1] || '').trim();
    s = s.replace(/^(?:you|him|her|them)\s+/i, '').trim();
  }
  if (/^(?:him|her|them|you|me|us|it)$/i.test(s)) s = '';
  if (!s) return '';
  if (/^(the|a|an|my|your|our|that|this)\s+/i.test(s)) return lowerFirstUnlessName_(s);
  return 'the ' + lowerFirstUnlessName_(s);
}

/** Custom label as a noun phrase: "new calling" -> "your new calling". */
function customTopic_(label) {
  var s = cleanEventSubject_(label);
  if (!s) return '';
  if (PROMISE_VERBS_.test(s) && !/^new\b/i.test(s)) return '';
  if (/^(the|a|an|my|your|our)\s+/i.test(s)) return lowerFirstUnlessName_(s).replace(/^a\s+/i, 'the ');
  if (/^new\b/i.test(s)) return 'your ' + lowerFirstUnlessName_(s);
  return 'the ' + lowerFirstUnlessName_(s);
}

function illnessSubject_(label) {
  var s = cleanEventSubject_(label);
  if (!s) return '';
  s = s.replace(/^(?:his|her|their)\s+/i, 'your ');
  if (/^(the|a|an|your|my)\s+/i.test(s)) return lowerFirstUnlessName_(s).replace(/^a\s+/i, 'the ');
  return 'the ' + lowerFirstUnlessName_(s);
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
    // Loss never echoes the label (it can carry third-person pronouns like "his father").
    var ill = illnessSubject_(rawLabel);
    var subjPhrase = ill || 'everything';
    if (kind !== 'loss' && !ill) tpl = '{greet} been thinking about you. How are you feeling?';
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
      text = greetHey + ' can\'t believe it\'s been ' + span + ' already' + (rawLabel ? ' with ' + rawLabel : '') + '. How\'s it going?';
    }
    subject = 'Checking in';
  } else if (kind === 'baby') {
    var bOffsets = [];
    try { bOffsets = JSON.parse(String(ev.checkin_offsets || '[]')); } catch (e) {}
    var bSpan = formatOffsetHuman_(bOffsets[n - 1], kind);
    text = bSpan === 'first birthday'
      ? (greetHey + ' can\'t believe it\'s already the first birthday. How\'s the little one doing?')
      : (greetHey + ' how are you and the baby doing?');
    subject = 'Checking in on the family';
  } else if (kind === 'job') {
    var jobPhrase = withTheArticle_(rawLabel);
    text = jobPhrase
      ? (greetHey + ' how\'s ' + jobPhrase + ' going? Hope you\'re loving it.')
      : (greetHey + ' how\'s the new job going? Hope you\'re loving it.');
    subject = 'How\'s the new job going?';
  } else if (kind === 'move') {
    var mv = /^(?:the\s+|a\s+)?(?:move|moved|moving)\s+to\s+(.+)$/i.exec(rawLabel);
    if (mv) {
      text = greetHey + ' how\'s the move to ' + mv[1].trim() + ' treating you? Hope it\'s starting to feel like home.';
    } else {
      text = greetHey + ' how are you settling in? Hope it\'s starting to feel like home.';
    }
    subject = 'Checking in on the move';
  } else if (kind === 'wedding') {
    text = greetHey + ' how\'s married life treating you?';
    subject = 'Checking in';
  } else if (kind === 'promise') {
    var thing = promiseThing_(rawLabel);
    text = thing
      ? (greetHey + ' I didn\'t forget about ' + thing + '.')
      : (greetHey + ' I didn\'t forget about what I promised.');
    subject = 'Following up';
  } else {
    var topic = customTopic_(rawLabel);
    text = topic
      ? (greetHey + ' just thinking about you and wanted to check in on ' + topic + '. How\'s it going?')
      : (greetHey + ' just thinking about you and wanted to check in. How\'s it going?');
    subject = 'Checking in';
  }

  text = text.replace(/[{}]/g, '').replace(/\s+([,.?!])/g, '$1').replace(/\s{2,}/g, ' ').trim();
  if (tone === 'gentle' || kind === 'loss' || kind === 'illness') {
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

  // CRM-QA-v5-06: a suggestion_id must exist, belong to this contact, be a life_event suggestion, and be pending.
  var linkedSuggestion = null;
  var reqSuggestionId = String(r.suggestion_id || '').trim();
  if (reqSuggestionId) {
    linkedSuggestion = validateLifeSuggestionLink_(ss, reqSuggestionId, r.contact_id);
  }

  var kind = normalizeLifeKind_(r.kind);
  var label = String(r.label || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!label) throw makeError_('VALIDATION', 'label is required');
  if (label.length > LIFE_LABEL_MAX) label = label.slice(0, LIFE_LABEL_MAX).trim();

  var eventDate = normalizeYmdStrict_(r.event_date || todayYmd, 'event_date');
  // CRM-QA-v5-03: if the client sends no check-ins but links a suggestion that has them, use the suggestion's.
  var offsetsInput = r.checkin_offsets;
  if (linkedSuggestion && isEmptyOffsetsInput_(offsetsInput) && String(linkedSuggestion.checkin_offsets || '').trim() && String(linkedSuggestion.checkin_offsets).indexOf('NaN') === -1) {
    offsetsInput = String(linkedSuggestion.checkin_offsets);
  }
  var offsets = parseOffsetsInput_(offsetsInput, kind, eventDate, {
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
    source_suggestion_id: linkedSuggestion ? String(linkedSuggestion.suggestion_id) : ''
  };
  appendRowsSafe_(sh, [rowToArray_('LifeEvents', rec)], 1, 0);

  if (linkedSuggestion) {
    var sugSh = getTab_(ss, 'NoteSuggestions');
    sugSh.getRange(linkedSuggestion._row, 7).setValue('accepted');
    sugSh.getRange(linkedSuggestion._row, 9).setValue(nowIso);
  }

  writeAudit_(ss, actor, 'life.save', r.request_id || '', 'life_event', eventId, null, {
    contact_id: rec.contact_id, kind: kind, label: label, next_checkin_on: rec.next_checkin_on, checkin_n: rec.checkin_n, status: rec.status
  }, 'ok');
  return { event: formatLifeEventPublic_(rec), created: true, suggestion_linked: Boolean(linkedSuggestion) };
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
    items.push(redactLifeExtractContact_({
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
    }));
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


function isEmptyOffsetsInput_(raw) {
  if (raw === undefined || raw === null) return true;
  if (Array.isArray(raw)) return raw.length === 0;
  var s = String(raw).trim();
  if (!s || s === '[]') return true;
  return false;
}

/**
 * CRM-QA-v5-06 (Arwen): reject life.save when suggestion_id does not name a pending
 * life_event suggestion for the same contact. Throws before anything is written.
 */
function validateLifeSuggestionLink_(ss, suggestionId, contactId) {
  var rows = readTable_(ss, 'NoteSuggestions', 0);
  var sug = null;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].suggestion_id) === String(suggestionId)) { sug = rows[i]; break; }
  }
  if (!sug) {
    throw makeError_('VALIDATION', 'suggestion_mismatch: suggestion not found: ' + suggestionId);
  }
  if (String(sug.contact_id) !== String(contactId || '')) {
    throw makeError_('VALIDATION', 'suggestion_mismatch: suggestion belongs to a different contact');
  }
  if (String(sug.field_hint || '') !== 'life_event') {
    throw makeError_('VALIDATION', 'suggestion_mismatch: suggestion is not a life_event suggestion');
  }
  if (String(sug.status || 'pending') !== 'pending') {
    throw makeError_('VALIDATION', 'suggestion_mismatch: suggestion is already ' + sug.status);
  }
  return sug;
}

/**
 * CRM-QA-v5-05: redact emails and phone-like numbers from bot-facing free text.
 * Response-only; the Sheet is never modified.
 */
function redactContactDetails_(text) {
  var s = String(text == null ? '' : text);
  if (!s) return s;
  s = s.replace(/[A-Za-z0-9._%+'-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, '[email]');
  s = s.replace(/(^|[^\w\/.:@+-])(\+?\(?\d[\d\s().-]*\d\)?)(?![\w\/]|[.-]\d)/g, function(all, pre, cand, offset, str) {
    var digits = cand.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) return all;
    var core = cand.replace(/^\+/, '').trim();
    // Dates: 2026-12-24, 12/24/2026, 2026.12.24, and a date followed by a time (2026-12-24 19:44)
    if (/^\(?\d{4}[-.\/]\d{1,2}[-.\/]\d{1,2}/.test(cand)) return all;
    if (/^\d{1,2}[-.\/]\d{1,2}[-.\/]\d{2,4}$/.test(core)) return all;
    var before = str.slice(Math.max(0, offset + pre.length - 8), offset + pre.length);
    if (/(?:https?:|www\.)$/i.test(before) || /[\/=]$/.test(before)) return all;
    var plus = cand.charAt(0) === '+';
    var grouped = /^\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}$/.test(core) || /^\(\d{3}\)\s?\d{3}[\s.-]?\d{4}$/.test(core);
    var intl = plus && digits.length >= 8;
    var plain = /^\d{10,11}$/.test(core);
    if (!(grouped || intl || plain)) return all;
    var lead = '';
    var body = cand;
    // keep an opening paren that is not part of "(801)"
    if (body.charAt(0) === '(' && !/^\(\d{3}\)/.test(body)) { lead = '('; body = body.slice(1); }
    var tail = '';
    if (body.charAt(body.length - 1) === ')' && body.indexOf('(') === -1) { tail = ')'; body = body.slice(0, -1); }
    return pre + lead + '[phone]' + tail;
  });

  // CRM-QA-v5-05 follow-up: the pass above can swallow a phone together with neighboring
  // digits (e.g. "Mobile: 801.555.0123 1234") or miss a phone directly followed by x1234.
  // Find each separated US phone on its own and leave the neighboring text intact.
  var usRe = /(\+?1[ .-]?)?(?:\(\d{3}\)[ .-]?|\d{3}[ .-])\d{3}[ .-]\d{4}/g;
  var result = '';
  var last = 0;
  var m;
  while ((m = usRe.exec(s)) !== null) {
    var st = m.index;
    var en = st + m[0].length;
    var prev = st > 0 ? s.charAt(st - 1) : '';
    var prev2 = st > 1 ? s.charAt(st - 2) : '';
    var next = en < s.length ? s.charAt(en) : '';
    var next2 = en + 1 < s.length ? s.charAt(en + 1) : '';
    var badBefore = /[0-9$]/.test(prev) || (/[.+\-]/.test(prev) && /[0-9]/.test(prev2)) || prev === '+';
    // Allow a separator-prefixed label, but do not take part of a longer dotted/dashed number.
    var badAfter = /[0-9]/.test(next) || (/[.]/.test(next) && /[0-9]/.test(next2));
    var rest = s.slice(en);
    var ext = /^(?:[ ]?(?:x|ext\.?|extension)[ ]*:?[ ]*\d{1,6})(?![0-9A-Za-z])/i.exec(rest);
    var extWord = /^(?:ext|extension)\b/i.test(rest);
    if (!ext && !extWord && /[A-Za-z_]/.test(next)) badAfter = true;
    if (/[A-Za-z_]/.test(prev) && prev !== '') {
      // "v1..." style versions stay; ordinary punctuation labels are allowed.
      badBefore = true;
    }
    if (badBefore || badAfter) {
      usRe.lastIndex = st + 1;
      continue;
    }
    if (ext) en += ext[0].length;
    result += s.slice(last, st) + '[phone]';
    last = en;
    usRe.lastIndex = en;
  }
  s = result + s.slice(last);

  // Bare 10-digit US numbers and 11-digit 1 + US numbers, including URL paths and queries.
  // NANP area codes and exchanges start with 2-9, so Unix timestamps and other IDs stay.
  s = s.replace(/(^|[^0-9A-Za-z_$.])(?:1)?[2-9]\d{2}[2-9]\d{6}(?![0-9A-Za-z_])/g, function(all, pre, offset, str) {
    var endPos = offset + all.length;
    if (str.charAt(endPos) === '.' && /[0-9]/.test(str.charAt(endPos + 1))) return all;
    return pre + '[phone]';
  });

  // Redact an explicit extension together with its phone number.
  s = s.replace(/\[phone\][ ]?(?:x|ext\.?|extension)[ ]*:?[ ]*\d{1,6}(?![0-9A-Za-z])/gi, '[phone]');
  return s;
}

function redactLifeExtractContact_(item) {
  var out = item;
  var textFields = ['name', 'first_name', 'spouse_name', 'kids', 'spouse_kids', 'how_we_know'];
  for (var i = 0; i < textFields.length; i++) {
    if (typeof out[textFields[i]] === 'string') out[textFields[i]] = redactContactDetails_(out[textFields[i]]);
  }
  if (Array.isArray(out.tags)) out.tags = out.tags.map(function(t) { return redactContactDetails_(t); });
  out.recent_notes = (out.recent_notes || []).map(function(n) {
    return { note_id: n.note_id, noted_on: n.noted_on, note_text: redactContactDetails_(n.note_text), created_at: n.created_at, archived: n.archived };
  });
  out.recent_context = (out.recent_context || []).map(function(c) {
    var copy = {};
    for (var k in c) if (Object.prototype.hasOwnProperty.call(c, k)) copy[k] = c[k];
    copy.snippet = redactContactDetails_(c.snippet);
    copy.subject = redactContactDetails_(c.subject);
    return copy;
  });
  out.active_life_events = (out.active_life_events || []).map(function(e) {
    return { event_id: e.event_id, kind: e.kind, label: redactContactDetails_(e.label), event_date: e.event_date, next_checkin_on: e.next_checkin_on };
  });
  return out;
}
