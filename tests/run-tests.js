const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { MockSpreadsheet, createGasEnv } = require('./gas-mock');

const APPS_DIR = path.resolve(__dirname, '../apps-script');
const SRC_FILES = [
  'util.js', 'context.js', 'notes.js', 'holidays.js', 'auth.js', 'contacts.js', 'touches.js',
  'drafts.js', 'groups.js', 'life.js', 'queue.js', 'gmailsync.js', 'calsync.js',
  'shortlist.js', 'calc.js', 'setup.js', 'triggers.js', 'api.js'
];

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log('  PASS:', name);
  } catch (err) {
    console.error('  FAIL:', name);
    console.error(err);
    process.exitCode = 1;
  }
}

function loadAppsScript(ss, props, fixedNowIso) {
  const env = createGasEnv(ss, props);
  const ctx = vm.createContext(env);
  for (const f of SRC_FILES) {
    const code = fs.readFileSync(path.join(APPS_DIR, f), 'utf8');
    vm.runInContext(code, ctx, { filename: f });
  }
  if (fixedNowIso) {
    ctx.nowDate_ = () => new Date(fixedNowIso);
  }
  return ctx;
}

function buildTestSheet() {
  const ss = new MockSpreadsheet('TEST_CRM_SHEET');
  ss.addTab('Today', [
    ['Personal CRM — Today', 'Sync health', '', 'Open items', 0, '', '', '', '', '', '', ''],
    ['Controls', 'Refresh Gmail/Calendar', false, 'Build queue now', false, '', '', '', '', '', '', ''],
    ['Tip', '', '', '', '', '', '', '', '', '', '', ''],
    ['queue_id','contact_id','name','badge','days_overdue','channel','draft_text','logged_call','saw_in_person','mark_sent','snooze_1w','mute']
  ]);
  ss.addTab('Contacts', [['contact_id','name','first_name','phone_raw','phone_e164','alt_phones_e164','email','alt_emails','preferred_channel','tier','cadence_days_override','birthday','spouse_kids','context_note','holiday_override','muted','snoozed_until','last_touched_at','last_touched_channel','last_touched_source','apple_contact_id','archived','created_at','updated_at']]);
  ss.addTab('TouchLog', [['touch_id','contact_id','touched_at','channel','direction','source','note','dedupe_key','logged_at']]);
  ss.addTab('DraftQueue', [['queue_id','contact_id','trigger_type','trigger_key','due_date','channel','draft_text','draft_subject','draft_source','gmail_draft_id','status','snoozed_until','created_at','updated_at','closed_reason']]);
  ss.addTab('Shortlist_Review', [['keep','suggested_tier','name','phone_raw','phone_e164','alt_phones_e164','email','alt_emails','birthday','spouse_kids','last_interaction','interactions_12m','score','score_reason','mothers_day','fathers_day','review_note','apple_contact_id','source','imported_at','committed_contact_id']]);
  ss.addTab('Holidays', [['holiday_key','label','year','date','default_tiers','enabled']]);
  ss.addTab('Config', [
    ['key','value','type','note'],
    ['schema_version','1','int',''],
    ['timezone','America/Denver','string',''],
    ['cadence_inner_circle','30','int',''],
    ['cadence_close','75','int',''],
    ['cadence_professional','120','int',''],
    ['cadence_occasional','','int',''],
    ['birthday_headsup_days','2','int',''],
    ['birthday_headsup_tiers','Inner Circle,Close Friends & Family','csv',''],
    ['overdue_repeat_days','14','int',''],
    ['calendar_match_enabled','TRUE','bool',''],
    ['gmail_sync_enabled','TRUE','bool',''],
    ['mac_sync_stale_days','5','int',''],
    ['shortlist_max','100','int',''],
    ['shortlist_prekeep','60','int',''],
    ['shortlist_committed_at','','timestamp',''],
    ['voice_notes','Warm and brief','string',''],
    ['last_mac_sync_at','','timestamp',''],
    ['last_mac_sync_result','','string',''],
    ['last_gmail_sync_at','','timestamp',''],
    ['last_gmail_sync_cursor','','string',''],
    ['last_cal_sync_at','','timestamp',''],
    ['last_queue_build_at','','timestamp','']
  ]);
  ss.addTab('Templates', [
    ['template_id','trigger_type','channel','variant','text','subject','active'],
    ['TPL-1','birthday','iMessage',1,'Happy birthday, {first}! 🎉','',true],
    ['TPL-2','birthday','Gmail',1,'Happy birthday {first}!','Happy birthday, {first}!',true],
    ['TPL-3','birthday_heads_up','iMessage',1,'Heads up: {first} birthday in 2d','',true],
    ['TPL-4','holiday','iMessage',1,'Happy {holiday}, {first}!','',true],
    ['TPL-5','overdue','iMessage',1,'Hey {first}, how are {spouse_kids} doing?','',true],
    ['TPL-6','overdue','Gmail',1,'Hey {first}, checking in!','Catching up',true]
  ]);
  ss.addTab('Calc_Today', [['queue_id','contact_id','name','trigger_type','badge','due_date','days_overdue','channel','phone_e164','email','draft_text','draft_subject','status','last_touched_at','context_note']]);
  ss.addTab('Calc_Summary', [['key','value']]);
  ss.addTab('Access', [['principal','kind','level','allowed_actions','key_hint','approved_by','approved_at','revoked_at']]);
  ss.addTab('Audit', [['audit_id','ts','actor','action','request_id','entity','entity_id','before_json','after_json','result']]);
  ss.addTab('RecentContext', [['context_id','contact_id','channel','direction','timestamp_iso','snippet','subject','source_key','updated_at']]);
  return ss;
}

console.log('=== Personal CRM Stage 1 Apps Script Golden & Unit Tests ===');

test('Q-04: appsscript.json has exact 6 OC-3 A scopes & zero send/modify scopes', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(APPS_DIR, 'appsscript.json'), 'utf8'));
  const expected = [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/calendar.readonly',
    'https://www.googleapis.com/auth/script.external_request',
    'https://www.googleapis.com/auth/script.scriptapp'
  ];
  assert.deepStrictEqual(manifest.oauthScopes, expected);
  assert.strictEqual(manifest.timeZone, 'America/Denver');
});

test('Q-04: Zero forbidden send/dispatch calls in apps-script/', () => {
  const forbidden = [
    'sendEmail', 'MailApp', '.send(', 'draft.send', 'Messages.send', 'Drafts.send', 'CalendarApp.create'
  ];
  for (const f of SRC_FILES) {
    const src = fs.readFileSync(path.join(APPS_DIR, f), 'utf8');
    for (const pat of forbidden) {
      assert.strictEqual(src.includes(pat), false, `Forbidden pattern "${pat}" found in ${f}`);
    }
  }
});

test('HOS-QA-01: lastDataRow_ & appendRowsSafe_ ignore checkbox FALSE rows down to row 200', () => {
  const ss = buildTestSheet();
  const cSh = ss.getSheetByName('Contacts');
  // Simulate pre-formatted checkboxes FALSE in cols P(16) and V(22) down to row 200
  for (let r = 2; r <= 200; r++) {
    cSh.getRange(r, 16).setValue(false);
    cSh.getRange(r, 22).setValue(false);
  }
  assert.strictEqual(cSh.getLastRow(), 200);
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' });
  assert.strictEqual(ctx.lastDataRow_(cSh, 1, 0), 1);
  const startRow = ctx.appendRowsSafe_(cSh, [Array(24).fill('').map((_, i) => i === 0 ? 'P-001' : (i === 1 ? 'Alice' : ''))], 1, 0);
  assert.strictEqual(startRow, 2);
  assert.strictEqual(cSh.getRange(2, 1).getValue(), 'P-001');
});

test('Q-18: Golden holiday dates 2026-2030 (Easter, Thanksgiving, Mother/Father Day, New Year)', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' });
  assert.strictEqual(ctx.computeEasterDate_(2026), '2026-04-05');
  assert.strictEqual(ctx.computeEasterDate_(2027), '2027-03-28');
  assert.strictEqual(ctx.computeEasterDate_(2028), '2028-04-16');
  assert.strictEqual(ctx.computeEasterDate_(2029), '2029-04-01');
  assert.strictEqual(ctx.computeEasterDate_(2030), '2030-04-21');
  assert.strictEqual(ctx.computeNthWeekday_(2026, 11, 4, 4), '2026-11-26');
  assert.strictEqual(ctx.computeNthWeekday_(2027, 11, 4, 4), '2027-11-25');
  assert.strictEqual(ctx.computeNthWeekday_(2028, 11, 4, 4), '2028-11-23');
  assert.strictEqual(ctx.computeNthWeekday_(2027, 5, 0, 2), '2027-05-09');
  assert.strictEqual(ctx.computeNthWeekday_(2027, 6, 0, 3), '2027-06-20');
  const added = ctx.ensureHolidaysTopUp_(ss, 2026, 2035);
  assert.strictEqual(added, 60);
  assert.strictEqual(ctx.ensureHolidaysTopUp_(ss, 2026, 2035), 0);
});

test('Q-11: Phone E.164 & email normalization', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' });
  assert.strictEqual(ctx.normalizePhoneE164_('(801) 555-0142'), '+18015550142');
  assert.strictEqual(ctx.normalizePhoneE164_('801.555.0142'), '+18015550142');
  assert.strictEqual(ctx.normalizePhoneE164_('1-801-555-0142'), '+18015550142');
  assert.strictEqual(ctx.normalizePhoneE164_('+44 20 7946 0958'), '+442079460958');
  assert.strictEqual(ctx.normalizePhoneE164_('12345'), '');
  assert.strictEqual(ctx.normalizeEmail_('  Alice@Example.COM '), 'alice@example.com');
});

test('Template rendering handles spouse_kids fallback and missing placeholders cleanly', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' });
  assert.strictEqual(
    ctx.renderTemplate_('Hey {first}, how are {spouse_kids} doing?', { first: 'Jake', spouse_kids: '' }),
    'Hey Jake, how are you doing?'
  );
  assert.strictEqual(
    ctx.renderTemplate_('Hey {first}, how are {spouse_kids} doing?', { first: 'Jake', spouse_kids: 'Anna and Max' }),
    'Hey Jake, how are Anna and Max doing?'
  );
});

test('Q-17 & Q-18: Trigger engine (birthdays, Feb 29->Feb 28, heads-up, holidays, overdue, priority, idempotency)', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' }, '2027-02-28T06:00:00-07:00');
  ctx.ensureHolidaysTopUp_(ss, 2026, 2030);
  const cSh = ss.getSheetByName('Contacts');
  ctx.appendRowsSafe_(cSh, [
    ['P-001','Leap Friend','Leap','','+18015550001','','','','iMessage','Inner Circle','','1992-02-29','','','',false,'','2026-01-01T10:00:00-07:00','imessage','mac_sync','',false,'2026-01-01T10:00:00-07:00','2026-01-01T10:00:00-07:00'],
    ['P-002','HeadsUp Mom','Mom','','+18015550002','','','','iMessage','Close Friends & Family','','03-02','','','',false,'','2027-02-20T10:00:00-07:00','imessage','mac_sync','',false,'2026-01-01T10:00:00-07:00','2026-01-01T10:00:00-07:00'],
    ['P-003','Overdue Pro','Pro','','+18015550003','','pro@example.com','','Gmail','Professional Network','','','','','',false,'','2026-09-01T10:00:00-07:00','gmail','gmail_sync','',false,'2026-01-01T10:00:00-07:00','2026-01-01T10:00:00-07:00'],
    ['P-004','Occasional Guy','Occ','','+18015550004','','','','iMessage','Occasional','','','','','',false,'','2025-01-01T10:00:00-07:00','imessage','mac_sync','',false,'2025-01-01T10:00:00-07:00','2025-01-01T10:00:00-07:00'],
    ['P-005','Muted Person','Muted','','+18015550005','','','','iMessage','Inner Circle','','02-28','','','',true,'','2025-01-01T10:00:00-07:00','imessage','mac_sync','',false,'2025-01-01T10:00:00-07:00','2025-01-01T10:00:00-07:00'],
  ], 1, 0);

  const counts = ctx.runQueueBuild_(ss, 'script', '', null);
  assert.strictEqual(counts.birthday, 1);          // P-001 (Feb 29 -> Feb 28 in 2027), not P-005 (muted)
  assert.strictEqual(counts.birthday_heads_up, 1); // P-002 (Mar 2 is 2 days after Feb 28)
  assert.strictEqual(counts.overdue, 1);           // P-003 only (P-001 suppressed by birthday, P-004 Occasional never overdue)

  // Rebuild same day is idempotent
  const counts2 = ctx.runQueueBuild_(ss, 'script', '', null);
  assert.strictEqual(counts2.birthday + counts2.birthday_heads_up + counts2.overdue, 0);
});

test('Q-13 & Q-14: Sync key RBAC, sync.lookup privacy, idempotent push_touches, auto-close', () => {
  const ss = buildTestSheet();
  const pepper = 'testpepper';
  const syncKey = 'testsynckey';
  const ctxInit = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: pepper });
  const syncHash = ctxInit.sha256Hex_(syncKey + pepper);
  const ctx = loadAppsScript(ss, {
    CRM_SHEET_ID: 'TEST_CRM_SHEET',
    SESSION_PEPPER: pepper,
    SYNC_KEY_HASH: syncHash
  }, '2026-12-20T12:00:00-07:00');

  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-001','Secret Name','Secret','','+18015551111','','a@b.com','','iMessage','Inner Circle','','05-01','wife Ann','Private note','',true,'','2026-12-10T10:00:00-07:00','imessage','mac_sync','',false,'2026-01-01T10:00:00-07:00','2026-01-01T10:00:00-07:00']
  ], 1, 0);

  // RBAC: Sync key forbidden on Camron actions
  for (const bad of ['today.get', 'contacts.list', 'draft.pull', 'contact.save', 'queue.mark_sent']) {
    const r = ctx.dispatchApiRequest_({ action: bad, key: syncKey });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error.code, 'FORBIDDEN');
  }

  // sync.lookup includes muted contact but returns NO name/notes/birthday
  const look = ctx.dispatchApiRequest_({ action: 'sync.lookup', key: syncKey });
  assert.strictEqual(look.ok, true);
  assert.strictEqual(look.data.contacts.length, 1);
  assert.strictEqual(look.data.contacts[0].contact_id, 'P-001');
  assert.strictEqual(look.data.contacts[0].name, undefined);
  assert.strictEqual(look.data.contacts[0].context_note, undefined);

  // Push touch newer than last_touched_at + older touch (never moves backwards)
  const push1 = ctx.dispatchApiRequest_({
    action: 'sync.push_touches',
    key: syncKey,
    run_started_at: '2026-12-20T12:00:00-07:00',
    touches: [
      { contact_id: 'P-001', touched_at: '2026-12-18T15:30:00-07:00', channel: 'imessage', direction: 'out' },
      { contact_id: 'P-001', touched_at: '2026-12-01T10:00:00-07:00', channel: 'phone', direction: 'in' }
    ]
  });
  assert.strictEqual(push1.ok, true);
  assert.strictEqual(push1.data.inserted, 2);
  assert.strictEqual(ss.getSheetByName('Contacts').getRange(2, 18).getValue(), '2026-12-18T15:30:00-07:00');

  // Re-sync same batch inserts 0
  const push2 = ctx.dispatchApiRequest_({
    action: 'sync.push_touches',
    key: syncKey,
    touches: [
      { contact_id: 'P-001', touched_at: '2026-12-18T15:30:00-07:00', channel: 'imessage', direction: 'out' }
    ]
  });
  assert.strictEqual(push2.data.inserted, 0);
  assert.strictEqual(push2.data.duplicates, 1);
});

