/**
 * Personal CRM API — Warm template rendering (OC-2 A), Gmail draft creation (OC-3 A),
 * and optional Stage 2.5 drafting-bot endpoints.
 * ZERO outgoing dispatch methods exist anywhere in this codebase.
 */

function contactNumber_(contactId) {
  var m = /(\d+)$/.exec(String(contactId || ''));
  return m ? Number(m[1]) : 1;
}

function computeAge_(birthday, year) {
  if (!birthday) return '';
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(birthday).trim());
  if (!m) return '';
  var by = Number(m[1]);
  if (by < 1900 || by > year) return '';
  return String(year - by);
}

function renderTemplate_(text, vars) {
  if (!text) return '';
  var out = String(text);
  var first = String(vars.first || '').trim();
  var spouseKids = String(vars.spouse_kids || '').trim();
  var context = String(vars.context || '').trim();
  var holiday = String(vars.holiday || '').trim();
  var age = String(vars.age || '').trim();

  if (spouseKids) {
    out = out.replace(/\{spouse_kids_with\}/g, ' and ' + spouseKids);
    out = out.replace(/\{spouse_kids\}/g, spouseKids);
  } else {
    out = out.replace(/\{spouse_kids_with\}/g, '');
    out = out.replace(/how are \{spouse_kids\} doing\?/gi, 'how are you doing?');
    out = out.replace(/\{spouse_kids\}/g, 'things');
  }

  out = out.replace(/\{first\}/g, first);
  out = out.replace(/\{context\}/g, context);
  out = out.replace(/\{holiday\}/g, holiday);
  out = out.replace(/\{age\}/g, age);

  // Clean up any stray punctuation if first name was somehow blank
  out = out.replace(/,\s*!/g, '!').replace(/\s{2,}/g, ' ').replace(/\s+([,!?\.])/g, '$1').trim();
  return out;
}

function buildTemplateDraft_(templates, contact, triggerType, channel, year, holidayLabel) {
  var matches = [];
  for (var i = 0; i < templates.length; i++) {
    var t = templates[i];
    if (!toBool_(t.active)) continue;
    if (t.trigger_type === triggerType && t.channel === channel) {
      matches.push(t);
    }
  }
  matches.sort(function(a, b) { return Number(a.variant) - Number(b.variant); });

  var chosen = null;
  if (matches.length > 0) {
    var idx = (Number(year) + contactNumber_(contact.contact_id)) % matches.length;
    chosen = matches[idx];
  }

  var vars = {
    first: contact.first_name || String(contact.name || '').split(/\s+/)[0] || '',
    spouse_kids: composeSpouseKids_(contact.spouse_name, contact.kids, contact.spouse_kids),
    context: contact.context_note || '',
    holiday: holidayLabel || '',
    age: computeAge_(contact.birthday, Number(year))
  };

  if (!chosen) {
    var fallback = 'Hey ' + vars.first + ', hope you are doing well!';
    var subj = 'Checking in';
    if (triggerType === 'anniversary') {
      fallback = 'Happy Anniversary ' + vars.first + '! Hope you two have a wonderful day celebrating.';
      subj = 'Happy Anniversary!';
    } else if (triggerType === 'birthday') {
      fallback = 'Happy Birthday ' + vars.first + '! Hope you have an awesome day.';
      subj = 'Happy Birthday!';
    }
    return { text: fallback.replace(/\s+/g, ' ').trim(), subject: channel === 'Gmail' ? subj : '' };
  }

  return {
    text: renderTemplate_(chosen.text, vars),
    subject: channel === 'Gmail' ? renderTemplate_(chosen.subject || 'Checking in', vars) : ''
  };
}

/**
 * OC-3 Option A: Creates or reuses a Gmail draft (NEVER dispatches email).
 */
