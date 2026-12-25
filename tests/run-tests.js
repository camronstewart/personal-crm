const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { MockSpreadsheet, createGasEnv } = require('./gas-mock');

const APPS_DIR = path.resolve(__dirname, '../apps-script');
const SRC_FILES = [
  'util.js', 'holidays.js', 'auth.js', 'contacts.js', 'touches.js',
  'drafts.js', 'queue.js', 'gmailsync.js', 'calsync.js',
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

test('Q-04 & Q-03: Zero forbidden send calls or Gmail body/subject/snippet getters in apps-script/', () => {
  const forbidden = [
    'sendEmail', 'MailApp', '.send(', 'draft.send', 'Messages.send', 'Drafts.send',
    'CalendarApp.create', 'getPlainBody', 'getBody', 'getSubject', 'getSnippet'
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

test('v2: today.get exposes draft_source and queue.reset_draft restores the warm template', () => {
  const ss = buildTestSheet();
  const ctx = loadAppsScript(ss, { CRM_SHEET_ID: 'TEST_CRM_SHEET', SESSION_PEPPER: 'pep' }, '2026-12-20T12:00:00-07:00');
  ctx.appendRowsSafe_(ss.getSheetByName('Contacts'), [
    ['P-201','EXAMPLE Avery','EXAMPLE','','+15555550100','','','','iMessage','Inner Circle','','','','','',false,'','2026-10-01T10:00:00-07:00','imessage','mac_sync','',false,'2026-01-01T10:00:00-07:00','2026-01-01T10:00:00-07:00']
  ], 1, 0);
  ctx.runQueueBuild_(ss, 'script', '', null);
  ctx.refreshCalc_(ss);
  const pending = ctx.readTable_(ss, 'DraftQueue', 0).find(q => q.contact_id === 'P-201' && q.status === 'pending');
  assert.ok(pending, 'expected a pending EXAMPLE queue item');
  const templateText = pending.draft_text;

  const proposed = ctx.handleDraftPropose_(ss, 'draftbot:test', {
    items: [{ queue_id: pending.queue_id, draft_text: 'EXAMPLE bot draft for Avery', draft_subject: '' }]
  });
  assert.strictEqual(proposed.updated, 1);

  const todayAi = ctx.handleTodayGet_(ss);
  const aiItem = todayAi.items.find(it => it.queue_id === pending.queue_id);
  assert.ok(aiItem);
  assert.strictEqual(aiItem.draft_source, 'ai_bot');
  assert.strictEqual(aiItem.draft_text, 'EXAMPLE bot draft for Avery');
  assert.ok(Array.isArray(aiItem.recent_context));
  assert.strictEqual(aiItem.first_name, 'EXAMPLE');

  const reset = ctx.handleQueueResetDraft_(ss, 'camron:dev', { queue_id: pending.queue_id });
  assert.strictEqual(reset.queue_id, pending.queue_id);
  assert.strictEqual(reset.draft_source, 'template');
  assert.strictEqual(reset.draft_text, templateText);
  ctx.refreshCalc_(ss);

  const todayTpl = ctx.handleTodayGet_(ss);
  const tplItem = todayTpl.items.find(it => it.queue_id === pending.queue_id);
  assert.strictEqual(tplItem.draft_source, 'template');
  assert.strictEqual(tplItem.draft_text, templateText);

  const contactGet = ctx.handleContactGet_(ss, { contact_id: 'P-201' });
  assert.ok(Array.isArray(contactGet.contact.recent_context));
});

test('v2: queue.reset_draft is a Camron action and sync keys stay forbidden', () => {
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
  const forbidden = ctx.dispatchApiRequest_({ action: 'queue.reset_draft', key: syncKey, queue_id: 'Q-EXAMPLE' });
  assert.strictEqual(forbidden.ok, false);
  assert.strictEqual(forbidden.error.code, 'FORBIDDEN');
});

console.log(`
Total JS tests passed: ${passed}`);