test('Q-15 & Q-16 & OC-3 A: Gmail sync, Calendar sync, and GmailApp.createDraft reuse', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' }, '2026-12-20T12:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-001','Dave','Dave','','','','dave@example.com','','Gmail','Close Friends & Family','','','','','',false,'','','','','',false,'2026-01-01T10:00:00-07:00','2026-01-01T10:00:00-07:00']
  ], 1, 0);

  // Substring false match (notdave@example.com) rejected; exact match accepted
  ctx._mock.setGmailQuery('from:dave@example.com', [{
    getMessages: () => [
      { getFrom: () => 'Fake <notdave@example.com>', getDate: () => new Date('2026-12-19T18:00:00Z') },
      { getFrom: () => 'Dave <dave@example.com>', getDate: () => new Date('2026-12-18T18:00:00Z') }
    ]
  }]);
  const gRes = ctx.runGmailSync_(ss, 'gmail_sync', '');
  assert.strictEqual(gRes.inserted, 1);

  // Calendar: past event matched; declined & all-day ignored
  ctx._mock.setCalEvents([
    { start: { dateTime: '2026-12-19T17:00:00Z' }, end: { dateTime: '2026-12-19T17:30:00Z' }, attendees: [{ self: true, responseStatus: 'accepted' }, { email: 'dave@example.com' }] },
    { start: { date: '2026-12-19' }, end: { date: '2026-12-20' }, attendees: [{ email: 'dave@example.com' }] },
    { start: { dateTime: '2026-12-19T15:00:00Z' }, end: { dateTime: '2026-12-19T15:30:00Z' }, attendees: [{ self: true, responseStatus: 'declined' }, { email: 'dave@example.com' }] }
  ]);
  const cRes = ctx.runCalendarSync_(ss, 'calendar_sync', '');
  assert.strictEqual(cRes.inserted, 1);

  // Gmail draft create + reuse
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    ['Q-001','P-001','overdue','overdue:P-001:2026-12-20','2026-12-20','Gmail','Hello Dave!','Checking in','template','','pending','','2026-12-20T06:00:00-07:00','2026-12-20T06:00:00-07:00','']
  ], 1, 0);
  const d1 = ctx.handleQueueGmailDraft_(ss, 'camron:dev', { queue_id: 'Q-001' });
  assert.strictEqual(d1.reused, false);
  assert.strictEqual(d1.drafts_url, 'https://mail.google.com/mail/u/0/#drafts');
  const d2 = ctx.handleQueueGmailDraft_(ss, 'camron:dev', { queue_id: 'Q-001' });
  assert.strictEqual(d2.reused, true);
  assert.strictEqual(d2.gmail_draft_id, d1.gmail_draft_id);
});

test('Q-19 & Q-20: Shortlist push/commit (30-80 guard, Mother/Father Day override) + Today onEdit + 5-day stale', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' }, '2026-12-20T12:00:00-07:00');
  const pushRes = ctx.handleShortlistPush_(ss, 'mac_sync', {
    candidates: [
      { name: 'Mom Stewart', phone_raw: '801-555-0001', suggested_tier: 'Inner Circle', apple_contact_id: 'AB-1', interactions_12m: 200, score: 25 },
      { name: 'Dad Stewart', phone_raw: '801-555-0002', suggested_tier: 'Inner Circle', apple_contact_id: 'AB-2', interactions_12m: 180, score: 24 }
    ]
  });
  assert.strictEqual(pushRes.pushed, 2);

  // Tick Mother's Day on Mom
  ctx.handleShortlistUpdate_(ss, 'camron:dev', { rows: [{ apple_contact_id: 'AB-1', mothers_day: true, review_note: 'Call Sunday' }] });

  // Without force, <30 rows is refused
  assert.throws(() => ctx.handleShortlistCommit_(ss, 'camron:dev', { force: false }), /outside 30/);

  // With force=true, commits P-001 and P-002 with mothers_day merged into holiday_override
  const com = ctx.handleShortlistCommit_(ss, 'camron:dev', { force: true });
  assert.strictEqual(com.committed, 2);
  const contacts = ctx.readTable_(ss, 'Contacts', 0);
  assert.strictEqual(contacts[0].contact_id, 'P-001');
  assert.ok(contacts[0].holiday_override.includes('mothers_day'));
  assert.ok(contacts[0].holiday_override.includes('christmas'));

  // Re-commit adds 0
  const com2 = ctx.handleShortlistCommit_(ss, 'camron:dev', { force: true });
  assert.strictEqual(com2.committed, 0);

  // 5-day stale check (OC-1): 4 days ago = NOT stale, 6 days ago = stale
  ctx.setConfigKey_(ss, 'last_mac_sync_at', '2026-12-16T12:00:00-07:00');
  let calc1 = ctx.refreshCalc_(ss);
  assert.strictEqual(calc1.mac_sync_stale, false);
  ctx.setConfigKey_(ss, 'last_mac_sync_at', '2026-12-14T11:00:00-07:00');
  let calc2 = ctx.refreshCalc_(ss);
  assert.strictEqual(calc2.mac_sync_stale, true);

  // Stage 1 Today onEdit checkbox: Logged call closes overdue item
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    ['Q-999','P-001','overdue','overdue:P-001:2026-12-20','2026-12-20','iMessage','Hey Mom!','','template','','pending','','2026-12-20T06:00:00-07:00','2026-12-20T06:00:00-07:00','']
  ], 1, 0);
  ctx.refreshCalc_(ss);
  const todaySh = ss.getSheetByName('Today');
  assert.strictEqual(todaySh.getRange(5, 1).getValue(), 'Q-999');
  // Simulate ticking col 8 (logged_call) on row 5
  ctx.onPersonalCrmEdit({ range: todaySh.getRange(5, 8), value: 'TRUE' });
  const qAfter = ctx.readTable_(ss, 'DraftQueue', 0).find(r => r.queue_id === 'Q-999');
  assert.strictEqual(qAfter.status, 'sent');
  assert.strictEqual(qAfter.closed_reason, 'logged_touch');
});


// ---------- CB-3 regression tests (synthetic IDs only, no PII) ----------
function cb3Contact(cid, lastTouched, tier) {
  return [cid, 'Test ' + cid, 'Test', '', '', '', '', '', 'iMessage', tier || 'Inner Circle', '', '', '', '', '', false, '', lastTouched, 'imessage', 'mac_sync', '', false, '2026-01-01T10:00:00-07:00', '2026-01-01T10:00:00-07:00'];
}
function cb3Queue(qid, cid, trigger, status, created, snoozedUntil) {
  return [qid, cid, trigger, trigger + ':' + cid + ':' + qid, created.slice(0, 10), 'iMessage', 'Hi', '', 'template', '', status, snoozedUntil || '', created, created, ''];
}
function cb3Env(nowIso) {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' }, nowIso);
  return { ss, ctx };
}
function cb3ById(ctx, ss) {
  const byId = {};
  ctx.readTable_(ss, 'Contacts', 0).forEach(c => { byId[c.contact_id] = c; });
  return byId;
}
function cb3Q(ctx, ss, qid) {
  return ctx.readTable_(ss, 'DraftQueue', 0).find(r => r.queue_id === qid);
}

test('CB-3: synced INCOMING touch closes pending/opened/snoozed overdue items created before it', () => {
  const { ss, ctx } = cb3Env('2026-12-24T12:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    cb3Contact('P-101', '2026-11-01T10:00:00-07:00'),
    cb3Contact('P-102', '2026-11-01T10:00:00-07:00'),
    cb3Contact('P-103', '2026-11-01T10:00:00-07:00'),
    cb3Contact('P-104', '2026-12-22T10:00:00-07:00'),
    cb3Contact('P-105', '2026-11-01T10:00:00-07:00'),
  ], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    cb3Queue('Q-101', 'P-101', 'overdue', 'pending', '2026-12-20T06:00:00-07:00'),
    cb3Queue('Q-102', 'P-102', 'overdue', 'opened', '2026-12-20T06:00:00-07:00'),
    cb3Queue('Q-103', 'P-103', 'overdue', 'snoozed', '2026-12-20T06:00:00-07:00', '2026-12-27'),
    cb3Queue('Q-104', 'P-104', 'overdue', 'pending', '2026-12-23T06:00:00-07:00'), // touch is BEFORE created_at
    cb3Queue('Q-105', 'P-105', 'birthday', 'pending', '2026-12-20T06:00:00-07:00'), // non-overdue pending untouched
  ], 1, 0);
  const res = ctx.insertTouchesBatch_(ss, [
    { contact_id: 'P-101', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'in', source: 'mac_sync' },
    { contact_id: 'P-102', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'in', source: 'mac_sync' },
    { contact_id: 'P-103', touched_at: '2026-12-21T15:00:00-07:00', channel: 'phone', direction: 'in', source: 'mac_sync' },
    { contact_id: 'P-104', touched_at: '2026-12-22T10:00:00-07:00', channel: 'imessage', direction: 'in', source: 'mac_sync' },
    { contact_id: 'P-105', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'in', source: 'mac_sync' },
  ], cb3ById(ctx, ss), 'mac_sync_outgoing');
  assert.strictEqual(res.inserted, 5);
  assert.strictEqual(res.auto_closed, 3);
  for (const id of ['Q-101', 'Q-102', 'Q-103']) {
    const q = cb3Q(ctx, ss, id);
    assert.strictEqual(q.status, 'sent', id);
    assert.strictEqual(q.closed_reason, 'synced_touch', id);
  }
  assert.strictEqual(cb3Q(ctx, ss, 'Q-103').snoozed_until, '');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-104').status, 'pending');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-105').status, 'pending');
  // Today (Calc_Today) no longer lists the closed overdue items
  const today = ctx.readTable_(ss, 'Calc_Today', 0).map(r => r.queue_id);
  for (const id of ['Q-101', 'Q-102', 'Q-103']) assert.ok(!today.includes(id), id + ' still on Today');
});

test('CB-3: synced OUTGOING touch closes pending/snoozed overdue; non-overdue opened keeps prior behavior', () => {
  const { ss, ctx } = cb3Env('2026-12-24T12:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    cb3Contact('P-111', '2026-11-01T10:00:00-07:00'),
    cb3Contact('P-112', '2026-11-01T10:00:00-07:00'),
    cb3Contact('P-113', '2026-11-01T10:00:00-07:00'),
    cb3Contact('P-114', '2026-11-01T10:00:00-07:00'),
    cb3Contact('P-115', '2026-11-01T10:00:00-07:00'),
  ], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    cb3Queue('Q-111', 'P-111', 'overdue', 'pending', '2026-12-20T06:00:00-07:00'),
    cb3Queue('Q-112', 'P-112', 'overdue', 'snoozed', '2026-12-20T06:00:00-07:00', '2026-12-27'),
    cb3Queue('Q-113', 'P-113', 'overdue', 'pending', '2026-12-22T09:00:00-07:00'), // touch exactly at created_at -> not strictly later
    cb3Queue('Q-114', 'P-114', 'birthday', 'opened', '2026-12-20T06:00:00-07:00'),
    cb3Queue('Q-115', 'P-115', 'holiday', 'pending', '2026-12-20T06:00:00-07:00'),
  ], 1, 0);
  const res = ctx.insertTouchesBatch_(ss, [
    { contact_id: 'P-111', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'out', source: 'mac_sync' },
    { contact_id: 'P-112', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'out', source: 'mac_sync' },
    { contact_id: 'P-113', touched_at: '2026-12-22T09:00:00-07:00', channel: 'imessage', direction: 'out', source: 'mac_sync' },
    { contact_id: 'P-114', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'out', source: 'mac_sync' },
    { contact_id: 'P-115', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'out', source: 'mac_sync' },
  ], cb3ById(ctx, ss), 'mac_sync_outgoing');
  assert.strictEqual(res.auto_closed, 3);
  assert.strictEqual(cb3Q(ctx, ss, 'Q-111').status, 'sent');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-111').closed_reason, 'synced_touch');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-112').status, 'sent');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-112').closed_reason, 'synced_touch');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-113').status, 'pending');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-114').status, 'sent');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-114').closed_reason, 'mac_sync_outgoing');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-115').status, 'pending');
});

test('CB-3: re-syncing a duplicate touch does not re-close or double count', () => {
  const { ss, ctx } = cb3Env('2026-12-24T12:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [cb3Contact('P-121', '2026-11-01T10:00:00-07:00')], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [cb3Queue('Q-121', 'P-121', 'overdue', 'pending', '2026-12-20T06:00:00-07:00')], 1, 0);
  const r1 = ctx.insertTouchesBatch_(ss, [
    { contact_id: 'P-121', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'out', source: 'mac_sync', dedupe_key: 'k1' },
  ], cb3ById(ctx, ss), 'mac_sync_outgoing');
  assert.strictEqual(r1.auto_closed, 1);
  const r2 = ctx.insertTouchesBatch_(ss, [
    { contact_id: 'P-121', touched_at: '2026-12-21T15:00:00-07:00', channel: 'imessage', direction: 'out', source: 'mac_sync', dedupe_key: 'k1' },
  ], cb3ById(ctx, ss), 'mac_sync_outgoing');
  assert.strictEqual(r2.duplicates, 1);
  assert.strictEqual(r2.auto_closed, 0);
});

test('CB-3: runQueueBuild_ backfill-closes stale open overdue items where last_touched_at > created_at', () => {
  const { ss, ctx } = cb3Env('2026-12-24T06:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    cb3Contact('P-131', '2026-12-21T15:00:00-07:00'), // touched after item created, within cadence
    cb3Contact('P-132', '2026-12-22T15:00:00-07:00'),
    cb3Contact('P-133', '2026-12-22T15:00:00-07:00'),
    cb3Contact('P-134', '2026-11-01T10:00:00-07:00'), // last touch before item created -> stays open
    cb3Contact('P-135', ''),                          // no last touch -> stays open
    cb3Contact('P-136', '2026-12-21T15:00:00-07:00'), // non-overdue birthday item -> untouched
  ], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    cb3Queue('Q-131', 'P-131', 'overdue', 'pending', '2026-12-20T06:00:00-07:00'),
    cb3Queue('Q-132', 'P-132', 'overdue', 'opened', '2026-12-20T06:00:00-07:00'),
    cb3Queue('Q-133', 'P-133', 'overdue', 'snoozed', '2026-12-20T06:00:00-07:00', '2026-12-27'),
    cb3Queue('Q-134', 'P-134', 'overdue', 'pending', '2026-12-20T06:00:00-07:00'),
    cb3Queue('Q-135', 'P-135', 'overdue', 'pending', '2026-12-20T06:00:00-07:00'),
    cb3Queue('Q-136', 'P-136', 'birthday', 'pending', '2026-12-24T06:00:00-07:00'),
  ], 1, 0);
  const counts = ctx.runQueueBuild_(ss, 'script', '', null);
  assert.strictEqual(counts.stale_closed, 3);
  for (const id of ['Q-131', 'Q-132', 'Q-133']) {
    const q = cb3Q(ctx, ss, id);
    assert.strictEqual(q.status, 'sent', id);
    assert.strictEqual(q.closed_reason, 'synced_touch', id);
  }
  assert.strictEqual(cb3Q(ctx, ss, 'Q-133').snoozed_until, '');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-134').status, 'pending');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-135').status, 'pending');
  assert.strictEqual(cb3Q(ctx, ss, 'Q-136').status, 'pending');
  // No new overdue re-created for contacts now within cadence (Inner Circle 30 days)
  const openOverdue = ctx.readTable_(ss, 'DraftQueue', 0).filter(q => q.trigger_type === 'overdue' && ['pending', 'opened', 'snoozed'].includes(q.status)).map(q => q.contact_id).sort();
  assert.strictEqual(openOverdue.join(','), 'P-134,P-135');
  assert.strictEqual(counts.overdue, 0);
  const audit = ctx.readTable_(ss, 'Audit', 0).filter(a => a.action === 'queue.auto_close_stale');
  assert.strictEqual(audit.length, 1);
  // Second build is a no-op for stale closing
  assert.strictEqual(ctx.runQueueBuild_(ss, 'script', '', null).stale_closed, 0);
});

test('CB-3: stale item closes but a NEW overdue is created if contact is again past cadence', () => {
  const { ss, ctx } = cb3Env('2026-12-24T06:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [cb3Contact('P-141', '2026-09-01T10:00:00-07:00')], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [cb3Queue('Q-141', 'P-141', 'overdue', 'pending', '2026-08-01T06:00:00-07:00')], 1, 0);
  const counts = ctx.runQueueBuild_(ss, 'script', '', null);
  assert.strictEqual(counts.stale_closed, 1);
  assert.strictEqual(cb3Q(ctx, ss, 'Q-141').status, 'sent');
  assert.strictEqual(counts.overdue, 1);
});


test('V2-01: cleanContextSnippet_ strips HTML, quoted replies, signatures, and trims to <=240 chars', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' });
  const htmlEmail = '<div>Hey Camron!<br>Great catching up at the park.<p>On Wed, Dec 23, 2026 at 4:00 PM Camron wrote:</p><blockquote>Old quoted message</blockquote><p>Sent from my iPhone</p></div>';
  assert.strictEqual(ctx.cleanContextSnippet_(htmlEmail, 240), 'Hey Camron! Great catching up at the park.');

  const plainEmail = 'Sounds great, see you Saturday!\n\n> Earlier quoted line\n--\nBob Smith\nVP of Stuff';
  assert.strictEqual(ctx.cleanContextSnippet_(plainEmail, 240), 'Sounds great, see you Saturday!');

  const longText = 'A'.repeat(300);
  const trimmed = ctx.cleanContextSnippet_(longText, 240);
  assert.ok(trimmed.length <= 240, 'trimmed length <= 240: ' + trimmed.length);
  assert.ok(trimmed.endsWith('\u2026'));
});