function handleQueueGmailDraft_(ss, actor, req) {
  if (!req.queue_id) throw makeError_('VALIDATION', 'queue_id required');
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var q = null;
  for (var i = 0; i < qRows.length; i++) {
    if (qRows[i].queue_id === req.queue_id) { q = qRows[i]; break; }
  }
  if (!q) throw makeError_('NOT_FOUND', 'Queue item not found: ' + req.queue_id);

  var contacts = readTable_(ss, 'Contacts', 0);
  var c = null;
  for (var j = 0; j < contacts.length; j++) {
    if (contacts[j].contact_id === q.contact_id) { c = contacts[j]; break; }
  }
  if (!c || !c.email) throw makeError_('VALIDATION', 'Contact has no email address');

  var subject = String(q.draft_subject || 'Checking in');
  var body = String(q.draft_text || '');
  var draftId = String(q.gmail_draft_id || '');
  var reused = false;

  if (draftId) {
    try {
      var existingDraft = GmailApp.getDraft(draftId);
      if (existingDraft) {
        existingDraft.update(c.email, subject, body);
        reused = true;
      } else {
        draftId = '';
      }
    } catch (e) {
      draftId = '';
    }
  }

  if (!draftId) {
    var created = GmailApp.createDraft(c.email, subject, body);
    draftId = created.getId();
  }

  var nowIso = formatIsoMt_(nowDate_());
  qSh.getRange(q._row, 10, 1, 2).setValues([[draftId, 'opened']]);
  qSh.getRange(q._row, 14).setValue(nowIso);

  var res = {
    queue_id: q.queue_id,
    gmail_draft_id: draftId,
    reused: reused,
    drafts_url: 'https://mail.google.com/mail/u/0/#drafts',
    copy_fallback: { to: c.email, subject: subject, body: body }
  };
  writeAudit_(ss, actor, 'queue.gmail_draft', req.request_id || '', 'queue', q.queue_id, { status: q.status }, res, 'ok');
  return res;
}

function handleDraftPull_(ss) {
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var contacts = readTable_(ss, 'Contacts', 0);
  var config = readConfigMap_(ss);
  var byId = {};
  for (var i = 0; i < contacts.length; i++) byId[contacts[i].contact_id] = contacts[i];

  var contextMap = getRecentContextByContactMap_(ss);
  ensureNotesSchema_(ss);
  var notesMap = getNotesByContactMap_(ss, NOTES_PULL_PER_CONTACT);
  var nudgesList = readGroupNudgesSafe_(ss);
  var nudgeById = {};
  for (var ni = 0; ni < nudgesList.length; ni++) nudgeById[String(nudgesList[ni].nudge_id)] = nudgesList[ni];
  var lifeList = readLifeEventsSafe_(ss);
  var lifeById = {};
  var activeLifeByCid = {};
  for (var li = 0; li < lifeList.length; li++) {
    var lev = lifeList[li];
    lifeById[String(lev.event_id)] = lev;
    if (String(lev.status) === 'active') {
      var lcid = String(lev.contact_id);
      if (!activeLifeByCid[lcid]) activeLifeByCid[lcid] = [];
      activeLifeByCid[lcid].push({ event_id: lev.event_id, kind: lev.kind, label: lev.label, event_date: lev.event_date, next_checkin_on: lev.next_checkin_on, tone: lev.tone || (isGentleLifeKind_(lev.kind) ? 'gentle' : 'normal') });
    }
  }
  var items = [];
  for (var j = 0; j < qRows.length; j++) {
    var q = qRows[j];
    if (q.status !== 'pending' || q.draft_source === 'manual') continue;
    var c = byId[q.contact_id];
    if (!c) continue;
    var notes = notesMap[String(q.contact_id)] || [];
    var remember = publicContactRemember_(c);
    var rememberContext = composeRememberContext_(c, notes);
    // Privacy: no phone numbers or emails exposed to draft bot
    items.push({
      queue_id: q.queue_id,
      contact_id: c.contact_id,
      first_name: c.first_name,
      tier: c.tier,
      trigger_type: q.trigger_type,
      channel: q.channel,
      birthday: c.birthday || '',
      anniversary: c.anniversary || '',
      spouse_kids: remember.spouse_kids,
      spouse_name: remember.spouse_name,
      kids: remember.kids,
      how_we_know: remember.how_we_know,
      tags: remember.tags,
      context_note: rememberContext || c.context_note,
      notes: notes,
      remember_context: rememberContext,
      draft_source: q.draft_source || 'template',
      last_touch_at: c.last_touched_at || '',
      recent_context: contextMap[String(q.contact_id)] || [],
      current_draft_text: q.draft_text,
      current_draft_subject: q.draft_subject,
      nudge_id: q.nudge_id || '',
      tag: (q.nudge_id && nudgeById[String(q.nudge_id)]) ? String(nudgeById[String(q.nudge_id)].tag || '') : '',
      reason: (q.nudge_id && nudgeById[String(q.nudge_id)]) ? String(nudgeById[String(q.nudge_id)].reason || '') : '',
      reason_text: (q.nudge_id && nudgeById[String(q.nudge_id)]) ? String(nudgeById[String(q.nudge_id)].reason_text || '') : '',
      event_id: q.event_id || '',
      tone: (q.event_id && lifeById[String(q.event_id)]) ? String(lifeById[String(q.event_id)].tone || (isGentleLifeKind_(lifeById[String(q.event_id)].kind) ? 'gentle' : 'normal')) : 'normal',
      life_event_kind: (q.event_id && lifeById[String(q.event_id)]) ? String(lifeById[String(q.event_id)].kind || '') : '',
      life_event_label: (q.event_id && lifeById[String(q.event_id)]) ? String(lifeById[String(q.event_id)].label || '') : '',
      open_life_events: activeLifeByCid[String(c.contact_id)] || []
    });
  }
  return { voice_notes: config.voice_notes || '', items: items };
}

