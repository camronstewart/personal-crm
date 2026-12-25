/**
 * Personal CRM API — Auth, sessions, scoped keys (SYNC_KEY, DRAFT_KEY), QA session helpers.
 */

var SESSION_TTL_MS = 90 * 24 * 3600 * 1000;
var QA_SESSION_TTL_MS = 7 * 24 * 3600 * 1000;

function getPepper_() {
  var p = PropertiesService.getScriptProperties().getProperty('SESSION_PEPPER');
  if (!p) throw makeError_('CONFIG', 'SESSION_PEPPER is not set');
  return p;
}

function getAllowlist_() {
  var raw = PropertiesService.getScriptProperties().getProperty('ALLOWLIST') || 'owner@example.com';
  return splitCsv_(raw).map(function(e) { return e.toLowerCase(); });
}

function loadSessions_() {
  var raw = PropertiesService.getScriptProperties().getProperty('SESSIONS');
  if (!raw) return [];
  try { return JSON.parse(raw); } catch (e) { return []; }
}

function saveSessions_(list) {
  PropertiesService.getScriptProperties().setProperty('SESSIONS', JSON.stringify(list));
}

function hashToken_(token) {
  return sha256Hex_(String(token) + getPepper_());
}

function verifyCamronSession_(token) {
  if (!token) return null;
  var hash = hashToken_(token);
  var sessions = loadSessions_();
  var now = nowDate_().getTime();
  var matched = null;
  var changed = false;
  var kept = [];
  for (var i = 0; i < sessions.length; i++) {
    var s = sessions[i];
    if (s.expires_at && s.expires_at < now) {
      changed = true;
      continue;
    }
    if (!matched && constantTimeEq_(s.hash, hash)) {
      matched = s;
      if (!s.qa) {
        s.expires_at = now + SESSION_TTL_MS;
        s.last_used_at = formatIsoMt_(new Date(now));
        changed = true;
      }
    }
    kept.push(s);
  }
  if (changed) saveSessions_(kept);
  return matched;
}

function verifyScopedKey_(propName, key) {
  if (!key) return false;
  var expected = PropertiesService.getScriptProperties().getProperty(propName);
  if (!expected) return false;
  var actual = hashToken_(key);
  return constantTimeEq_(actual, expected);
}

function authenticateRequest_(req) {
  var action = String(req.action || '');
  if (action === 'auth.pair' || action === 'auth.code') {
    return { role: 'public', actor: 'public' };
  }
  if (req.session) {
    var sess = verifyCamronSession_(req.session);
    if (sess) {
      return { role: 'camron', actor: 'camron:' + (sess.device_id || 'web'), session: sess };
    }
    throw makeError_('AUTH', 'Invalid or expired session');
  }
  var scopedKey = req.key || req.draft_key || '';
  if (scopedKey) {
    if (req.key && verifyScopedKey_('SYNC_KEY_HASH', req.key)) {
      return { role: 'sync', actor: 'mac_sync' };
    }
    if (verifyScopedKey_('DRAFT_KEY_HASH', scopedKey)) {
      return { role: 'draftbot', actor: 'draft_bot' };
    }
    throw makeError_('AUTH', 'Invalid key');
  }
  throw makeError_('AUTH', 'Missing session or key');
}

function handleAuthPair_(ss, req) {
  var clientId = PropertiesService.getScriptProperties().getProperty('OAUTH_CLIENT_ID');
  if (!clientId) throw makeError_('AUTH', 'OAUTH_CLIENT_ID is not configured yet (Stage 2)');
  if (!req.id_token) throw makeError_('VALIDATION', 'id_token required');
  var resp = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(req.id_token), { muteHttpExceptions: true });
  if (resp.getResponseCode() !== 200) throw makeError_('AUTH', 'Token verification failed');
  var info = JSON.parse(resp.getContentText());
  var allow = getAllowlist_();
  var email = String(info.email || '').toLowerCase();
  if (info.aud !== clientId || String(info.email_verified) !== 'true' || allow.indexOf(email) === -1) {
    throw makeError_('AUTH', 'Not authorized');
  }
  return mintDeviceSession_(ss, email, req.device_label || 'iPhone', false);
}

function handleAuthCode_(ss, req) {
  var code = String(req.code || '').trim();
  if (!code) throw makeError_('VALIDATION', 'code required');
  var raw = PropertiesService.getScriptProperties().getProperty('PAIR_CODES') || '[]';
  var codes = JSON.parse(raw);
  var now = nowDate_().getTime();
  var hash = hashToken_(code);
  var found = null;
  var remaining = [];
  for (var i = 0; i < codes.length; i++) {
    if (codes[i].expires_at < now) continue;
    if (!found && constantTimeEq_(codes[i].hash, hash)) {
      found = codes[i];
      continue;
    }
    remaining.push(codes[i]);
  }
  PropertiesService.getScriptProperties().setProperty('PAIR_CODES', JSON.stringify(remaining));
  if (!found) throw makeError_('AUTH', 'Invalid or expired pairing code');
  return mintDeviceSession_(ss, found.email || 'owner@example.com', req.device_label || 'iPhone', false);
}

function mintDeviceSession_(ss, email, label, isQa) {
  var token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '');
  var now = nowDate_().getTime();
  var deviceId = (isQa ? 'qa-' : 'dev-') + randomBase36_(6);
  var sessions = loadSessions_();
  sessions.push({
    device_id: deviceId,
    label: String(label || 'Device'),
    email: email,
    hash: hashToken_(token),
    qa: !!isQa,
    created_at: formatIsoMt_(new Date(now)),
    last_used_at: formatIsoMt_(new Date(now)),
    expires_at: now + (isQa ? QA_SESSION_TTL_MS : SESSION_TTL_MS)
  });
  saveSessions_(sessions);
  writeAudit_(ss, 'camron:' + deviceId, isQa ? 'auth.qa_issue' : 'auth.pair', '', 'session', deviceId, null, { label: label }, 'ok');
  return { session: token, device_id: deviceId, label: label };
}

function handleAuthDevices_() {
  var sessions = loadSessions_();
  return {
    devices: sessions.map(function(s) {
      return { device_id: s.device_id, label: s.label, qa: !!s.qa, created_at: s.created_at, last_used_at: s.last_used_at };
    })
  };
}

function handleAuthRevoke_(ss, actor, req) {
  var sessions = loadSessions_();
  var target = req.device_id ? String(req.device_id) : '';
  var kept = target ? sessions.filter(function(s) { return s.device_id !== target; }) : [];
  var removed = sessions.length - kept.length;
  saveSessions_(kept);
  writeAudit_(ss, actor, 'auth.revoke', req.request_id || '', 'session', target || 'ALL', null, { removed: removed }, 'ok');
  return { revoked: removed };
}

/** Manual Apps Script runner for Haldir QA (7-day session, logged once) */
function issueQaSession() {
  var ss = getCrmSpreadsheet_();
  var res = mintDeviceSession_(ss, 'owner@example.com', 'Haldir QA', true);
  Logger.log('QA_SESSION_TOKEN=' + res.session + ' device_id=' + res.device_id);
  return res.device_id;
}

function revokeQaSessions() {
  var sessions = loadSessions_();
  var kept = sessions.filter(function(s) { return !s.qa; });
  saveSessions_(kept);
  Logger.log('Revoked QA sessions: ' + (sessions.length - kept.length));
}

function revokeAllSessions() {
  saveSessions_([]);
  Logger.log('All sessions revoked.');
}