test('V2-02: upsertRecentContext_ keeps <=5 newest per active contact, dedupes by source_key, drops archived', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' }, '2026-12-24T12:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-001','Active Person','Active','','+18015550101','','active@example.com','','iMessage','Inner Circle','','','','','',false,'','','','','',false,'2026-01-01','2026-01-01'],
    ['P-002','Archived Person','Archived','','+18015550102','','arch@example.com','','iMessage','Inner Circle','','','','','',false,'','','','','',true,'2026-01-01','2026-01-01'],
  ], 1, 0);

  const items = [];
  for (let i = 1; i <= 7; i++) {
    items.push({
      contact_id: 'P-001',
      channel: i % 2 === 0 ? 'Gmail' : 'iMessage',
      direction: i % 2 === 0 ? 'out' : 'in',
      timestamp_iso: '2026-12-2' + i + 'T10:00:00-07:00',
      snippet: 'Message #' + i,
      subject: i % 2 === 0 ? 'Subj ' + i : 'Ignored for iMessage',
      source_key: 'k-' + i
    });
  }
  // Duplicate source_key k-7 with updated snippet + archived contact item
  items.push({
    contact_id: 'P-001', channel: 'iMessage', direction: 'in',
    timestamp_iso: '2026-12-27T10:00:00-07:00', snippet: 'Message #7 updated', subject: '', source_key: 'k-7'
  });
  items.push({
    contact_id: 'P-002', channel: 'iMessage', direction: 'in',
    timestamp_iso: '2026-12-27T10:00:00-07:00', snippet: 'Should be rejected', subject: '', source_key: 'k-arch'
  });

  const res = ctx.upsertRecentContext_(ss, items);
  assert.strictEqual(res.kept_total, 5);
  assert.strictEqual(res.contacts_with_context, 1);
  assert.strictEqual(res.rejected, 1);

  const map = ctx.getRecentContextByContactMap_(ss);
  assert.strictEqual(map['P-001'].length, 5);
  assert.strictEqual(map['P-001'][0].snippet, 'Message #7 updated');
  assert.strictEqual(map['P-001'][0].subject, ''); // iMessage subject cleared
  assert.strictEqual(map['P-001'][1].subject, 'Subj 6'); // Gmail subject kept
  assert.strictEqual(map['P-001'][4].snippet, 'Message #3'); // #1 and #2 pruned
  assert.strictEqual(map['P-002'], undefined);
});

test('V2-03: gmailsync extracts bounded Gmail snippets into RecentContext with in/out direction', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' }, '2026-12-24T12:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-010','Sam Friend','Sam','','','','sam@example.com','','Gmail','Inner Circle','','','','','',false,'','','','','',false,'2026-01-01','2026-01-01'],
  ], 1, 0);

  const mkMsg = (id, from, to, dateIso, subj, body) => ({
    getId: () => id,
    getFrom: () => from,
    getTo: () => to,
    getCc: () => '',
    getDate: () => new Date(dateIso),
    getSubject: () => subj,
    getPlainBody: () => body,
    getBody: () => body
  });

  ctx.GmailApp.search = (q) => {
    if (q.indexOf('OR to:sam@example.com') !== -1) {
      return [{
        getMessages: () => [
          mkMsg('m1', 'sam@example.com', 'me@example.com', '2026-12-20T09:00:00-07:00', 'Ski trip', 'Are you still up for skiing next week?\nOn Dec 19 wrote:\n> old'),
          mkMsg('m2', 'me@example.com', 'sam@example.com', '2026-12-21T11:00:00-07:00', 'Re: Ski trip', 'Yes! Let us aim for Tuesday morning.')
        ]
      }];
    }
    return [];
  };

  const res = ctx.runGmailSync_(ss, 'script', 'req-gm-v2');
  assert.strictEqual(res.context_sync.kept_total, 2);
  const map = ctx.getRecentContextByContactMap_(ss);
  assert.strictEqual(map['P-010'].length, 2);
  assert.strictEqual(map['P-010'][0].direction, 'out');
  assert.strictEqual(map['P-010'][0].snippet, 'Yes! Let us aim for Tuesday morning.');
  assert.strictEqual(map['P-010'][1].direction, 'in');
  assert.strictEqual(map['P-010'][1].snippet, 'Are you still up for skiing next week?');
});

test('V2-04: doGet schema_version=7, draft.pull/propose manual protection, today.get/contact.get recent_context, queue.reset_draft', () => {
  const ss = buildTestSheet();
  const pepper = 'test-pepper';
  const syncKey = 'sync-secret-123';
  const draftKey = 'draft-secret-456';
  const crypto = require('crypto');
  const hash = k => crypto.createHash('sha256').update(k + pepper).digest('hex');

  const ctx = loadAppsScript(ss, {
    CRM_SHEET_ID: 'TEST_CRM_SHEET',
    SESSION_PEPPER: pepper,
    SYNC_KEY_HASH: hash(syncKey),
    DRAFT_KEY_HASH: hash(draftKey)
  }, '2026-12-24T06:30:00-07:00');

  // Check schema_version === 2
  const getResp = JSON.parse(ctx.doGet().text);
  assert.strictEqual(getResp.ok, true);
  assert.strictEqual(getResp.data.schema_version, 7);

  // Add contact + queue items (one template, one manual)
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-020','Jane Doe','Jane','801-555-0199','+18015550199','','jane@example.com','','iMessage','Inner Circle','','','','Loves hiking','',false,'','2026-12-01T10:00:00-07:00','imessage','mac_sync','',false,'2026-01-01','2026-01-01'],
    ['P-021','John Doe','John','801-555-0198','+18015550198','','john@example.com','','iMessage','Inner Circle','','','','','',false,'','2026-12-01T10:00:00-07:00','imessage','mac_sync','',false,'2026-01-01','2026-01-01']
  ], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    ['Q-201','P-020','overdue','overdue:P-020:2026-12-24','2026-12-24','iMessage','Hey Jane, template!','','template','','pending','','2026-12-24T06:00:00-07:00','2026-12-24T06:00:00-07:00',''],
    ['Q-202','P-021','birthday','birthday:P-021:2026','2026-12-24','iMessage','My manual custom message','','manual','','pending','','2026-12-24T06:00:00-07:00','2026-12-24T06:00:00-07:00','']
  ], 1, 0);

  // Push context via sync.push_context
  const pushCtx = ctx.dispatchApiRequest_({
    action: 'sync.push_context',
    key: syncKey,
    items: [{
      contact_id: 'P-020', channel: 'iMessage', direction: 'in',
      timestamp_iso: '2026-12-22T15:00:00-07:00', snippet: 'Just finished hiking Timp!', subject: '', source_key: 'imsg:g1'
    }]
  });
  assert.strictEqual(pushCtx.ok, true);
  assert.strictEqual(pushCtx.data.kept_total, 1);

  // draft.pull via DRAFT_KEY (should include Q-201 only, with recent_context & NO phone/email)
  const pullRes = ctx.dispatchApiRequest_({ action: 'draft.pull', key: draftKey });
  assert.strictEqual(pullRes.ok, true);
  assert.strictEqual(pullRes.data.items.length, 1);
  const pulled = pullRes.data.items[0];
  assert.strictEqual(pulled.queue_id, 'Q-201');
  assert.strictEqual(pulled.draft_source, 'template');
  assert.strictEqual(pulled.last_touch_at, '2026-12-01T10:00:00-07:00');
  assert.strictEqual(pulled.recent_context.length, 1);
  assert.strictEqual(pulled.recent_context[0].snippet, 'Just finished hiking Timp!');
  assert.strictEqual('phone_e164' in pulled, false);
  assert.strictEqual('email' in pulled, false);

  // Invalid draft key rejected
  const badAuth = ctx.dispatchApiRequest_({ action: 'draft.pull', key: 'wrong-key' });
  assert.strictEqual(badAuth.ok, false);
  assert.strictEqual(badAuth.error.code, 'AUTH');

  // draft.propose updates Q-201 to ai_bot and skips manual Q-202
  const propRes = ctx.dispatchApiRequest_({
    action: 'draft.propose',
    key: draftKey,
    items: [
      { queue_id: 'Q-201', draft_text: 'Hey Jane! How was the Timp hike?' },
      { queue_id: 'Q-202', draft_text: 'Should NOT overwrite manual!' }
    ]
  });
  assert.strictEqual(propRes.ok, true);
  assert.strictEqual(propRes.data.updated, 1);
  assert.strictEqual(propRes.data.skipped, 1);

  // Mint camron session and check today.get, contact.get, and queue.reset_draft
  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'Test iPhone', false);
  const todayRes = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session });
  assert.strictEqual(todayRes.ok, true);
  const q201 = todayRes.data.items.find(it => it.queue_id === 'Q-201');
  assert.strictEqual(q201.draft_source, 'ai_bot');
  assert.strictEqual(q201.recent_context.length, 1);

  const contactRes = ctx.dispatchApiRequest_({ action: 'contact.get', session: sess.session, contact_id: 'P-020' });
  assert.strictEqual(contactRes.ok, true);
  assert.strictEqual(contactRes.data.recent_context.length, 1);

  // queue.reset_draft resets Q-201 back to template
  const resetRes = ctx.dispatchApiRequest_({ action: 'queue.reset_draft', session: sess.session, queue_id: 'Q-201' });
  assert.strictEqual(resetRes.ok, true);
  assert.strictEqual(resetRes.data.draft_source, 'template');
  assert.ok(resetRes.data.draft_text.includes('Jane'));
});


function makeV3Ctx(nowIso) {
  const ss = buildTestSheet();
  const pepper = 'test-pepper';
  const syncKey = 'sync-secret-v3';
  const draftKey = 'draft-secret-v3';
  const crypto = require('crypto');
  const hash = k => crypto.createHash('sha256').update(k + pepper).digest('hex');
  const ctx = loadAppsScript(ss, {
    CRM_SHEET_ID: 'TEST_CRM_SHEET',
    SESSION_PEPPER: pepper,
    SYNC_KEY_HASH: hash(syncKey),
    DRAFT_KEY_HASH: hash(draftKey)
  }, nowIso || '2026-12-24T10:00:00-07:00');
  return { ctx, ss, syncKey, draftKey };
}

test('V3-01: Quick Note (contact.note) preserves notes & surfaces in draft.pull; contact.snooze defers queue without touching manual drafts', () => {
  const { ctx, ss, draftKey } = makeV3Ctx('2026-12-24T10:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-030','Sam Taylor','Sam','801-555-0300','+18015550300','','sam@example.com','','iMessage','Inner Circle','','05-10','','Loves mountain biking','',false,'','2026-10-01T10:00:00-07:00','imessage','mac_sync','',false,'2026-01-01T00:00:00-07:00','2026-10-01T10:00:00-07:00','06-15']
  ], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    ['Q-301','P-030','overdue','overdue:P-030:2026-12-24','2026-12-24','iMessage','My custom manual draft','','manual','','pending','','2026-12-24T06:00:00-07:00','2026-12-24T06:00:00-07:00',''],
    ['Q-302','P-030','birthday','bday:P-030:2026','2026-12-24','iMessage','Happy Bday Sam','','template','','pending','','2026-12-24T06:00:00-07:00','2026-12-24T06:00:00-07:00','']
  ], 1, 0);
  ctx.refreshCalc_(ss);

  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'iPhone', false);

  const noteRes = ctx.dispatchApiRequest_({ action: 'contact.note', session: sess.session, contact_id: 'P-030', note: 'Starting new job in Jan' });
  assert.strictEqual(noteRes.ok, true);
  assert.ok(noteRes.data.context_note.includes('[2026-12-24] Starting new job in Jan'));
  assert.ok(noteRes.data.context_note.includes('Loves mountain biking'));

  const pullRes = ctx.dispatchApiRequest_({ action: 'draft.pull', key: draftKey });
  assert.strictEqual(pullRes.ok, true);
  const pulled = pullRes.data.items.find(it => it.queue_id === 'Q-302');
  assert.ok(pulled);
  assert.ok(pulled.context_note.includes('Starting new job in Jan'));
  assert.strictEqual(pulled.birthday, '05-10');
  assert.strictEqual(pulled.anniversary, '06-15');
  assert.strictEqual('phone_e164' in pulled, false);

  const snz = ctx.dispatchApiRequest_({ action: 'contact.snooze', session: sess.session, contact_id: 'P-030', period: '1w' });
  assert.strictEqual(snz.ok, true);
  assert.strictEqual(snz.data.snoozed_until, '2026-12-31');
  assert.strictEqual(snz.data.snoozed_queue_ids.length, 2);

  const qRows = ctx.readTable_(ss, 'DraftQueue', 0);
  const q301 = qRows.find(r => r.queue_id === 'Q-301');
  assert.strictEqual(q301.status, 'snoozed');
  assert.strictEqual(q301.draft_source, 'manual');
  assert.strictEqual(q301.draft_text, 'My custom manual draft');

  const snzM = ctx.dispatchApiRequest_({ action: 'contact.snooze', session: sess.session, contact_id: 'P-030', period: '1m' });
  assert.strictEqual(snzM.ok, true);
  assert.strictEqual(snzM.data.snoozed_until, '2027-01-24');
});

test('V3-02: Upcoming Birthdays & Anniversaries Dec->Jan year wrap + draft.queue_dates idempotency & manual protection', () => {
  const { ctx, ss, draftKey } = makeV3Ctx('2026-12-28T08:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-040','Alex Rivera','Alex','801-555-0400','+18015550400','','alex@example.com','','iMessage','Inner Circle','','1990-12-28','','','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00','01-03'],
    ['P-041','Jordan Lee','Jordan','801-555-0401','+18015550401','','jordan@example.com','','Gmail','Close Friends & Family','','01-11','','','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00','2018-12-28'],
    ['P-042','Casey Kim','Casey','801-555-0402','+18015550402','','casey@example.com','','iMessage','Inner Circle','','01-17','','','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00','']
  ], 1, 0);
  ctx.refreshCalc_(ss);

  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'iPhone', false);
  const todayRes = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session });
  assert.strictEqual(todayRes.ok, true);
  const up = todayRes.data.upcoming_dates;
  assert.strictEqual(up.length, 4);
  assert.strictEqual(up[0].days_until, 0);
  assert.strictEqual(up[1].days_until, 0);
  const jan3 = up.find(d => d.contact_id === 'P-040' && d.kind === 'anniversary');
  assert.ok(jan3);
  assert.strictEqual(jan3.date_mmdd, '01-03');
  assert.strictEqual(jan3.days_until, 6);
  const jan11 = up.find(d => d.contact_id === 'P-041' && d.kind === 'birthday');
  assert.ok(jan11);
  assert.strictEqual(jan11.days_until, 14);

  const qd1 = ctx.dispatchApiRequest_({ action: 'draft.queue_dates', key: draftKey });
  assert.strictEqual(qd1.ok, true);
  assert.strictEqual(qd1.data.queued_birthdays, 1);
  assert.strictEqual(qd1.data.queued_anniversaries, 1);
  assert.strictEqual(qd1.data.skipped_existing, 0);

  const bdayQid = qd1.data.queued_ids[0];
  ctx.dispatchApiRequest_({ action: 'queue.edit_draft', session: sess.session, queue_id: bdayQid, draft_text: 'Manual bday note!' });
  const qd2 = ctx.dispatchApiRequest_({ action: 'draft.queue_dates', key: draftKey });
  assert.strictEqual(qd2.ok, true);
  assert.strictEqual(qd2.data.queued_birthdays, 0);
  assert.strictEqual(qd2.data.queued_anniversaries, 0);
  assert.strictEqual(qd2.data.skipped_existing, 2);

  const qRow = ctx.readTable_(ss, 'DraftQueue', 0).find(r => r.queue_id === bdayQid);
  assert.strictEqual(qRow.draft_source, 'manual');
  assert.strictEqual(qRow.draft_text, 'Manual bday note!');
});