function handleDraftPropose_(ss, actor, req) {
  var proposals = Array.isArray(req.items) ? req.items : [];
  var qSh = getTab_(ss, 'DraftQueue');
  var qRows = readTable_(ss, 'DraftQueue', 0);
  var byQid = {};
  for (var i = 0; i < qRows.length; i++) byQid[qRows[i].queue_id] = qRows[i];
  var lifeRowsP = readLifeEventsSafe_(ss);
  var lifeByIdP = {};
  for (var lpi = 0; lpi < lifeRowsP.length; lpi++) lifeByIdP[String(lifeRowsP[lpi].event_id)] = lifeRowsP[lpi];

  var updated = 0;
  var skipped = 0;
  var nowIso = formatIsoMt_(nowDate_());

  for (var j = 0; j < proposals.length; j++) {
    var p = proposals[j];
    var q = byQid[p.queue_id];
    if (!q || q.status !== 'pending' || q.draft_source === 'manual' || !p.draft_text) {
      skipped++;
      continue;
    }
    var newText = String(p.draft_text).trim();
    var newSubj = p.draft_subject !== undefined ? String(p.draft_subject).trim() : q.draft_subject;
    if (q.trigger_type === 'life_event' && q.event_id && lifeByIdP[String(q.event_id)]) {
      var levP = lifeByIdP[String(q.event_id)];
      var toneP = String(levP.tone || (isGentleLifeKind_(levP.kind) ? 'gentle' : 'normal')).toLowerCase();
      if (toneP === 'gentle') {
        newText = stripExclamationMarks_(newText);
        newSubj = stripExclamationMarks_(newSubj);
      }
    }
    qSh.getRange(q._row, 7, 1, 3).setValues([[newText, newSubj, 'ai_bot']]);
    qSh.getRange(q._row, 14).setValue(nowIso);
    updated++;
  }

  var res = { updated: updated, skipped: skipped };
  writeAudit_(ss, actor, 'draft.propose', req.request_id || '', 'draft_batch', 'draft_bot', null, res, 'ok');
  return res;
}