test('V3-03: contact.add auto P-NNN ID, contact.update tier/cadence/anniversary, and sync.push_dates fill-blank-only', () => {
  const { ctx, ss, syncKey } = makeV3Ctx('2026-12-24T10:00:00-07:00');
  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'iPhone', false);

  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-112','Existing Person','Existing','801-555-0112','+18015550112','','ex@example.com','','iMessage','Inner Circle','','03-15','','','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00','']
  ], 1, 0);

  const added = ctx.dispatchApiRequest_({
    action: 'contact.add',
    session: sess.session,
    name: 'Morgan Brooks',
    phone: '801-555-0113',
    tier: 'A',
    cadence_days: 21,
    birthday: '07-04',
    anniversary: '2019-08-22',
    notes: 'Met at conference'
  });
  assert.strictEqual(added.ok, true);
  assert.strictEqual(added.data.contact.contact_id, 'P-113');
  assert.strictEqual(added.data.contact.tier, 'Inner Circle');
  assert.strictEqual(added.data.contact.cadence_days_override, 21);
  assert.strictEqual(added.data.contact.birthday, '07-04');
  assert.strictEqual(added.data.contact.anniversary, '2019-08-22');

  const updated = ctx.dispatchApiRequest_({
    action: 'contact.update',
    session: sess.session,
    contact_id: 'P-113',
    tier: 'B',
    cadence_days: 45
  });
  assert.strictEqual(updated.ok, true);
  assert.strictEqual(updated.data.contact.tier, 'Close Friends & Family');
  assert.strictEqual(updated.data.contact.cadence_days_override, 45);
  assert.strictEqual(updated.data.contact.anniversary, '2019-08-22');

  const pushD = ctx.dispatchApiRequest_({
    action: 'sync.push_dates',
    key: syncKey,
    dates: [{ contact_id: 'P-112', birthday: '09-09', anniversary: '10-12' }]
  });
  assert.strictEqual(pushD.ok, true);
  assert.strictEqual(pushD.data.updated_birthdays, 0);
  assert.strictEqual(pushD.data.updated_anniversaries, 1);
  const p112 = ctx.readTable_(ss, 'Contacts', 0).find(r => r.contact_id === 'P-112');
  assert.strictEqual(p112.birthday, '03-15');
  assert.strictEqual(p112.anniversary, '10-12');
});

test('V3-04: campaign.preview & campaign.queue filter tiers/tags, protect existing & manual drafts, never auto-send', () => {
  const { ctx, ss } = makeV3Ctx('2026-12-24T10:00:00-07:00');
  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'iPhone', false);

  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-050','Chris A','Chris','801-555-0500','+18015550500','','','','iMessage','Inner Circle','','','','church friend','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00',''],
    ['P-051','Taylor B','Taylor','801-555-0501','+18015550501','','','','iMessage','Close Friends & Family','','','','work mentor','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00',''],
    ['P-052','Jamie C','Jamie','801-555-0502','+18015550502','','','','iMessage','Professional Network','','','','work peer','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00','']
  ], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    ['Q-500','P-050','holiday','hol:christmas:P-050:2026','2026-12-25','iMessage','Handcrafted Christmas msg','','manual','','pending','','2026-12-24T06:00:00-07:00','2026-12-24T06:00:00-07:00','']
  ], 1, 0);

  const prev = ctx.dispatchApiRequest_({
    action: 'campaign.preview',
    session: sess.session,
    occasion: 'christmas',
    tiers: ['A', 'B']
  });
  assert.strictEqual(prev.ok, true);
  assert.strictEqual(prev.data.match_count, 2);
  assert.strictEqual(prev.data.manual_protected_count, 1);
  assert.strictEqual(prev.data.will_queue_count, 1);

  const qRes = ctx.dispatchApiRequest_({
    action: 'campaign.queue',
    session: sess.session,
    occasion: 'christmas',
    tiers: ['A', 'B']
  });
  assert.strictEqual(qRes.ok, true);
  assert.strictEqual(qRes.data.queued, 1);
  assert.strictEqual(qRes.data.skipped_manual, 1);

  const qRes2 = ctx.dispatchApiRequest_({
    action: 'campaign.queue',
    session: sess.session,
    occasion: 'christmas',
    tiers: ['A', 'B']
  });
  assert.strictEqual(qRes2.data.queued, 0);
  assert.strictEqual(qRes2.data.skipped_existing, 1);
  assert.strictEqual(qRes2.data.skipped_manual, 1);

  const cust = ctx.dispatchApiRequest_({
    action: 'campaign.queue',
    session: sess.session,
    occasion: 'custom',
    tags: ['work'],
    custom_message: 'Hey {first_name}, happy holidays from the team!'
  });
  assert.strictEqual(cust.ok, true);
  assert.strictEqual(cust.data.queued, 2);
  const queuedRows = ctx.readTable_(ss, 'DraftQueue', 0).filter(r => cust.data.queue_ids.includes(r.queue_id));
  assert.ok(queuedRows.some(r => r.draft_text === 'Hey Taylor, happy holidays from the team!'));
  assert.strictEqual(queuedRows.every(r => r.status === 'pending' && r.draft_source === 'template'), true);
});

test('V4-01: contacts.import bulk-creates with add defaults, skips duplicates, and is idempotent', () => {
  const { ctx, ss } = makeV3Ctx('2026-12-24T10:00:00-07:00');
  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'iPhone', false);

  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-200','Alex Rivera','Alex','801-555-0200','+18015550200','','alex.rivera@example.com','','iMessage','Inner Circle','','','','','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00','']
  ], 1, 0);

  const imported = ctx.dispatchApiRequest_({
    action: 'contacts.import',
    session: sess.session,
    request_id: 'req-import-1',
    skip_existing: true,
    contacts: [
      { name: 'Alex Rivera', email: 'other@example.com' },
      { name: 'Jordan Lee', phone_raw: '801-555-0201', context_note: 'from ExampleCorp' },
      { name: 'Casey Morgan', email: 'casey.morgan@example.com' },
      { name: '' }
    ]
  });
  assert.strictEqual(imported.ok, true);
  assert.strictEqual(imported.data.created_count, 2);
  assert.strictEqual(imported.data.skipped_count, 2);
  assert.strictEqual(imported.data.created[0].contact_id, 'P-201');
  assert.strictEqual(imported.data.created[0].name, 'Jordan Lee');
  assert.strictEqual(imported.data.created[0].tier, 'Close Friends & Family');
  assert.strictEqual(imported.data.created[0].preferred_channel, 'iMessage');
  assert.strictEqual(imported.data.created[0].context_note, 'from ExampleCorp');
  assert.strictEqual(imported.data.created[1].name, 'Casey Morgan');
  assert.strictEqual(imported.data.created[1].preferred_channel, 'Gmail');

  const again = ctx.dispatchApiRequest_({
    action: 'contacts.import',
    session: sess.session,
    request_id: 'req-import-1',
    contacts: [{ name: 'Should Not Create' }]
  });
  assert.strictEqual(again.ok, true);
  assert.strictEqual(again.dup, true);
  assert.strictEqual(again.data.created_count, 2);
  const names = ctx.readTable_(ss, 'Contacts', 0).map(r => r.name).sort();
  assert.strictEqual(names.join(','), 'Alex Rivera,Casey Morgan,Jordan Lee');
});

test('V4-02: structured remember fields, tags, dated notes, and tag filter', () => {
  const { ctx, ss, draftKey } = makeV3Ctx('2026-12-31T10:00:00-07:00');
  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'iPhone', false);

  const saved = ctx.dispatchApiRequest_({
    action: 'contact.add',
    session: sess.session,
    name: 'EXAMPLE Avery Quinn',
    phone: '801-555-0404',
    spouse_name: 'Sarah',
    kids: 'Emma 8, Liam 5',
    how_we_know: 'Church ward',
    tags: ['BYU football', 'Church'],
    context_note: 'Ask about the bowl game'
  });
  assert.strictEqual(saved.ok, true);
  assert.strictEqual(saved.data.contact.spouse_name, 'Sarah');
  assert.strictEqual(saved.data.contact.kids, 'Emma 8, Liam 5');
  assert.strictEqual(saved.data.contact.spouse_kids, 'Sarah and Emma 8, Liam 5');
  assert.strictEqual(saved.data.contact.tags.join(','), 'BYU football,Church');

  const cid = saved.data.contact.contact_id;
  const noteRes = ctx.dispatchApiRequest_({
    action: 'contact.note',
    session: sess.session,
    contact_id: cid,
    note: 'Their son just left on a mission'
  });
  assert.strictEqual(noteRes.ok, true);
  assert.ok(noteRes.data.context_note.includes('[2026-12-31] Their son just left on a mission'));
  assert.strictEqual(noteRes.data.note.noted_on, '2026-12-31');

  const listed = ctx.dispatchApiRequest_({
    action: 'contacts.list',
    session: sess.session,
    tag: 'BYU football'
  });
  assert.strictEqual(listed.ok, true);
  assert.strictEqual(listed.data.contacts.length, 1);
  assert.strictEqual(listed.data.contacts[0].contact_id, cid);
  assert.ok(listed.data.tags.includes('Neighbor'));

  const got = ctx.dispatchApiRequest_({ action: 'contact.get', session: sess.session, contact_id: cid });
  assert.strictEqual(got.ok, true);
  assert.strictEqual(got.data.notes.length, 1);
  assert.strictEqual(got.data.notes[0].note_text, 'Their son just left on a mission');
  assert.strictEqual(got.data.contact.how_we_know, 'Church ward');

  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    ['Q-440', cid, 'overdue', 'overdue:' + cid + ':2026-12-31', '2026-12-31', 'iMessage', 'Hey Avery', '', 'template', '', 'pending', '', '2026-12-31T06:00:00-07:00', '2026-12-31T06:00:00-07:00', '']
  ], 1, 0);
  const pull = ctx.dispatchApiRequest_({ action: 'draft.pull', key: draftKey });
  assert.strictEqual(pull.ok, true);
  const item = pull.data.items.find(it => it.queue_id === 'Q-440');
  assert.ok(item);
  assert.strictEqual(item.spouse_name, 'Sarah');
  assert.ok(item.tags.includes('Church'));
  assert.ok(item.remember_context.includes('Sarah'));
  assert.ok(item.context_note.includes('Their son just left on a mission'));
  assert.strictEqual('phone_e164' in item, false);
  assert.strictEqual('email' in item, false);
});

test('V4-04: notes past 40 are archived, never deleted, and the app still shows the newest 40', () => {
  const { ctx, ss } = makeV3Ctx('2026-12-31T12:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-401','EXAMPLE Drew','Drew','801-555-0401','+18015550401','','drew@example.com','','iMessage','Inner Circle','','','','','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00','']
  ], 1, 0);
  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'iPhone', false);

  for (let i = 1; i <= 41; i++) {
    const res = ctx.dispatchApiRequest_({
      action: 'contact.note',
      session: sess.session,
      contact_id: 'P-401',
      note: 'EXAMPLE note ' + i
    });
    assert.strictEqual(res.ok, true);
  }

  const live = ctx.readTable_(ss, 'ContactNotes', 0).filter(r => r.contact_id === 'P-401');
  const archived = ctx.readTable_(ss, 'ContactNotesArchive', 0).filter(r => r.contact_id === 'P-401');
  assert.strictEqual(live.length, 40);
  assert.strictEqual(archived.length, 1);
  assert.strictEqual(archived[0].note_text, 'EXAMPLE note 1');
  assert.ok(archived[0].archived_at);
  assert.ok(!live.some(r => r.note_text === 'EXAMPLE note 1'));
  assert.ok(live.some(r => r.note_text === 'EXAMPLE note 41'));

  const got = ctx.dispatchApiRequest_({ action: 'contact.get', session: sess.session, contact_id: 'P-401' });
  assert.strictEqual(got.ok, true);
  assert.strictEqual(got.data.notes.length, 40);
  assert.ok(got.data.notes.some(n => n.note_text === 'EXAMPLE note 41'));
  assert.ok(!got.data.notes.some(n => n.note_text === 'EXAMPLE note 1'));
});

test('V4-03: suggestion.push uses DRAFT_KEY; Accept moves fact into notes; Dismiss stays separate', () => {
  const { ctx, ss, syncKey, draftKey } = makeV3Ctx('2026-12-31T11:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-301','EXAMPLE Blake','Blake','801-555-0301','+18015550301','','blake@example.com','','iMessage','Inner Circle','','','','','',false,'','','','','',false,'2026-01-01T00:00:00-07:00','2026-01-01T00:00:00-07:00','']
  ], 1, 0);
  const sess = ctx.mintDeviceSession_(ss, 'owner@example.com', 'iPhone', false);

  const forbidden = ctx.dispatchApiRequest_({
    action: 'suggestion.push',
    key: syncKey,
    items: [{ contact_id: 'P-301', fact_text: 'Should not write', source: 'iMessage', source_date: '2026-12-20' }]
  });
  assert.strictEqual(forbidden.ok, false);
  assert.strictEqual(forbidden.error.code, 'FORBIDDEN');

  const pushed = ctx.dispatchApiRequest_({
    action: 'suggestion.push',
    key: draftKey,
    items: [
      { contact_id: 'P-301', fact_text: 'Spouse is Jordan', field_hint: 'spouse_name', source: 'iMessage', source_date: '2026-12-20' },
      { contact_id: 'P-301', fact_text: 'Spouse is Jordan', field_hint: 'spouse_name', source: 'iMessage', source_date: '2026-12-20' },
      { contact_id: 'P-999', fact_text: 'Unknown person', source: 'Gmail', source_date: '2026-12-21' }
    ]
  });
  assert.strictEqual(pushed.ok, true);
  assert.strictEqual(pushed.data.inserted, 1);
  assert.strictEqual(pushed.data.skipped, 2);

  const got = ctx.dispatchApiRequest_({ action: 'contact.get', session: sess.session, contact_id: 'P-301' });
  assert.strictEqual(got.data.suggestions.length, 1);
  assert.strictEqual(got.data.suggestions[0].fact_text, 'Spouse is Jordan');
  assert.strictEqual(got.data.contact.spouse_name, '');

  const sid = got.data.suggestions[0].suggestion_id;
  const accepted = ctx.dispatchApiRequest_({ action: 'suggestion.accept', session: sess.session, suggestion_id: sid });
  assert.strictEqual(accepted.ok, true);
  assert.strictEqual(accepted.data.status, 'accepted');
  assert.ok(accepted.data.context_note.includes('Spouse is Jordan'));

  const after = ctx.dispatchApiRequest_({ action: 'contact.get', session: sess.session, contact_id: 'P-301' });
  assert.strictEqual(after.data.suggestions.length, 0);
  assert.strictEqual(after.data.contact.spouse_name, 'Jordan');
  assert.ok(after.data.notes.some(n => n.note_text === 'Spouse is Jordan'));

  const pushed2 = ctx.dispatchApiRequest_({
    action: 'suggestion.push',
    key: draftKey,
    contact_id: 'P-301',
    fact_text: 'Likes trail running',
    source: 'Gmail',
    source_date: '2026-12-22'
  });
  assert.strictEqual(pushed2.data.inserted, 1);
  const pending = ctx.dispatchApiRequest_({ action: 'contact.get', session: sess.session, contact_id: 'P-301' });
  const dismissId = pending.data.suggestions[0].suggestion_id;
  const dismissed = ctx.dispatchApiRequest_({ action: 'suggestion.dismiss', session: sess.session, suggestion_id: dismissId });
  assert.strictEqual(dismissed.ok, true);
  const afterDismiss = ctx.dispatchApiRequest_({ action: 'contact.get', session: sess.session, contact_id: 'P-301' });
  assert.strictEqual(afterDismiss.data.suggestions.length, 0);
  assert.ok(!String(afterDismiss.data.contact.context_note || '').includes('Likes trail running'));
});



// ---------- v5 Phase A: Manual Group Nudges & One-Card-Per-Day ----------

function makeV5Ctx(nowIso) {
  const env = makeV3Ctx(nowIso || '2027-01-01T08:00:00-07:00');
  env.ctx.setup();
  env.sess = env.sess || env.ctx.mintDeviceSession_(env.ss, 'owner@example.com', 'Test iPhone', false);
  return env;
}

function addV5Contact(ctx, ss, overrides) {
  const base = {
    contact_id: 'P-100',
    name: 'Example Contact',
    first_name: 'Example',
    phone_raw: '801-555-0100',
    phone_e164: '+18015550100',
    alt_phones_e164: '',
    email: 'ex@example.com',
    alt_emails: '',
    preferred_channel: 'iMessage',
    tier: 'Close Friends & Family',
    cadence_days_override: '',
    birthday: '',
    spouse_kids: '',
    context_note: '',
    holiday_override: '',
    muted: false,
    snoozed_until: '',
    last_touched_at: '2026-12-10T10:00:00-07:00',
    last_touched_channel: 'imessage',
    last_touched_source: 'mac_sync',
    apple_contact_id: '',
    archived: false,
    created_at: '2026-01-01T00:00:00-07:00',
    updated_at: '2026-01-01T00:00:00-07:00',
    anniversary: '',
    tags: '',
    spouse_name: '',
    kids: '',
    how_we_know: ''
  };
  const row = Object.assign(base, overrides || {});
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [ctx.rowToArray_('Contacts', row)], 1, 0);
}

test('V5-A1: setup() v4->v5 migration is idempotent, preserves existing data, and throws SCHEMA on col 16 mismatch', () => {
  const { ss, ctx } = makeV3Ctx('2027-01-01T08:00:00-07:00');
  // Pre-existing row in DraftQueue before migration
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    ['Q-PRE','P-001','overdue','overdue:P-001:2026-12-30','2026-12-30','iMessage','Hello','','template','','pending','','2026-12-30T06:00:00-07:00','2026-12-30T06:00:00-07:00','']
  ], 1, 0);

  ctx.setup();
  assert.ok(ss.getSheetByName('GroupNudges'));
  assert.strictEqual(ss.getSheetByName('DraftQueue').getRange(1, 16).getValue(), 'nudge_id');
  assert.strictEqual(ctx.readTable_(ss, 'DraftQueue', 0).length, 1);

  // Running setup() a second time changes nothing and preserves data
  ctx.setup();
  assert.strictEqual(ctx.readTable_(ss, 'DraftQueue', 0).length, 1);
  assert.strictEqual(ctx.readTable_(ss, 'DraftQueue', 0)[0].queue_id, 'Q-PRE');

  // Corrupt col 16 header -> throws SCHEMA
  ss.getSheetByName('DraftQueue').getRange(1, 16).setValue('wrong_header');
  let threw = false;
  try {
    ctx.ensureV5Schema_(ss);
  } catch (err) {
    threw = err.crmCode === 'SCHEMA';
  }
  assert.strictEqual(threw, true);
});

test('V5-A2: AC-G1 exact TagCatalog match (6-person tag -> 6 individual drafts, no substring note match, non-catalog rejected)', () => {
  const { ss, ctx, sess } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  for (let i = 1; i <= 6; i++) {
    addV5Contact(ctx, ss, {
      contact_id: 'P-G' + i,
      name: 'Coug Fan ' + i,
      first_name: 'Fan' + i,
      phone_e164: '+1801555010' + i,
      tags: i === 2 ? 'byu football, Neighbor' : 'BYU football',
      last_touched_at: '2026-12-0' + i + 'T10:00:00-07:00'
    });
  }
  // Substring in notes ONLY (no tag) -> must NOT match groupMembers_
  addV5Contact(ctx, ss, {
    contact_id: 'P-SUB',
    name: 'Note Only',
    first_name: 'NoteOnly',
    context_note: 'Loves BYU football games',
    tags: 'Work'
  });

  // Non-catalog tag rejected
  const badTag = ctx.dispatchApiRequest_({ action: 'group.preview', session: sess.session, tag: 'UnknownTag', reason: 'game_win' });
  assert.strictEqual(badTag.ok, false);
  assert.strictEqual(badTag.error.code, 'VALIDATION');

  // Exact case-insensitive catalog tag preview
  const prev = ctx.dispatchApiRequest_({
    action: 'group.preview',
    session: sess.session,
    tag: 'byu football',
    reason: 'game_win',
    reason_text: '28-24 over Utah'
  });
  assert.strictEqual(prev.ok, true);
  assert.strictEqual(prev.data.tag, 'BYU football');
  assert.strictEqual(prev.data.members.length, 6);
  assert.strictEqual(prev.data.members.some(m => m.contact_id === 'P-SUB'), false);

  // Queue creates 6 individual DraftQueue rows with nudge_id and group:<id>:<cid> keys
  const qRes = ctx.dispatchApiRequest_({
    action: 'group.queue',
    session: sess.session,
    tag: 'byu football',
    reason: 'game_win',
    reason_text: '28-24 over Utah'
  });
  assert.strictEqual(qRes.ok, true);
  assert.strictEqual(qRes.data.queued_count, 6);
  assert.strictEqual(qRes.data.queue_ids.length, 6);
  assert.ok(qRes.data.nudge_id.startsWith('G-'));

  const qRows = ctx.readTable_(ss, 'DraftQueue', 0).filter(r => r.nudge_id === qRes.data.nudge_id);
  assert.strictEqual(qRows.length, 6);
  qRows.forEach(r => {
    assert.strictEqual(r.trigger_type, 'group');
    assert.strictEqual(r.trigger_key, 'group:' + qRes.data.nudge_id + ':' + r.contact_id);
    assert.ok(r.draft_text.includes('28-24 over Utah'));
  });
});

test('V5-A3: AC-G2 skips (recent touch 2d ago, snoozed, open card, no_channel) & muted/archived excluded completely', () => {
  const { ss, ctx, sess } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-ELIG', name: 'Eligible A', first_name: 'Elig', tags: 'BYU football', last_touched_at: '2026-12-10T10:00:00-07:00' });
  addV5Contact(ctx, ss, { contact_id: 'P-REC', name: 'Recent B', first_name: 'Recent', tags: 'BYU football', last_touched_at: '2026-12-30T10:00:00-07:00' }); // 2d ago
  addV5Contact(ctx, ss, { contact_id: 'P-SNZ', name: 'Snoozed C', first_name: 'Snoozed', tags: 'BYU football', snoozed_until: '2027-01-10' });
  addV5Contact(ctx, ss, { contact_id: 'P-CARD', name: 'HasCard D', first_name: 'HasCard', tags: 'BYU football' });
  addV5Contact(ctx, ss, { contact_id: 'P-NOCH', name: 'NoChan E', first_name: 'NoChan', phone_raw: '', phone_e164: '', email: '', tags: 'BYU football' });
  addV5Contact(ctx, ss, { contact_id: 'P-MUTE', name: 'Muted F', first_name: 'Muted', muted: true, tags: 'BYU football' });
  addV5Contact(ctx, ss, { contact_id: 'P-ARCH', name: 'Archived G', first_name: 'Archived', archived: true, tags: 'BYU football' });

  // Open overdue card for P-CARD
  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [ctx.rowToArray_('DraftQueue', {
    queue_id: 'Q-OV-CARD', contact_id: 'P-CARD', trigger_type: 'overdue', trigger_key: 'overdue:P-CARD:2027-01-01',
    due_date: '2027-01-01', channel: 'iMessage', draft_text: 'Template overdue', draft_subject: '',
    draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
    created_at: '2027-01-01T06:00:00-07:00', updated_at: '2027-01-01T06:00:00-07:00', closed_reason: '', nudge_id: ''
  })], 1, 0);

  const prev = ctx.dispatchApiRequest_({ action: 'group.preview', session: sess.session, tag: 'BYU football', reason: 'check_in' });
  assert.strictEqual(prev.ok, true);
  assert.strictEqual(prev.data.members.length, 1);
  assert.strictEqual(prev.data.members[0].contact_id, 'P-ELIG');
  assert.strictEqual(prev.data.skipped.length, 4);

  const rec = prev.data.skipped.find(s => s.contact_id === 'P-REC');
  assert.strictEqual(rec.reason, 'recent_touch');
  assert.strictEqual(rec.can_add_back, true);

  const snz = prev.data.skipped.find(s => s.contact_id === 'P-SNZ');
  assert.strictEqual(snz.reason, 'snoozed');
  assert.strictEqual(snz.can_add_back, true);

  const card = prev.data.skipped.find(s => s.contact_id === 'P-CARD');
  assert.strictEqual(card.reason, 'has_card');
  assert.strictEqual(card.can_add_back, true);

  const noch = prev.data.skipped.find(s => s.contact_id === 'P-NOCH');
  assert.strictEqual(noch.reason, 'no_channel');
  assert.strictEqual(noch.can_add_back, false);

  // Muted & archived never appear
  assert.strictEqual(prev.data.skipped.some(s => s.contact_id === 'P-MUTE' || s.contact_id === 'P-ARCH'), false);

  // Queue with include_ids including P-REC and P-MUTE -> P-REC added, P-MUTE ignored
  const qRes = ctx.dispatchApiRequest_({
    action: 'group.queue', session: sess.session, tag: 'BYU football', reason: 'check_in',
    include_ids: ['P-REC', 'P-MUTE', 'P-ARCH']
  });
  assert.strictEqual(qRes.ok, true);
  assert.strictEqual(qRes.data.queued_count, 2);

  // Direct group.add_back for muted contact rejected
  const addMute = ctx.dispatchApiRequest_({ action: 'group.add_back', session: sess.session, nudge_id: qRes.data.nudge_id, contact_id: 'P-MUTE' });
  assert.strictEqual(addMute.ok, false);
  assert.strictEqual(addMute.error.code, 'VALIDATION');
});

test('V5-A4: AC-G3 idempotency & 15-cap Show more pagination', () => {
  const { ss, ctx, sess } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  for (let i = 1; i <= 18; i++) {
    addV5Contact(ctx, ss, {
      contact_id: 'P-M' + String(i).padStart(2, '0'),
      name: 'Member ' + String(i).padStart(2, '0'),
      first_name: 'Mem' + i,
      phone_e164: '+180155510' + String(i).padStart(2, '0'),
      tags: 'Church',
      last_touched_at: '2026-11-' + String(i).padStart(2, '0') + 'T10:00:00-07:00'
    });
  }

  const prev1 = ctx.dispatchApiRequest_({ action: 'group.preview', session: sess.session, tag: 'Church', reason: 'check_in', offset: 0 });
  assert.strictEqual(prev1.ok, true);
  assert.strictEqual(prev1.data.members.length, 15);
  assert.strictEqual(prev1.data.more_count, 3);

  // Queue first 15
  const q1 = ctx.dispatchApiRequest_({ action: 'group.queue', session: sess.session, tag: 'Church', reason: 'check_in', offset: 0 });
  assert.strictEqual(q1.ok, true);
  assert.strictEqual(q1.data.queued_count, 15);

  // Same nudge started again same day -> reuses nudge_id and queues the remaining 3, never duplicating first 15
  const q2 = ctx.dispatchApiRequest_({ action: 'group.queue', session: sess.session, tag: 'Church', reason: 'check_in', offset: 0 });
  assert.strictEqual(q2.ok, true);
  assert.strictEqual(q2.data.nudge_id, q1.data.nudge_id);
  assert.strictEqual(q2.data.queued_count, 3);

  // Third call -> 0 new rows, 0 duplicates
  const q3 = ctx.dispatchApiRequest_({ action: 'group.queue', session: sess.session, tag: 'Church', reason: 'check_in', offset: 0 });
  assert.strictEqual(q3.ok, true);
  assert.strictEqual(q3.data.nudge_id, q1.data.nudge_id);
  assert.strictEqual(q3.data.queued_count, 0);

  const allGroupRows = ctx.readTable_(ss, 'DraftQueue', 0).filter(r => r.nudge_id === q1.data.nudge_id);
  assert.strictEqual(allGroupRows.length, 18);
});

test('V5-A5: AC-G4 expiry — expires_on = created_on + 3; visible on day+2, expired on day+3', () => {
  const { ss, ctx, sess } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-EXP1', name: 'Exp One', first_name: 'Exp1', tags: 'Neighbor' });
  addV5Contact(ctx, ss, { contact_id: 'P-EXP2', name: 'Exp Two', first_name: 'Exp2', tags: 'Neighbor' });

  const qRes = ctx.dispatchApiRequest_({ action: 'group.queue', session: sess.session, tag: 'Neighbor', reason: 'holiday', reason_text: 'New Year' });
  assert.strictEqual(qRes.ok, true);
  assert.strictEqual(qRes.data.nudge.created_on, '2027-01-01');
  assert.strictEqual(qRes.data.nudge.expires_on, '2027-01-04');

  // Day +2 (2027-01-03): still open on Today
  ctx.nowDate_ = () => new Date('2027-01-03T10:00:00-07:00');
  const tDay2 = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session });
  assert.strictEqual(tDay2.data.items.filter(i => i.nudge_id === qRes.data.nudge_id).length, 2);

  // Day +3 (2027-01-04): expires on today.get refresh
  ctx.nowDate_ = () => new Date('2027-01-04T07:00:00-07:00');
  const tDay3 = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session });
  assert.strictEqual(tDay3.data.items.filter(i => i.nudge_id === qRes.data.nudge_id).length, 0);

  const qRows = ctx.readTable_(ss, 'DraftQueue', 0).filter(r => r.nudge_id === qRes.data.nudge_id);
  assert.strictEqual(qRows.every(r => r.status === 'expired' && r.closed_reason === 'expired_3d'), true);
  const nudges = ctx.readTable_(ss, 'GroupNudges', 0);
  assert.strictEqual(nudges[0].status, 'expired');
});

test('V5-A6: AC-S1 one-card-per-person-per-day priority & DF-2 add-back supersedes only unedited pending overdue', () => {
  const { ss, ctx, sess } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-OV-PEND', name: 'Pending Overdue', first_name: 'Pend', tags: 'Work' });
  addV5Contact(ctx, ss, { contact_id: 'P-OV-MAN', name: 'Manual Overdue', first_name: 'Man', tags: 'Work' });
  addV5Contact(ctx, ss, { contact_id: 'P-BDAY', name: 'Birthday Person', first_name: 'Bday', tags: 'Work' });

  ctx.appendRowsSafe_(ss.getSheetByName('DraftQueue'), [
    ctx.rowToArray_('DraftQueue', {
      queue_id: 'Q-PEND', contact_id: 'P-OV-PEND', trigger_type: 'overdue', trigger_key: 'overdue:P-OV-PEND:2027-01-01',
      due_date: '2027-01-01', channel: 'iMessage', draft_text: 'Template', draft_subject: '',
      draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
      created_at: '2027-01-01T06:00:00-07:00', updated_at: '2027-01-01T06:00:00-07:00', closed_reason: '', nudge_id: ''
    }),
    ctx.rowToArray_('DraftQueue', {
      queue_id: 'Q-MAN', contact_id: 'P-OV-MAN', trigger_type: 'overdue', trigger_key: 'overdue:P-OV-MAN:2027-01-01',
      due_date: '2027-01-01', channel: 'iMessage', draft_text: 'My custom manual draft', draft_subject: '',
      draft_source: 'manual', gmail_draft_id: '', status: 'pending', snoozed_until: '',
      created_at: '2027-01-01T06:00:00-07:00', updated_at: '2027-01-01T06:00:00-07:00', closed_reason: '', nudge_id: ''
    }),
    ctx.rowToArray_('DraftQueue', {
      queue_id: 'Q-BD', contact_id: 'P-BDAY', trigger_type: 'birthday', trigger_key: 'birthday:P-BDAY:2027',
      due_date: '2027-01-01', channel: 'iMessage', draft_text: 'Happy Birthday!', draft_subject: '',
      draft_source: 'template', gmail_draft_id: '', status: 'pending', snoozed_until: '',
      created_at: '2027-01-01T06:00:00-07:00', updated_at: '2027-01-01T06:00:00-07:00', closed_reason: '', nudge_id: ''
    })
  ], 1, 0);

  // Add back all three into a Work group nudge
  const qRes = ctx.dispatchApiRequest_({
    action: 'group.queue', session: sess.session, tag: 'Work', reason: 'check_in',
    include_ids: ['P-OV-PEND', 'P-OV-MAN', 'P-BDAY']
  });
  assert.strictEqual(qRes.ok, true);
  assert.strictEqual(qRes.data.queued_count, 3);

  const qRows = ctx.readTable_(ss, 'DraftQueue', 0);
  // 1) Unedited pending overdue was closed as superseded
  assert.strictEqual(qRows.find(r => r.queue_id === 'Q-PEND').status, 'superseded');
  // 2) Manual-edited overdue was NOT closed (preserved)
  assert.strictEqual(qRows.find(r => r.queue_id === 'Q-MAN').status, 'pending');
  // 3) Birthday was NOT closed
  assert.strictEqual(qRows.find(r => r.queue_id === 'Q-BD').status, 'pending');

  // Today shows strictly ONE card per contact (AC-S1):
  // P-OV-PEND -> group; P-OV-MAN -> group (rank 3 > overdue rank 4); P-BDAY -> birthday (rank 1 > group rank 3)
  const today = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session });
  assert.strictEqual(today.data.items.length, 3);
  const byCid = {};
  today.data.items.forEach(it => {
    assert.strictEqual(Boolean(byCid[it.contact_id]), false, 'Duplicate card on Today for ' + it.contact_id);
    byCid[it.contact_id] = it;
  });
  assert.strictEqual(byCid['P-OV-PEND'].trigger_type, 'group');
  assert.strictEqual(byCid['P-OV-MAN'].trigger_type, 'group');
  assert.strictEqual(byCid['P-BDAY'].trigger_type, 'birthday');
});

test('V5-A7: group.update_member, group.add_back, group.close, touch logging, draft.pull metadata, RBAC', () => {
  const { ss, ctx, sess, syncKey, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-U1', name: 'User One', first_name: 'One', tags: 'College' });
  addV5Contact(ctx, ss, { contact_id: 'P-U2', name: 'User Two', first_name: 'Two', tags: 'College' });

  // RBAC: sync & draftbot cannot call group.*
  assert.strictEqual(ctx.dispatchApiRequest_({ action: 'group.preview', key: syncKey, tag: 'College', reason: 'check_in' }).error.code, 'FORBIDDEN');
  assert.strictEqual(ctx.dispatchApiRequest_({ action: 'group.preview', key: draftKey, tag: 'College', reason: 'check_in' }).error.code, 'FORBIDDEN');

  const qRes = ctx.dispatchApiRequest_({ action: 'group.queue', session: sess.session, tag: 'College', reason: 'game_win', reason_text: 'Big win' });
  const qid1 = qRes.data.queue_ids[0];
  const qid2 = qRes.data.queue_ids[1];

  // draft.pull returns tag, reason, reason_text on pending group items
  const pull = ctx.dispatchApiRequest_({ action: 'draft.pull', key: draftKey });
  assert.strictEqual(pull.ok, true);
  const gItem = pull.data.items.find(i => i.queue_id === qid1);
  assert.strictEqual(gItem.tag, 'College');
  assert.strictEqual(gItem.reason, 'game_win');
  assert.strictEqual(gItem.reason_text, 'Big win');

  // Edit member
  const edOk = ctx.dispatchApiRequest_({ action: 'group.update_member', session: sess.session, queue_id: qid1, member_action: 'edit', draft_text: 'Edited group text!' });
  assert.strictEqual(edOk.ok, true);
  assert.strictEqual(edOk.data.draft_source, 'manual');

  // Opening a draft does NOT log a touch
  const touchesBefore = ctx.readTable_(ss, 'TouchLog', 0).length;
  const openRes = ctx.dispatchApiRequest_({ action: 'queue.opened', session: sess.session, queue_id: qid1 });
  assert.strictEqual(openRes.ok, true);
  assert.strictEqual(ctx.readTable_(ss, 'TouchLog', 0).length, touchesBefore);

  // Marking sent DOES log a touch
  const sentRes = ctx.dispatchApiRequest_({ action: 'queue.mark_sent', session: sess.session, queue_id: qid1 });
  assert.strictEqual(sentRes.ok, true);
  assert.strictEqual(ctx.readTable_(ss, 'TouchLog', 0).length, touchesBefore + 1);

  // Skip qid2 does NOT log a touch, closes nudge as done
  const skipRes = ctx.dispatchApiRequest_({ action: 'group.update_member', session: sess.session, queue_id: qid2, member_action: 'skip' });
  assert.strictEqual(skipRes.ok, true);
  assert.strictEqual(skipRes.data.closed_reason, 'group_skipped');
  assert.strictEqual(ctx.readTable_(ss, 'TouchLog', 0).length, touchesBefore + 1);
  assert.strictEqual(ctx.readTable_(ss, 'GroupNudges', 0)[0].status, 'done');

  // Undo restores qid2 and reopens nudge
  const undoRes = ctx.dispatchApiRequest_({ action: 'queue.undo', session: sess.session, queue_id: qid2 });
  assert.strictEqual(undoRes.ok, true);
  assert.strictEqual(undoRes.data.status, 'pending');
  assert.strictEqual(ctx.readTable_(ss, 'GroupNudges', 0)[0].status, 'open');

  // group.close closes remaining open rows as group_closed
  const closeRes = ctx.dispatchApiRequest_({ action: 'group.close', session: sess.session, nudge_id: qRes.data.nudge_id });
  assert.strictEqual(closeRes.ok, true);
  assert.strictEqual(closeRes.data.closed_count, 1);
  assert.strictEqual(ctx.readTable_(ss, 'GroupNudges', 0)[0].status, 'done');

  // group.add_back reopens dismissed member
  const addBack = ctx.dispatchApiRequest_({ action: 'group.add_back', session: sess.session, nudge_id: qRes.data.nudge_id, contact_id: 'P-U2' });
  assert.strictEqual(addBack.ok, true);
  assert.strictEqual(addBack.data.reopened, true);
  assert.strictEqual(ctx.readTable_(ss, 'GroupNudges', 0)[0].status, 'open');
});




// ---------- v5 Phase B: Manual Life-Event Nudges (AC-L1 .. AC-L5) ----------

test('V5-B1: setup() Phase B migration is idempotent, creates LifeEvents & DraftQueue col 17 event_id, throws SCHEMA on mismatch', () => {
  const { ss, ctx } = makeV3Ctx('2027-01-01T08:00:00-07:00');
  ctx.setup();
  assert.ok(ss.getSheetByName('LifeEvents'));
  assert.strictEqual(ss.getSheetByName('DraftQueue').getRange(1, 17).getValue(), 'event_id');
  // Second run changes nothing
  ctx.setup();
  assert.strictEqual(ss.getSheetByName('DraftQueue').getRange(1, 17).getValue(), 'event_id');
  // Header mismatch throws SCHEMA
  ss.getSheetByName('DraftQueue').getRange(1, 17).setValue('bad_col');
  let threw = false;
  try { ctx.ensureV5Schema_(ss); } catch (e) { threw = e.crmCode === 'SCHEMA'; }
  assert.strictEqual(threw, true);
});

test('V5-B2: AC-L1 & AC-L3 Mission event dated 2026-10-01 fires on 2026-11-01, 2027-01-01, 2027-10-01, and homecoming once each; Done advances & closes on last', () => {
  const { ss, ctx, sess } = makeV5Ctx('2026-10-02T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-MIS', name: 'EXAMPLE Ric', first_name: 'Ric', holiday_override: 'NONE', last_touched_at: '2026-10-01T10:00:00-07:00' });

  const saved = ctx.dispatchApiRequest_({
    action: 'life.save', session: sess.session,
    contact_id: 'P-MIS', kind: 'mission', label: 'Josh mission to Brazil',
    event_date: '2026-10-01', missionary_type: 'elder'
  });
  assert.strictEqual(saved.ok, true);
  const ev = saved.data.event;
  assert.strictEqual(ev.checkin_n, 1);
  assert.strictEqual(ev.next_checkin_on, '2026-11-01');
  assert.strictEqual(ev.schedule.map(s => s.date).join(','), '2026-11-01,2027-01-01,2027-10-01,2028-10-01');

  const expectedDates = ['2026-11-01', '2027-01-01', '2027-10-01', '2028-10-01'];
  for (let idx = 0; idx < expectedDates.length; idx++) {
    const dt = expectedDates[idx];
    ctx.nowDate_ = () => new Date(dt + 'T07:00:00-07:00');
    const sCur = ctx.mintDeviceSession_(ss, 'owner@example.com', 'Test iPhone', false);
    ctx.dispatchApiRequest_({ action: 'queue.build', session: sCur.session, override_date: dt + 'T07:00:00-07:00' });
    // Running queue.build a second time the same day creates zero duplicates
    ctx.dispatchApiRequest_({ action: 'queue.build', session: sCur.session, override_date: dt + 'T07:00:00-07:00' });

    const today = ctx.dispatchApiRequest_({ action: 'today.get', session: sCur.session });
    const lifeCards = today.data.items.filter(it => it.contact_id === 'P-MIS' && it.trigger_type === 'life_event');
    assert.strictEqual(lifeCards.length, 1, 'Expected 1 life card on ' + dt);
    assert.strictEqual(lifeCards[0].life_event.checkin_n, idx + 1);

    // Done advances check-in without logging a touch (AC-L3)
    const touchesBefore = ctx.readTable_(ss, 'TouchLog', 0).length;
    const doneRes = ctx.dispatchApiRequest_({ action: 'life.done', session: sCur.session, queue_id: lifeCards[0].queue_id, override_date: dt + 'T08:00:00-07:00' });
    assert.strictEqual(doneRes.ok, true);
    assert.strictEqual(ctx.readTable_(ss, 'TouchLog', 0).length, touchesBefore);
    if (idx < expectedDates.length - 1) {
      assert.strictEqual(doneRes.data.event.checkin_n, idx + 2);
      assert.strictEqual(doneRes.data.event.next_checkin_on, expectedDates[idx + 1]);
      assert.strictEqual(doneRes.data.event.status, 'active');
    } else {
      assert.strictEqual(doneRes.data.event.status, 'done');
      assert.strictEqual(doneRes.data.event.next_checkin_on, '');
    }
  }
});

test('V5-B3: AC-L2 Snooze +1w keeps same checkin_n, hides until +7d, does not set contact snoozed_until', () => {
  const { ss, ctx, sess } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-SNZ-L', name: 'EXAMPLE Sam', first_name: 'Sam', holiday_override: 'NONE', last_touched_at: '2026-12-20T10:00:00-07:00' });

  ctx.dispatchApiRequest_({
    action: 'life.save', session: sess.session,
    contact_id: 'P-SNZ-L', kind: 'job', label: 'New VP role', event_date: '2026-12-01'
  });
  ctx.dispatchApiRequest_({ action: 'queue.build', session: sess.session, override_date: '2027-01-01T08:00:00-07:00' });
  const t1 = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session });
  const card = t1.data.items.find(it => it.contact_id === 'P-SNZ-L');
  assert.ok(card);
  assert.strictEqual(card.life_event.checkin_n, 1);

  const snz = ctx.dispatchApiRequest_({ action: 'life.snooze', session: sess.session, queue_id: card.queue_id, period: '1w', override_date: '2027-01-01T08:00:00-07:00' });
  assert.strictEqual(snz.ok, true);
  assert.strictEqual(snz.data.snoozed_until, '2027-01-08');

  // Contact snoozed_until stays blank
  const cRow = ctx.readTable_(ss, 'Contacts', 0).find(c => c.contact_id === 'P-SNZ-L');
  assert.strictEqual(String(cRow.snoozed_until || ''), '');

  // Hidden on Jan 7
  ctx.nowDate_ = () => new Date('2027-01-07T08:00:00-07:00');
  ctx.refreshCalc_(ss);
  assert.strictEqual(ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session }).data.items.some(it => it.contact_id === 'P-SNZ-L'), false);

  // Reappears on Jan 8 with same checkin_n = 1
  ctx.nowDate_ = () => new Date('2027-01-08T08:00:00-07:00');
  ctx.refreshCalc_(ss);
  const t8 = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session }).data.items.find(it => it.contact_id === 'P-SNZ-L');
  assert.ok(t8);
  assert.strictEqual(t8.life_event.checkin_n, 1);
});

test('V5-B4: AC-L4 Birthday + life event same day shows ONLY birthday; life event shows next day', () => {
  const { ss, ctx, sess } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-BDL', name: 'EXAMPLE Dana', first_name: 'Dana', birthday: '1990-01-01', last_touched_at: '2026-12-20T10:00:00-07:00' });

  ctx.dispatchApiRequest_({
    action: 'life.save', session: sess.session,
    contact_id: 'P-BDL', kind: 'move', label: 'Moved to Provo', event_date: '2026-12-18'
  });
  ctx.dispatchApiRequest_({ action: 'queue.build', session: sess.session, override_date: '2027-01-01T08:00:00-07:00' });

  const t1 = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session }).data.items.filter(it => it.contact_id === 'P-BDL');
  assert.strictEqual(t1.length, 1);
  assert.strictEqual(t1[0].trigger_type, 'birthday');

  // Next day (Jan 2): birthday expires, life event fires!
  ctx.nowDate_ = () => new Date('2027-01-02T08:00:00-07:00');
  ctx.dispatchApiRequest_({ action: 'queue.build', session: sess.session, override_date: '2027-01-02T08:00:00-07:00' });
  const t2 = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session }).data.items.filter(it => it.contact_id === 'P-BDL');
  assert.strictEqual(t2.length, 1);
  assert.strictEqual(t2[0].trigger_type, 'life_event');
});

test('V5-B5: AC-L5 Gentle tone for loss & illness — 5 loss samples have 0 exclamation points; draft.propose strips ! on gentle rows', () => {
  const { ss, ctx, sess, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  for (let i = 1; i <= 5; i++) {
    const cid = 'P-LOSS-' + i;
    addV5Contact(ctx, ss, { contact_id: cid, name: 'EXAMPLE Friend ' + i, first_name: 'Friend' + i, holiday_override: 'NONE', last_touched_at: '2026-12-20T10:00:00-07:00' });
    const s = ctx.dispatchApiRequest_({
      action: 'life.save', session: sess.session,
      contact_id: cid, kind: 'loss', label: 'Passing of father ' + i, event_date: '2026-12-25'
    });
    assert.strictEqual(s.data.event.tone, 'gentle');
  }
  ctx.dispatchApiRequest_({ action: 'queue.build', session: sess.session, override_date: '2027-01-01T08:00:00-07:00' });

  const pull = ctx.dispatchApiRequest_({ action: 'draft.pull', key: draftKey });
  assert.strictEqual(pull.ok, true);
  const lossItems = pull.data.items.filter(it => it.life_event_kind === 'loss');
  assert.strictEqual(lossItems.length, 5);
  lossItems.forEach(it => {
    assert.strictEqual(it.tone, 'gentle');
    assert.strictEqual(it.current_draft_text.includes('!'), false, 'Gentle loss draft must not have !: ' + it.current_draft_text);
  });

  // draft.propose strips ! from gentle rows
  const prop = ctx.dispatchApiRequest_({
    action: 'draft.propose', key: draftKey,
    items: [{ queue_id: lossItems[0].queue_id, draft_text: 'Thinking of you!! Sending peace!' }]
  });
  assert.strictEqual(prop.ok, true);
  const qRow = ctx.readTable_(ss, 'DraftQueue', 0).find(q => q.queue_id === lossItems[0].queue_id);
  assert.strictEqual(qRow.draft_text.includes('!'), false);
});

test('V5-B6: Synced incoming & outgoing touches NEVER auto-close life_event; talked_recently flag set; Promise weekly; End; Undo; RBAC', () => {
  const { ss, ctx, sess, syncKey, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-PROM', name: 'EXAMPLE Jordan', first_name: 'Jordan', holiday_override: 'NONE', last_touched_at: '2026-12-20T10:00:00-07:00' });

  // RBAC: sync & draftbot forbidden from life.*
  assert.strictEqual(ctx.dispatchApiRequest_({ action: 'life.list', key: syncKey }).error.code, 'FORBIDDEN');
  assert.strictEqual(ctx.dispatchApiRequest_({ action: 'life.list', key: draftKey }).error.code, 'FORBIDDEN');

  const saved = ctx.dispatchApiRequest_({
    action: 'life.save', session: sess.session,
    contact_id: 'P-PROM', kind: 'promise', label: 'Send Jordan that book', event_date: '2026-12-29'
  });
  assert.strictEqual(saved.data.event.next_checkin_on, '2027-01-01');

  ctx.dispatchApiRequest_({ action: 'queue.build', session: sess.session, override_date: '2027-01-01T08:00:00-07:00' });
  const qid = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session }).data.items.find(it => it.contact_id === 'P-PROM').queue_id;

  // Mark opened then sync BOTH incoming and outgoing touches -> life card MUST stay open!
  ctx.dispatchApiRequest_({ action: 'queue.opened', session: sess.session, queue_id: qid });
  ctx.dispatchApiRequest_({
    action: 'sync.push_touches', key: syncKey,
    touches: [
      { contact_id: 'P-PROM', touched_at: '2027-01-01T09:00:00-07:00', channel: 'imessage', direction: 'in', source: 'mac_sync', dedupe_key: 'in-1' },
      { contact_id: 'P-PROM', touched_at: '2027-01-01T09:05:00-07:00', channel: 'imessage', direction: 'out', source: 'mac_sync', dedupe_key: 'out-1' }
    ]
  });
  const afterTouch = ctx.dispatchApiRequest_({ action: 'today.get', session: sess.session }).data.items.find(it => it.queue_id === qid);
  assert.ok(afterTouch, 'Life card must NOT auto-close after synced touches');
  assert.strictEqual(afterTouch.talked_recently, true);

  // contact.get includes active life_events
  const cGet = ctx.dispatchApiRequest_({ action: 'contact.get', session: sess.session, contact_id: 'P-PROM' });
  assert.strictEqual(cGet.data.life_events.length, 1);

  // Promise Done schedules next weekly check-in (+7d -> 2027-01-08)
  const done1 = ctx.dispatchApiRequest_({ action: 'life.done', session: sess.session, queue_id: qid, override_date: '2027-01-01T10:00:00-07:00' });
  assert.strictEqual(done1.data.event.checkin_n, 2);
  assert.strictEqual(done1.data.event.next_checkin_on, '2027-01-08');

  // Undo restores queue row AND previous checkin_n=1 & next_checkin_on='2027-01-01'
  const undo = ctx.dispatchApiRequest_({ action: 'queue.undo', session: sess.session, queue_id: qid });
  assert.strictEqual(undo.ok, true);
  const evRestored = ctx.dispatchApiRequest_({ action: 'life.list', session: sess.session, contact_id: 'P-PROM' }).data.events[0];
  assert.strictEqual(evRestored.checkin_n, 1);
  assert.strictEqual(evRestored.next_checkin_on, '2027-01-01');

  // End closes event and queue row as life_ended
  const ended = ctx.dispatchApiRequest_({ action: 'life.end', session: sess.session, event_id: saved.data.event.event_id });
  assert.strictEqual(ended.ok, true);
  assert.strictEqual(ended.data.status, 'ended');
  assert.strictEqual(ctx.dispatchApiRequest_({ action: 'life.list', session: sess.session, contact_id: 'P-PROM' }).data.events.length, 0);
});



// ── Phase C: AI Life-Event Suggestions + Natural Templates ─────────────────

test('V5-C1: ensureV5Schema_ appends NoteSuggestions Phase C columns idempotently', () => {
  const { ctx, ss } = makeV5Ctx();
  ctx.setup();
  ctx.setup();
  const nsSh = ss.getSheetByName('NoteSuggestions');
  const headers = nsSh.getRange(1, 1, 1, 14).getValues()[0];
  assert.deepStrictEqual(headers.slice(9, 14), ['event_type', 'event_date', 'checkin_offsets', 'source_ref', 'dedupe_key']);
});

test('V5-C2: life.extract_pull RBAC, archived+active notes, RecentContext, zero phone/email', () => {
  const { ctx, ss, sess, syncKey, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-001', name: 'EXAMPLE Sam', first_name: 'Sam', phone_raw: '801-555-0101', phone_e164: '+18015550101', email: 'sam@example.com' });
  addV5Contact(ctx, ss, { contact_id: 'P-002', name: 'EXAMPLE Alex', first_name: 'Alex', phone_raw: '801-555-0102', phone_e164: '+18015550102', email: 'alex@example.com' });

  // RBAC: Camron session and SYNC_KEY are FORBIDDEN
  const rCam = ctx.dispatchApiRequest_({ action: 'life.extract_pull', session: sess.session });
  assert.strictEqual(rCam.ok, false);
  assert.strictEqual(rCam.error.code, 'FORBIDDEN');
  const rSync = ctx.dispatchApiRequest_({ action: 'life.extract_pull', key: syncKey });
  assert.strictEqual(rSync.ok, false);
  assert.strictEqual(rSync.error.code, 'FORBIDDEN');

  // Add an archived note (within 3 days) for P-001 and RecentContext for P-002
  const archSh = ss.getSheetByName('ContactNotesArchive');
  ctx.appendRowsSafe_(archSh, [['N-arch1', 'P-001', '2026-12-30', 'Started new job at Wasatch', '2026-12-30T10:00:00-07:00', '2026-12-31T08:00:00-07:00']], 1, 0);
  const rcSh = ss.getSheetByName('RecentContext');
  ctx.appendRowsSafe_(rcSh, [['C-rc1', 'P-002', 'Gmail', 'in', '2026-12-31T09:00:00-07:00', 'Baby arrived Tuesday!', 'Big news']], 1, 0);

  const rBot = ctx.dispatchApiRequest_({ action: 'life.extract_pull', draft_key: draftKey });
  assert.strictEqual(rBot.ok, true, JSON.stringify(rBot));
  assert.strictEqual(rBot.data.daily_cap, 5);
  assert.strictEqual(rBot.data.remaining_today, 5);

  const p1 = rBot.data.contacts.find((c) => c.contact_id === 'P-001');
  const p2 = rBot.data.contacts.find((c) => c.contact_id === 'P-002');
  assert.ok(p1, 'P-001 with archived note should be returned');
  assert.strictEqual(p1.recent_notes.some((n) => n.note_id === 'N-arch1' && n.archived === true), true);
  assert.ok(p2, 'P-002 with RecentContext should be returned');
  assert.strictEqual(p2.recent_context.length >= 1, true);

  // Privacy: NO phone or email anywhere in payload
  const rawJson = JSON.stringify(rBot.data);
  assert.strictEqual(rawJson.includes('phone_e164'), false);
  assert.strictEqual(rawJson.includes('phone_raw'), false);
  assert.strictEqual(rawJson.includes('email'), false);
  assert.strictEqual(rawJson.includes('+1801'), false);
  assert.strictEqual(rawJson.includes('@example.com'), false);
});

test('V5-C3: suggestion.push life_event validation, AC-C2 dedupe across ALL statuses, and 5/day cap', () => {
  const { ctx, ss, sess, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-001', name: 'EXAMPLE Sam', first_name: 'Sam' });

  // Invalid event_type and invalid event_date must be rejected (not blanked)
  const rBad = ctx.dispatchApiRequest_({
    action: 'suggestion.push',
    draft_key: draftKey,
    items: [
      { contact_id: 'P-001', field_hint: 'life_event', event_type: 'bogus_kind', event_date: '2027-01-01', fact_text: 'Bad kind' },
      { contact_id: 'P-001', field_hint: 'life_event', event_type: 'job', event_date: 'not-a-date', fact_text: 'Bad date' }
    ]
  });
  assert.strictEqual(rBad.ok, true);
  assert.strictEqual(rBad.data.inserted, 0);
  assert.strictEqual(rBad.data.skipped, 2);
  assert.strictEqual(rBad.data.skipped_items[0].reason, 'invalid_event_type');
  assert.strictEqual(rBad.data.skipped_items[1].reason, 'invalid_event_date');

  // Push 1 valid life_event, then dismiss it, then push the exact same dedupe_key -> MUST be skipped (AC-C2)
  const r1 = ctx.dispatchApiRequest_({
    action: 'suggestion.push',
    draft_key: draftKey,
    items: [{
      contact_id: 'P-001', field_hint: 'life_event', event_type: 'job', event_date: '2027-01-01',
      fact_text: 'Sam started new job', source: 'iMessage', source_date: '2026-12-30', source_ref: 'context:C-1'
    }]
  });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.data.inserted, 1);
  const sid1 = r1.data.suggestions[0].suggestion_id;

  const rDis = ctx.dispatchApiRequest_({ action: 'suggestion.dismiss', session: sess.session, suggestion_id: sid1 });
  assert.strictEqual(rDis.ok, true);

  const rDup = ctx.dispatchApiRequest_({
    action: 'suggestion.push',
    draft_key: draftKey,
    items: [{
      contact_id: 'P-001', field_hint: 'life_event', event_type: 'job', event_date: '2027-01-01',
      fact_text: 'Sam started new job again', source: 'iMessage', source_date: '2027-01-01'
    }]
  });
  assert.strictEqual(rDup.ok, true);
  assert.strictEqual(rDup.data.inserted, 0);
  assert.strictEqual(rDup.data.skipped_items[0].reason, 'duplicate_life_event');

  // Push 6 more distinct life_event suggestions on the same day -> only 4 more allowed (total 5/day cap!)
  const batch = [];
  for (let i = 1; i <= 6; i++) {
    batch.push({
      contact_id: 'P-001', field_hint: 'life_event', event_type: 'custom', event_date: '2027-02-0' + i,
      fact_text: 'Milestone ' + i, source: 'note', source_date: '2027-01-01'
    });
  }
  const rCap = ctx.dispatchApiRequest_({ action: 'suggestion.push', draft_key: draftKey, items: batch });
  assert.strictEqual(rCap.ok, true);
  assert.strictEqual(rCap.data.inserted, 4, 'Only 4 more allowed after 1st today -> 5/day cap');
  assert.strictEqual(rCap.data.skipped, 2);
  assert.strictEqual(rCap.data.skipped_items[0].reason, 'daily_cap');
  assert.strictEqual(rCap.data.skipped_items[1].reason, 'daily_cap');
});

test('V5-C4: AC-C1 suggestion.accept on life_event does NOT create event until life.save', () => {
  const { ctx, ss, sess, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-001', name: 'EXAMPLE Sam', first_name: 'Sam' });

  const rPush = ctx.dispatchApiRequest_({
    action: 'suggestion.push',
    draft_key: draftKey,
    items: [{
      contact_id: 'P-001', field_hint: 'life_event', event_type: 'mission', event_date: '2026-10-01',
      fact_text: 'Josh mission to Brazil', source: 'note', source_date: '2026-12-30', source_ref: 'note:N-1'
    }]
  });
  const sid = rPush.data.suggestions[0].suggestion_id;

  // Accept returns prefill only; LifeEvents stays empty and suggestion stays pending
  const rAcc = ctx.dispatchApiRequest_({ action: 'suggestion.accept', session: sess.session, suggestion_id: sid });
  assert.strictEqual(rAcc.ok, true);
  assert.strictEqual(rAcc.data.requires_form_save, true);
  assert.strictEqual(rAcc.data.status, 'pending');
  assert.strictEqual(rAcc.data.prefill.kind, 'mission');
  assert.strictEqual(ctx.readLifeEventsSafe_(ss).length, 0, 'Accept MUST NOT create LifeEvents row');

  // Now Camron saves the form with suggestion_id -> creates LifeEvents row and marks suggestion accepted
  const rSave = ctx.dispatchApiRequest_({
    action: 'life.save',
    session: sess.session,
    contact_id: 'P-001',
    kind: 'mission',
    label: 'Josh mission to Brazil',
    event_date: '2026-10-01',
    suggestion_id: sid
  });
  assert.strictEqual(rSave.ok, true, JSON.stringify(rSave));
  const events = ctx.readLifeEventsSafe_(ss);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].source_suggestion_id, sid);

  const pendingAfter = ctx.readPendingSuggestions_(ss, 'P-001');
  assert.strictEqual(pendingAfter.some((s) => s.suggestion_id === sid), false, 'Suggestion marked accepted on save');
});

test('V5-C5: Natural life-event template wording for all 9 kinds + safe first name fallback', () => {
  const { ctx } = makeV5Ctx();
  const cases = [
    { kind: 'mission', label: 'Josh mission to Brazil', offsets: ['3mo'], contact: { first_name: 'Casey', name: 'Casey Morgan' }, expectSub: "can't believe it's been 3 months since Josh left for Brazil" },
    { kind: 'baby', label: 'the new baby arrived', offsets: ['2w'], contact: { first_name: 'Alex', name: 'Alex Rivera' }, expectSub: 'how are you and the baby doing' },
    { kind: 'job', label: 'the new role at Wasatch', offsets: ['2w'], contact: { first_name: 'Jordan', name: 'Jordan Lee' }, expectSub: "how's the new role at wasatch going" },
    { kind: 'move', label: 'the move to Lehi', offsets: ['2w'], contact: { first_name: 'Taylor', name: 'Taylor Kim' }, expectSub: 'the move to Lehi treating you' },
    { kind: 'wedding', label: 'the wedding in June', offsets: ['1mo'], contact: { first_name: 'Morgan', name: 'Morgan Diaz' }, expectSub: 'married life' },
    { kind: 'promise', label: 'sending over that book', offsets: ['1w'], contact: { first_name: 'Riley', name: 'Riley Park' }, expectSub: "didn't forget about" },
    { kind: 'custom', label: 'the marathon training', offsets: ['1mo'], contact: { first_name: 'Jamie', name: 'Jamie Cruz' }, expectSub: 'check in on' },
    { kind: 'illness', label: 'hospital stay', offsets: ['1w'], contact: { first_name: 'Sam', name: 'Sam Ellis' }, expectSub: 'Hi Sam,', gentle: true },
    { kind: 'loss', label: 'passing of your dad', offsets: ['1w'], contact: { first_name: 'Sam', name: 'Sam Ellis' }, expectSub: 'your family', gentle: true }
  ];

  for (const tc of cases) {
    const out = ctx.buildLifeEventDraft_({
      event_id: 'E-test1',
      kind: tc.kind,
      label: tc.label,
      checkin_offsets: JSON.stringify(tc.offsets),
      tone: tc.gentle ? 'gentle' : 'normal'
    }, tc.contact, 'iMessage', 1);
    assert.ok(out.text.toLowerCase().includes(tc.expectSub.toLowerCase()), tc.kind + ' text: ' + out.text);
    assert.strictEqual(/[{}]/.test(out.text), false, 'No braces in: ' + out.text);
    assert.strictEqual(/\s{2,}/.test(out.text), false, 'No double spaces in: ' + out.text);
    assert.strictEqual(/\b(?:P-\d+|I\d+)\b/.test(out.text), false, 'No raw IDs in: ' + out.text);
    if (tc.gentle) {
      assert.strictEqual(out.text.includes('!'), false, 'No ! in gentle draft: ' + out.text);
    }
  }

  // Raw ID / missing first name must fall back gracefully (never "Hi I2" or "Hey P-001")
  for (const badContact of [{ first_name: 'I2', name: 'I2' }, { first_name: 'P-001', name: 'P-001' }, { first_name: '', name: '' }]) {
    const gOut = ctx.buildLifeEventDraft_({ event_id: 'E-test2', kind: 'illness', label: 'recovery', checkin_offsets: '["1w"]', tone: 'gentle' }, badContact, 'iMessage', 1);
    assert.strictEqual(/\b(?:P-\d+|I\d+)\b/.test(gOut.text), false, 'Must not include raw ID: ' + gOut.text);
    assert.strictEqual(gOut.text.includes('!'), false);
    const nOut = ctx.buildLifeEventDraft_({ event_id: 'E-test3', kind: 'job', label: 'the new role', checkin_offsets: '["2w"]', tone: 'normal' }, badContact, 'iMessage', 1);
    assert.strictEqual(/\b(?:P-\d+|I\d+)\b/.test(nOut.text), false, 'Must not include raw ID: ' + nOut.text);
    assert.ok(nOut.text.startsWith('Hey there,'), 'Fallback greeting: ' + nOut.text);
  }
});



// ── v5 Phase C QA fixes: CRM-QA-v5-03..06 ─────────────────────────────────

function lifeRowsOf(ctx, ss) { return ctx.readLifeEventsSafe_(ss); }
function sugRowsOf(ctx, ss) { return ctx.readTable_(ss, 'NoteSuggestions', 0); }

test('V5-C6: CRM-QA-v5-03 life.save stores suggestion check-ins when client omits them; explicit offsets win', () => {
  const { ctx, ss, sess, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-001', name: 'EXAMPLE Alex Rivera', first_name: 'Alex', holiday_override: 'NONE' });
  const push = ctx.dispatchApiRequest_({ action: 'suggestion.push', draft_key: draftKey, items: [
    { contact_id: 'P-001', field_hint: 'life_event', event_type: 'job', event_date: '2027-01-01', fact_text: 'EXAMPLE new job at Wasatch Tech', checkin_offsets: ['2w', '3mo'] }
  ] });
  assert.strictEqual(push.data.inserted, 1, JSON.stringify(push));
  const sid = push.data.suggestions[0].suggestion_id;
  const sug = sugRowsOf(ctx, ss).find(s => String(s.suggestion_id) === sid);
  assert.strictEqual(JSON.stringify(JSON.parse(String(sug.checkin_offsets))), JSON.stringify(['2w', '3mo']));

  // Client omits checkin_offsets -> server uses the suggestion's offsets
  const saved = ctx.dispatchApiRequest_({ action: 'life.save', session: sess.session, contact_id: 'P-001', kind: 'job', label: 'EXAMPLE new job at Wasatch Tech', event_date: '2027-01-01', suggestion_id: sid });
  assert.strictEqual(saved.ok, true, JSON.stringify(saved));
  assert.strictEqual(saved.data.suggestion_linked, true);
  assert.strictEqual(JSON.stringify(saved.data.event.checkin_offsets), JSON.stringify(['2w', '3mo']));
  assert.strictEqual(saved.data.event.next_checkin_on, '2027-01-15');
  assert.strictEqual(saved.data.event.schedule[1].date, '2027-04-01');

  // Client sends the prefilled dates (what the PWA does) -> persisted as sent
  const push2 = ctx.dispatchApiRequest_({ action: 'suggestion.push', draft_key: draftKey, items: [
    { contact_id: 'P-001', field_hint: 'life_event', event_type: 'move', event_date: '2027-01-01', fact_text: 'EXAMPLE move to Provo', checkin_offsets: ['2w', '3mo'] }
  ] });
  const sid2 = push2.data.suggestions[0].suggestion_id;
  const saved2 = ctx.dispatchApiRequest_({ action: 'life.save', session: sess.session, contact_id: 'P-001', kind: 'move', label: 'EXAMPLE move to Provo', event_date: '2027-01-01', suggestion_id: sid2,
    checkin_offsets: [{ date: '2027-01-15', label: '+2 wk' }, { date: '2027-04-01', label: '+3 mo' }] });
  assert.strictEqual(saved2.ok, true, JSON.stringify(saved2));
  assert.strictEqual(saved2.data.event.next_checkin_on, '2027-01-15');
  assert.strictEqual(saved2.data.suggestion_linked, true);
});

test('V5-C7: CRM-QA-v5-06 life.save rejects mismatched, nonexistent, non-life, or resolved suggestion_id before writing', () => {
  const { ctx, ss, sess, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-A', name: 'EXAMPLE Alpha', first_name: 'Alpha', holiday_override: 'NONE' });
  addV5Contact(ctx, ss, { contact_id: 'P-B', name: 'EXAMPLE Bravo', first_name: 'Bravo', holiday_override: 'NONE' });
  const push = ctx.dispatchApiRequest_({ action: 'suggestion.push', draft_key: draftKey, items: [
    { contact_id: 'P-A', field_hint: 'life_event', event_type: 'job', event_date: '2027-01-01', fact_text: 'EXAMPLE new job' },
    { contact_id: 'P-B', field_hint: 'notes', fact_text: 'EXAMPLE likes hiking' }
  ] });
  assert.strictEqual(push.data.inserted, 2, JSON.stringify(push));
  const sidA = push.data.suggestions.find(s => s.contact_id === 'P-A').suggestion_id;
  const sidNote = push.data.suggestions.find(s => s.field_hint !== 'life_event').suggestion_id;
  const before = lifeRowsOf(ctx, ss).length;

  const mismatch = ctx.dispatchApiRequest_({ action: 'life.save', session: sess.session, contact_id: 'P-B', kind: 'job', label: 'EXAMPLE new job', event_date: '2027-01-01', suggestion_id: sidA });
  assert.strictEqual(mismatch.ok, false);
  assert.strictEqual(mismatch.error.code, 'VALIDATION');
  assert.ok(/suggestion_mismatch/.test(mismatch.error.message), mismatch.error.message);

  const missing = ctx.dispatchApiRequest_({ action: 'life.save', session: sess.session, contact_id: 'P-B', kind: 'job', label: 'EXAMPLE new job', event_date: '2027-01-01', suggestion_id: 'S-does-not-exist' });
  assert.strictEqual(missing.ok, false);
  assert.strictEqual(missing.error.code, 'VALIDATION');
  assert.ok(/suggestion_mismatch/.test(missing.error.message));

  const notLife = ctx.dispatchApiRequest_({ action: 'life.save', session: sess.session, contact_id: 'P-B', kind: 'job', label: 'EXAMPLE new job', event_date: '2027-01-01', suggestion_id: sidNote });
  assert.strictEqual(notLife.ok, false);
  assert.ok(/suggestion_mismatch/.test(notLife.error.message));

  assert.strictEqual(lifeRowsOf(ctx, ss).length, before, 'rejected saves must not create events');
  const aRow = sugRowsOf(ctx, ss).find(s => String(s.suggestion_id) === sidA);
  assert.strictEqual(String(aRow.status), 'pending', 'other contact suggestion stays pending');

  // Matching save links it; saving again with the now-accepted id is rejected
  const ok = ctx.dispatchApiRequest_({ action: 'life.save', session: sess.session, contact_id: 'P-A', kind: 'job', label: 'EXAMPLE new job', event_date: '2027-01-01', suggestion_id: sidA });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok));
  assert.strictEqual(ok.data.suggestion_linked, true);
  const again = ctx.dispatchApiRequest_({ action: 'life.save', session: sess.session, contact_id: 'P-A', kind: 'baby', label: 'EXAMPLE new baby', event_date: '2027-01-01', suggestion_id: sidA });
  assert.strictEqual(again.ok, false);
  assert.ok(/suggestion_mismatch/.test(again.error.message));

  const plain = ctx.dispatchApiRequest_({ action: 'life.save', session: sess.session, contact_id: 'P-B', kind: 'custom', label: 'EXAMPLE new calling', event_date: '2027-01-01' });
  assert.strictEqual(plain.ok, true);
  assert.strictEqual(plain.data.suggestion_linked, false);
});

test('V5-C8: CRM-QA-v5-05 life.extract_pull redacts phones/emails in recent_context and recent_notes, Sheet unchanged', () => {
  const { ctx, ss, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  addV5Contact(ctx, ss, { contact_id: 'P-001', name: 'EXAMPLE Sam', first_name: 'Sam' });
  addV5Contact(ctx, ss, { contact_id: 'P-002', name: 'EXAMPLE Alex', first_name: 'Alex' });
  const noteText = 'EXAMPLE call 801-555-0142 or email sam.demo@example.com about the new job';
  const archText = 'EXAMPLE archived note, reach at (801) 555-0143';
  ctx.appendRowsSafe_(ss.getSheetByName('ContactNotes'), [['N-r1', 'P-001', '2026-12-30', noteText, '2026-12-30T10:00:00-07:00']], 1, 0);
  ctx.appendRowsSafe_(ss.getSheetByName('ContactNotesArchive'), [['N-r2', 'P-001', '2026-12-31', archText, '2026-12-31T10:00:00-07:00', '2026-12-31T11:00:00-07:00']], 1, 0);
  const snip = 'EXAMPLE text me at 801.555.0144 or +1 801 555 0145 on 2026-12-24 19:44, budget $1,234.56';
  const subj = 'EXAMPLE Re: 8015550146 and alex.demo@example.org';
  ctx.appendRowsSafe_(ss.getSheetByName('RecentContext'), [['C-r1', 'P-002', 'iMessage', 'in', '2026-12-31T09:00:00-07:00', snip, subj]], 1, 0);

  const res = ctx.dispatchApiRequest_({ action: 'life.extract_pull', draft_key: draftKey });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const raw = JSON.stringify(res.data);
  assert.ok(!/\d{3}[-.\s)]*\d{3}[-.\s]\d{4}/.test(raw), 'phone pattern in response: ' + raw);
  assert.ok(!/\b\d{10}\b/.test(raw), 'plain phone in response');
  assert.ok(!/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(raw), 'email in response');
  assert.ok(raw.includes('[phone]') && raw.includes('[email]'));
  const p2 = res.data.contacts.find(c => c.contact_id === 'P-002');
  assert.ok(p2.recent_context[0].snippet.includes('2026-12-24 19:44'), 'date/time preserved: ' + p2.recent_context[0].snippet);
  assert.ok(p2.recent_context[0].snippet.includes('$1,234.56'), 'amount preserved');

  // Sheet unchanged
  const notes = ctx.readTable_(ss, 'ContactNotes', 0).map(n => String(n.note_text));
  const arch = ctx.readTable_(ss, 'ContactNotesArchive', 0).map(n => String(n.note_text));
  const rc = ctx.readTable_(ss, 'RecentContext', 0);
  assert.ok(notes.includes(noteText));
  assert.ok(arch.includes(archText));
  assert.strictEqual(String(rc[0].snippet), snip);
  assert.strictEqual(String(rc[0].subject), subj);

  // Redaction unit cases
  const R = (s) => ctx.redactContactDetails_(s);
  assert.strictEqual(R('call (801) 555-0103'), 'call [phone]');
  assert.strictEqual(R('intl +44 20 7946 0958'), 'intl [phone]');
  assert.strictEqual(R('short 5550106 and 42'), 'short 5550106 and 42');
  assert.strictEqual(R('due 12/24/2026'), 'due 12/24/2026');
  assert.strictEqual(R('see https://example.com/item/12345678901'), 'see https://example.com/item/[phone]');
});

test('V5-C11: CRM-QA-v5-05 follow-up redacts dotted phones beside digits, extensions, and US phones in URLs', () => {
  const { ctx, ss, draftKey } = makeV5Ctx('2027-01-01T08:00:00-07:00');
  const cases = [
    ["'] | mobile: 801.555.0123 1234 direct '", "'] | mobile: [phone] 1234 direct '"],
    ['Direct: 801.555.0123 5678', 'Direct: [phone] 5678'],
    ['Direct:801.555.0123', 'Direct:[phone]'],
    ['801.555.0123x1234', '[phone]'],
    ['801.555.0123 x1234', '[phone]'],
    ['801.555.0123 ext 1234', '[phone]'],
    ['801.555.0123 ext. 12', '[phone]'],
    ['801.555.0123 ext', '[phone] ext'],
    ['Call 801.555.0123.', 'Call [phone].'],
    ['12 801.555.0123', '12 [phone]'],
    ['801.555.0123 801.555.0124', '[phone] [phone]'],
    ['+1.801.555.0123 4321', '[phone]'],
    ['1.801.555.0123 4321', '[phone] 4321'],
    ['(801) 555.0123 4321', '[phone] 4321'],
    ['801-555-0123 5555', '[phone] 5555'],
    ['https://example.com/p/18015550123?x=1', 'https://example.com/p/[phone]?x=1'],
    ['https://example.com/p/8015550123', 'https://example.com/p/[phone]'],
    ['https://example.com/?tel=8015550123', 'https://example.com/?tel=[phone]']
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(ctx.redactContactDetails_(input), expected, input);
  }
  const unchanged = [
    '2026.12.24', '12.24.2026', '2026-12-24 19:44', '2026.12.24 19:44',
    '2026-12-24T19:44:00-07:00', '09:24:31',
    '$1,234.56', '$1,801,555.50', '12,500', '1801.555',
    '1.2.3', 'v1.2.3', 'v1.801.555.0123', '10.20.30.40', '192.168.100.200',
    '5550106', '12345', '7 people at 3',
    'https://example.com/?q=aa-1234567-12345-12&x=1',
    'https://example.com/a/99999999999?x=1',
    'https://example.com/t/1798765432?x=1'
  ];
  for (const input of unchanged) {
    assert.strictEqual(ctx.redactContactDetails_(input), input, input);
  }

  addV5Contact(ctx, ss, { contact_id: 'P-001', name: 'EXAMPLE Sam', first_name: 'Sam' });
  const snippet = "EXAMPLE '] | mobile: 801.555.0123 1234 direct '";
  ctx.appendRowsSafe_(ss.getSheetByName('RecentContext'), [['C-r9', 'P-001', 'Gmail', 'in', '2026-12-31T09:00:00-07:00', snippet, 'EXAMPLE signature']], 1, 0);
  const res = ctx.dispatchApiRequest_({ action: 'life.extract_pull', draft_key: draftKey });
  assert.strictEqual(res.ok, true, JSON.stringify(res));
  const c = res.data.contacts.find(x => x.contact_id === 'P-001');
  assert.strictEqual(c.recent_context[0].snippet, "EXAMPLE '] | mobile: [phone] 1234 direct '");
  assert.strictEqual(String(ctx.readTable_(ss, 'RecentContext', 0)[0].snippet), snippet);
});

const QA_LABELS = {
  mission: 'Josh mission to Brazil', baby: 'new baby', job: 'new job at Wasatch Tech', move: 'move to Provo',
  illness: 'knee surgery', loss: 'the loss of his father', wedding: 'wedding', promise: 'send the book', custom: 'new calling'
};
const QA_NAMES = [
  { tag: 'present', c: { first_name: 'Casey', name: 'EXAMPLE Casey Morgan' } },
  { tag: 'blank', c: { first_name: '', name: '' } },
  { tag: 'I2', c: { first_name: 'I2', name: 'I2' } },
  { tag: 'placeholder', c: { first_name: '{first_name}', name: '{first_name}' } },
  { tag: 'EXAMPLE X', c: { first_name: '', name: 'EXAMPLE X' } }
];
function qaDraftChecks(kind, label, text, reason) {
  const gentle = kind === 'illness' || kind === 'loss';
  for (const [what, s] of [['draft', text], ['reason', reason]]) {
    assert.ok(!/\bP-\d+\b/.test(s), what + ' raw P- id: ' + s);
    assert.ok(!/\bI\d+\b/.test(s), what + ' raw I id: ' + s);
    assert.ok(!/[{}]/.test(s), what + ' braces: ' + s);
    assert.ok(!/\s{2,}/.test(s), what + ' double space: ' + s);
    assert.ok(!/\s,/.test(s), what + ' space before comma: ' + s);
    assert.ok(!/EXAMPLE/.test(s), what + ' EXAMPLE: ' + s);
  }
  assert.ok(!/since (new|move|moved|wedding|a|the new)\b/i.test(text), 'since-fragment: ' + text);
  assert.ok(!/\b(on|about|up on) (send|bring|give|call|email|text)\b/i.test(text), 'verb phrase spliced: ' + text);
  assert.ok(/^(Hey|Hi|Thinking)\b/.test(text), 'greeting: ' + text);
  if (/^(Hey|Hi) (?!there\b)[A-Z]/.test(text)) assert.ok(/^(Hey|Hi) [A-Z][A-Za-z'-]+, /.test(text), 'comma after name: ' + text);
  if (/^Thinking of you( and your family)? today, /.test(text)) assert.ok(/^Thinking of you( and your family)? today, [A-Z][A-Za-z'-]+\. /.test(text), 'comma after name: ' + text);
  assert.ok(/[.?!]$/.test(text) && !(gentle && /!$/.test(text)), 'ending punctuation: ' + text);
  if (gentle) assert.ok(!text.includes('!'), 'gentle !: ' + text);
  if (kind === 'loss') assert.ok(!/\b(his|her|their)\b/i.test(text), 'loss third-person: ' + text);
  assert.ok(/[.?!]$/.test(reason), 'reason punctuation: ' + reason);
}

test('V5-C9: CRM-QA-v5-04 table-driven drafts — 9 kinds x handoff labels x 5 name states', () => {
  const { ctx } = makeV5Ctx();
  const kinds = Object.keys(QA_LABELS);
  let count = 0;
  console.log('    --- generated life-event drafts (synthetic) ---');
  for (const kind of kinds) {
    for (const nm of QA_NAMES) {
      const gentle = kind === 'illness' || kind === 'loss';
      const offsets = kind === 'mission' ? ['1mo', '3mo'] : ['2w'];
      const ev = { event_id: 'E-qa1', kind, label: QA_LABELS[kind], checkin_offsets: JSON.stringify(offsets), checkin_n: 1, tone: gentle ? 'gentle' : 'normal' };
      const out = ctx.buildLifeEventDraft_(ev, nm.c, 'iMessage', 1);
      const reason = ctx.buildLifeEventReasonLine_(ev, nm.c, 1);
      console.log('    [' + kind + ' | ' + nm.tag + '] ' + out.text + '   || reason: ' + reason);
      qaDraftChecks(kind, QA_LABELS[kind], out.text, reason);
      count++;
    }
  }
  // Every gentle template variant (vary event id + check-in number)
  for (const kind of ['illness', 'loss']) {
    for (let k = 0; k < 6; k++) {
      for (let n = 1; n <= 3; n++) {
        const ev = { event_id: 'E-' + k, kind, label: QA_LABELS[kind], checkin_offsets: '["1w"]', checkin_n: n, tone: 'gentle' };
        const out = ctx.buildLifeEventDraft_(ev, QA_NAMES[0].c, 'iMessage', n);
        console.log('    [' + kind + ' variant ' + k + '/' + n + '] ' + out.text);
        qaDraftChecks(kind, QA_LABELS[kind], out.text, 'ok.');
      }
    }
  }
  assert.strictEqual(count, 45);
});

const QA_KIND_EXPECT = {
  mission: /since Josh left for Brazil/,
  baby: /how are you and the baby doing\?$/,
  job: /how's the new job at Wasatch Tech going\?/,
  move: /how's the move to Provo treating you\?/,
  illness: /knee surgery|thinking|check in/i,
  loss: /you and your family/,
  wedding: /how's married life treating you\?$/,
  promise: /I didn't forget about the book\.$/,
  custom: /check in on your new calling\. How's it going\?$/
};
for (const kind of Object.keys(QA_LABELS)) {
  test('V5-C10-' + kind + ': CRM-QA-v5-04 ' + kind + ' draft is natural, no raw IDs, no verb-phrase insertion' + ((kind === 'illness' || kind === 'loss') ? ', no !' : ''), () => {
    const { ctx } = makeV5Ctx();
    const gentle = kind === 'illness' || kind === 'loss';
    const ev = { event_id: 'E-k1', kind, label: QA_LABELS[kind], checkin_offsets: JSON.stringify(['1mo']), checkin_n: 1, tone: gentle ? 'gentle' : 'normal' };
    const casey = { first_name: 'Casey', name: 'EXAMPLE Casey Morgan' };
    const out = ctx.buildLifeEventDraft_(ev, casey, 'iMessage', 1);
    assert.ok(QA_KIND_EXPECT[kind].test(out.text), kind + ': ' + out.text);
    for (const nm of QA_NAMES) {
      const o = ctx.buildLifeEventDraft_(ev, nm.c, 'Gmail', 1);
      const reason = ctx.buildLifeEventReasonLine_(ev, nm.c, 1);
      qaDraftChecks(kind, QA_LABELS[kind], o.text, reason);
    }
    const idReason = ctx.buildLifeEventReasonLine_(ev, { first_name: 'I2', name: 'I2' }, 1);
    assert.ok(/with them\?$/.test(idReason), idReason);
  });
}

console.log(`
Total JS tests passed: ${passed}`);
