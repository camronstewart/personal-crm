/**
 * Personal CRM — Pure JavaScript Core (0 MB built-in macOS JXA + Node.js compatible)
 *
 * Privacy guarantee (Q-03):
 * - Processes ONLY timestamps, phone/email handles, call metadata, and Apple Contacts basic fields.
 * - NEVER reads or references message bodies, attachments, subjects, call names/locations, or contact notes.
 */
(function (root) {
  "use strict";

  const APPLE_EPOCH_UNIX = 978307200; // 2001-01-01 00:00:00 UTC
  const MT_TIMEZONE = "America/Denver";

  const ALLOWED_MSG_SERVICES = new Set(["iMessage", "SMS", "RCS", "iMessageLite"]);
  const FAMILY_LABELS = new Set(["spouse", "wife", "husband", "child", "son", "daughter"]);

  // Strict read-only SQL constants (verified by Q-03 unit test)
  const SQL = {
    MESSAGES_1TO1: [
      "SELECT h.id, m.date, m.is_from_me, m.service, m.associated_message_type",
      "FROM message m",
      "JOIN handle h ON h.ROWID = m.handle_id",
      "JOIN chat_message_join cmj ON cmj.message_id = m.ROWID",
      "JOIN chat c ON c.ROWID = cmj.chat_id",
      "WHERE c.style = 45",
      "  AND (SELECT COUNT(*) FROM chat_handle_join chj WHERE chj.chat_id = c.ROWID) = 1",
      "  AND COALESCE(m.item_type, 0) = 0",
      "  AND (COALESCE(m.associated_message_type, 0) < 3000 OR COALESCE(m.associated_message_type, 0) >= 4000)",
      "  AND m.date > 0;"
    ].join("\n"),

    MESSAGES_CONTEXT_1TO1: [
      "SELECT m.ROWID AS rowid, m.guid AS guid, h.id AS handle_id, m.is_from_me AS is_from_me, m.date AS date, m.text AS text,",
      "       CASE WHEN (m.text IS NULL OR length(trim(m.text)) = 0) THEN hex(m.attributedBody) ELSE NULL END AS attr_hex",
      "FROM message m",
      "JOIN handle h ON h.ROWID = m.handle_id",
      "JOIN chat_message_join cmj ON cmj.message_id = m.ROWID",
      "JOIN chat c ON c.ROWID = cmj.chat_id",
      "WHERE c.style = 45",
      "  AND (SELECT COUNT(*) FROM chat_handle_join chj WHERE chj.chat_id = c.ROWID) = 1",
      "  AND COALESCE(m.item_type, 0) = 0",
      "  AND (COALESCE(m.associated_message_type, 0) < 2000 OR COALESCE(m.associated_message_type, 0) >= 4000)",
      "  AND m.date > 0",
      "  AND ((m.text IS NOT NULL AND length(trim(m.text)) > 0) OR m.attributedBody IS NOT NULL)",
      "ORDER BY m.date DESC",
      "LIMIT 5000;"
    ].join("\n"),

    CALLS_TEMPLATE: [
      "SELECT hex(ZADDRESS) AS ZADDRESS_HEX, ZDATE, ZDURATION, ZORIGINATED, ZANSWERED, ZCALLTYPE, ZSERVICE_PROVIDER",
      "FROM ZCALLRECORD",
      "WHERE ZDATE > %SINCE_APPLE_S%;"
    ].join("\n"),

    AB_RECORDS: [
      "SELECT Z_PK, ZFIRSTNAME, ZLASTNAME, ZORGANIZATION, ZBIRTHDAY, ZUNIQUEID, ZLINKID AS ZPERSONLINK",
      "FROM ZABCDRECORD",
      "WHERE Z_ENT = 22;"
    ].join("\n"),

    AB_PHONES: [
      "SELECT ZOWNER, ZFULLNUMBER",
      "FROM ZABCDPHONENUMBER",
      "WHERE ZFULLNUMBER IS NOT NULL;"
    ].join("\n"),

    AB_EMAILS: [
      "SELECT ZOWNER, ZADDRESSNORMALIZED",
      "FROM ZABCDEMAILADDRESS",
      "WHERE ZADDRESSNORMALIZED IS NOT NULL;"
    ].join("\n"),

    AB_RELATED: [
      "SELECT ZOWNER, ZLABEL, ZNAME",
      "FROM ZABCDRELATEDNAME",
      "WHERE ZNAME IS NOT NULL;"
    ].join("\n"),

    AB_DATES: [
      "SELECT ZOWNER, ZLABEL, ZDATE",
      "FROM ZABCDCUSTOMDATE",
      "WHERE ZDATE IS NOT NULL;"
    ].join("\n")
  };

  function buildCallsSql(sinceAppleSeconds) {
    const val = Number.isFinite(sinceAppleSeconds) ? Math.floor(sinceAppleSeconds) : 0;
    return SQL.CALLS_TEMPLATE.replace("%SINCE_APPLE_S%", String(val));
  }

  function pad2(n) {
    return n < 10 ? "0" + String(n) : String(n);
  }

  function pad4(n) {
    const s = String(n);
    return s.length >= 4 ? s : "0000".slice(s.length) + s;
  }

  /**
   * Pure-JS UTF-8 hex decoder (no TextDecoder needed; works identically in JXA and Node).
   * Ignores malformed byte sequences like Python bytes.decode("utf-8", errors="ignore").
   */
  function decodeHexUtf8(hexStr) {
    if (hexStr === null || hexStr === undefined) return "";
    const clean = String(hexStr).trim();
    if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
      return "";
    }
    const bytes = [];
    for (let i = 0; i < clean.length; i += 2) {
      bytes.push(parseInt(clean.slice(i, i + 2), 16));
    }
    let out = "";
    let i = 0;
    while (i < bytes.length) {
      const b0 = bytes[i];
      if (b0 < 0x80) {
        if (b0 !== 0) out += String.fromCharCode(b0);
        i += 1;
      } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
        const b1 = bytes[i + 1];
        if ((b1 & 0xc0) === 0x80) {
          const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
          if (cp >= 0x80) out += String.fromCharCode(cp);
          i += 2;
        } else {
          i += 1;
        }
      } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
        const b1 = bytes[i + 1];
        const b2 = bytes[i + 2];
        if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) {
          const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
          if (cp >= 0x800 && !(cp >= 0xd800 && cp <= 0xdfff)) {
            out += String.fromCharCode(cp);
          }
          i += 3;
        } else {
          i += 1;
        }
      } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
        const b1 = bytes[i + 1];
        const b2 = bytes[i + 2];
        const b3 = bytes[i + 3];
        if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80) {
          const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
          if (cp >= 0x10000 && cp <= 0x10ffff) {
            out += String.fromCodePoint(cp);
          }
          i += 4;
        } else {
          i += 1;
        }
      } else {
        i += 1;
      }
    }
    return out;
  }

  function parseSqliteJson(rawText) {
    if (!rawText) return [];
    const trimmed = String(rawText).trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? parsed : [];
  }

  function normalizePhoneE164(raw) {
    if (raw === null || raw === undefined) return "";
    const s = String(raw).trim();
    if (!s) return "";
    const hasPlus = s.startsWith("+");
    const digits = s.replace(/[^0-9]/g, "");
    if (!digits || digits.length < 7) return "";
    if (hasPlus) {
      return digits.length >= 8 ? "+" + digits : "";
    }
    if (digits.startsWith("011") && digits.length >= 11) {
      return "+" + digits.slice(3);
    }
    if (digits.length === 10) {
      return "+1" + digits;
    }
    if (digits.length === 11 && digits.startsWith("1")) {
      return "+" + digits;
    }
    return "";
  }

  function usLast10(e164) {
    if (
      typeof e164 === "string" &&
      e164.startsWith("+1") &&
      e164.length === 12 &&
      /^[0-9]+$/.test(e164.slice(1))
    ) {
      return e164.slice(2);
    }
    return "";
  }

  function normalizeEmail(raw) {
    if (raw === null || raw === undefined) return "";
    const s = String(raw).trim().toLowerCase();
    return s.indexOf("@") !== -1 ? s : "";
  }

  const mtFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: MT_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23"
  });

  function getMtParts(date) {
    const parts = mtFormatter.formatToParts(date);
    let year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (p.type === "year") year = parseInt(p.value, 10);
      else if (p.type === "month") month = parseInt(p.value, 10);
      else if (p.type === "day") day = parseInt(p.value, 10);
      else if (p.type === "hour") hour = parseInt(p.value, 10);
      else if (p.type === "minute") minute = parseInt(p.value, 10);
      else if (p.type === "second") second = parseInt(p.value, 10);
    }
    if (hour === 24) hour = 0;
    return { year, month, day, hour, minute, second };
  }

  function appleMessageDateToDate(rawDate) {
    if (rawDate === null || rawDate === undefined || rawDate === "") return null;
    const val = Number(rawDate);
    if (!Number.isFinite(val) || val <= 0) return null;
    const secSince2001 = val < 1e12 ? val : val / 1e9;
    const unixS = Math.floor(secSince2001 + APPLE_EPOCH_UNIX);
    return new Date(unixS * 1000);
  }

  function appleCallDateToDate(zdate) {
    if (zdate === null || zdate === undefined || zdate === "") return null;
    const val = Number(zdate);
    if (!Number.isFinite(val) || val <= 0) return null;
    const unixS = Math.floor(val + APPLE_EPOCH_UNIX);
    return new Date(unixS * 1000);
  }

  function mtIso(date) {
    const secMs = Math.floor(date.getTime() / 1000) * 1000;
    const d = new Date(secMs);
    const p = getMtParts(d);
    const localAsUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const offsetMin = Math.round((localAsUtcMs - secMs) / 60000);
    const sign = offsetMin >= 0 ? "+" : "-";
    const absMin = Math.abs(offsetMin);
    const offH = Math.floor(absMin / 60);
    const offM = absMin % 60;
    return (
      pad4(p.year) + "-" + pad2(p.month) + "-" + pad2(p.day) +
      "T" + pad2(p.hour) + ":" + pad2(p.minute) + ":" + pad2(p.second) +
      sign + pad2(offH) + ":" + pad2(offM)
    );
  }

  function mtDateStr(date) {
    const p = getMtParts(date);
    return pad4(p.year) + "-" + pad2(p.month) + "-" + pad2(p.day);
  }

  function daysBetweenMtDates(nowDate, earlierDate) {
    const a = getMtParts(nowDate);
    const b = getMtParts(earlierDate);
    const aUtc = Date.UTC(a.year, a.month - 1, a.day);
    const bUtc = Date.UTC(b.year, b.month - 1, b.day);
    return Math.round((aUtc - bUtc) / 86400000);
  }

  function utcMinuteKey(date) {
    return (
      pad4(date.getUTCFullYear()) +
      pad2(date.getUTCMonth() + 1) +
      pad2(date.getUTCDate()) +
      "T" +
      pad2(date.getUTCHours()) +
      pad2(date.getUTCMinutes())
    );
  }

  function dateToAppleSeconds(date) {
    return Math.floor(date.getTime() / 1000) - APPLE_EPOCH_UNIX;
  }

  function computeSinceDate(lastSyncIso, nowDate, daysOverride) {
    const now = nowDate || new Date();
    if (daysOverride !== null && daysOverride !== undefined && daysOverride !== "") {
      const d = Number(daysOverride);
      if (Number.isFinite(d) && d > 0) {
        return new Date(now.getTime() - d * 86400000);
      }
    }
    if (lastSyncIso) {
      const parsed = new Date(String(lastSyncIso));
      if (!isNaN(parsed.getTime())) {
        return new Date(parsed.getTime() - 7 * 86400000);
      }
    }
    return new Date(now.getTime() - 365 * 86400000);
  }

  function buildContactMatcher(lookupContacts) {
    const e164 = new Map();
    const us10 = new Map();
    const email = new Map();

    const addToMap = (map, key, cid) => {
      let set = map.get(key);
      if (!set) {
        set = new Set();
        map.set(key, set);
      }
      set.add(cid);
    };

    for (let i = 0; i < (lookupContacts || []).length; i++) {
      const c = lookupContacts[i] || {};
      const cid = String(c.contact_id || "").trim();
      if (!cid) continue;

      const altPhones = String(c.alt_phones_e164 || "").split(",");
      const phones = [c.phone_e164 || ""].concat(altPhones);
      for (let j = 0; j < phones.length; j++) {
        const norm = normalizePhoneE164(phones[j]);
        if (norm) {
          addToMap(e164, norm, cid);
          const l10 = usLast10(norm);
          if (l10) addToMap(us10, l10, cid);
        }
      }

      const altEmails = String(c.alt_emails || "").split(",");
      const emails = [c.email || ""].concat(altEmails);
      for (let j = 0; j < emails.length; j++) {
        const nem = normalizeEmail(emails[j]);
        if (nem) addToMap(email, nem, cid);
      }
    }

    return { e164, us10, email };
  }

  function matchHandle(rawHandle, matcher) {
    if (rawHandle === null || rawHandle === undefined) return new Set();
    const s = String(rawHandle).trim();
    if (!s) return new Set();
    if (s.indexOf("@") !== -1) {
      const em = normalizeEmail(s);
      const found = matcher.email.get(em);
      return found ? new Set(found) : new Set();
    }
    const norm = normalizePhoneE164(s);
    if (!norm) return new Set();
    const exact = matcher.e164.get(norm);
    if (exact && exact.size > 0) return new Set(exact);
    const l10 = usLast10(norm);
    if (l10) {
      const fb = matcher.us10.get(l10);
      if (fb && fb.size > 0) return new Set(fb);
    }
    return new Set();
  }

  function processMessageRows(rows, matcher, sinceDate) {
    const touches = [];
    let sharedHits = 0;
    const sinceMs = sinceDate.getTime();

    for (let i = 0; i < (rows || []).length; i++) {
      const r = rows[i] || {};
      const service = r.service;
      if (service && !ALLOWED_MSG_SERVICES.has(String(service))) continue;
      const dt = appleMessageDateToDate(r.date);
      if (!dt || dt.getTime() < sinceMs) continue;
      const cids = matchHandle(r.id, matcher);
      if (cids.size === 0) continue;
      if (cids.size > 1) sharedHits += 1;
      const direction = r.is_from_me ? "out" : "in";
      const sortedCids = Array.from(cids).sort();
      for (let j = 0; j < sortedCids.length; j++) {
        const cid = sortedCids[j];
        touches.push({
          contact_id: cid,
          touched_at: mtIso(dt),
          channel: "imessage",
          direction: direction,
          dedupe_key: "mac_sync:" + cid + ":imessage:" + utcMinuteKey(dt),
          _dt: dt
        });
      }
    }
    return { touches, sharedHits };
  }

  function mapCallChannel(serviceProvider, callType) {
    const sp = String(serviceProvider || "");
    if (sp === "com.apple.Telephony") return "phone";
    if (sp === "com.apple.FaceTime") {
      return Number(callType) === 8 ? "facetime_video" : "facetime_audio";
    }
    return null;
  }

  function processCallRows(rows, matcher, sinceDate) {
    const touches = [];
    let sharedHits = 0;
    const sinceMs = sinceDate.getTime();

    for (let i = 0; i < (rows || []).length; i++) {
      const r = rows[i] || {};
      const dur = Number(r.ZDURATION);
      if (r.ZDURATION === null || r.ZDURATION === undefined || !Number.isFinite(dur) || dur <= 0) {
        continue;
      }
      const ch = mapCallChannel(r.ZSERVICE_PROVIDER, r.ZCALLTYPE);
      if (!ch) continue;
      const dt = appleCallDateToDate(r.ZDATE);
      if (!dt || dt.getTime() < sinceMs) continue;

      const addr =
        r.ZADDRESS_HEX !== undefined && r.ZADDRESS_HEX !== null
          ? decodeHexUtf8(r.ZADDRESS_HEX)
          : r.ZADDRESS;
      const cids = matchHandle(addr, matcher);
      if (cids.size === 0) continue;
      if (cids.size > 1) sharedHits += 1;
      const direction = r.ZORIGINATED ? "out" : "in";
      const sortedCids = Array.from(cids).sort();
      for (let j = 0; j < sortedCids.length; j++) {
        const cid = sortedCids[j];
        touches.push({
          contact_id: cid,
          touched_at: mtIso(dt),
          channel: ch,
          direction: direction,
          dedupe_key: "mac_sync:" + cid + ":" + ch + ":" + utcMinuteKey(dt),
          _dt: dt
        });
      }
    }
    return { touches, sharedHits };
  }

  function reduceTouchesPerDay(touches) {
    const best = new Map();
    for (let i = 0; i < (touches || []).length; i++) {
      const t = touches[i];
      const dt = t._dt;
      const key = t.contact_id + "|" + t.channel + "|" + mtDateStr(dt);
      const prev = best.get(key);
      // CB-3: keep the latest timestamp, but remember if ANY message that day was outgoing
      const hadOut = t.direction === "out" || (prev ? prev._hadOut === true : false);
      if (!prev || dt.getTime() > prev._dt.getTime()) {
        best.set(key, Object.assign({}, t, { _hadOut: hadOut }));
      } else {
        prev._hadOut = hadOut;
      }
    }
    const values = Array.from(best.values());
    values.sort((a, b) => {
      if (a.contact_id < b.contact_id) return -1;
      if (a.contact_id > b.contact_id) return 1;
      if (a.touched_at < b.touched_at) return -1;
      if (a.touched_at > b.touched_at) return 1;
      return 0;
    });
    return values.map((t) => ({
      contact_id: t.contact_id,
      touched_at: t.touched_at,
      channel: t.channel,
      // CB-3: an incoming reply later the same day never hides Camron's outbound outreach
      direction: t._hadOut ? "out" : t.direction,
      dedupe_key: t.dedupe_key
    }));
  }

  function formatAbBirthday(zbirthday) {
    if (zbirthday === null || zbirthday === undefined || zbirthday === "") return "";
    const val = Number(zbirthday);
    if (!Number.isFinite(val)) return "";
    const unixMs = Math.floor(val + APPLE_EPOCH_UNIX) * 1000;
    const dt = new Date(unixMs);
    if (isNaN(dt.getTime())) return "";
    const year = dt.getUTCFullYear();
    const month = pad2(dt.getUTCMonth() + 1);
    const day = pad2(dt.getUTCDate());
    if (year <= 1605) {
      return month + "-" + day;
    }
    return pad4(year) + "-" + month + "-" + day;
  }

  function cleanRelatedLabel(label) {
    return String(label || "")
      .trim()
      .replace(/_\$!</g, "")
      .replace(/>!\$_/g, "")
      .toLowerCase();
  }

  function extractShortlistCandidates(abDbsData, msgRows, callRows, opts) {
    const options = opts || {};
    const now = options.nowDate || new Date();
    const maxCandidates = options.maxCandidates !== undefined ? options.maxCandidates : 100;
    const since365 = new Date(now.getTime() - 365 * 86400000);

    const merged = new Map();
    for (let d = 0; d < (abDbsData || []).length; d++) {
      const db = abDbsData[d] || {};
      const dbName = db.dbName || ("ab_" + d);

      const phonesByOwner = new Map();
      for (let i = 0; i < (db.phones || []).length; i++) {
        const row = db.phones[i];
        const owner = row.ZOWNER;
        if (!phonesByOwner.has(owner)) phonesByOwner.set(owner, []);
        phonesByOwner.get(owner).push(String(row.ZFULLNUMBER));
      }

      const emailsByOwner = new Map();
      for (let i = 0; i < (db.emails || []).length; i++) {
        const row = db.emails[i];
        const owner = row.ZOWNER;
        if (!emailsByOwner.has(owner)) emailsByOwner.set(owner, []);
        emailsByOwner.get(owner).push(String(row.ZADDRESSNORMALIZED));
      }

      const relByOwner = new Map();
      for (let i = 0; i < (db.related || []).length; i++) {
        const row = db.related[i];
        const cl = cleanRelatedLabel(row.ZLABEL);
        if (FAMILY_LABELS.has(cl)) {
          const owner = row.ZOWNER;
          if (!relByOwner.has(owner)) relByOwner.set(owner, []);
          relByOwner.get(owner).push(cl + ": " + String(row.ZNAME));
        }
      }

      for (let i = 0; i < (db.records || []).length; i++) {
        const r = db.records[i];
        const firstS = String(r.ZFIRSTNAME || "").trim();
        const lastS = String(r.ZLASTNAME || "").trim();
        const orgS = String(r.ZORGANIZATION || "").trim();
        if (!firstS && !lastS) continue; // Drop company-only cards

        const fullName = (firstS + " " + lastS).trim();
        const plink = r.ZPERSONLINK;
        const uid = r.ZUNIQUEID;
        const pk = r.Z_PK;
        const mergeKey = plink ? ("link:" + plink) : ("uid:" + (uid || pk) + ":" + dbName);

        let rec = merged.get(mergeKey);
        if (!rec) {
          rec = {
            name: fullName,
            org: orgS,
            phones_raw: [],
            phones_e164: [],
            emails: [],
            birthday: "",
            relations: [],
            apple_contact_id: String(uid || "")
          };
          merged.set(mergeKey, rec);
        }
        if (!rec.org && orgS) rec.org = orgS;
        if (!rec.birthday) rec.birthday = formatAbBirthday(r.ZBIRTHDAY);

        const pList = phonesByOwner.get(pk) || [];
        for (let j = 0; j < pList.length; j++) {
          const p = pList[j];
          const norm = normalizePhoneE164(p);
          if (norm && rec.phones_e164.indexOf(norm) === -1) {
            rec.phones_raw.push(p);
            rec.phones_e164.push(norm);
          }
        }

        const eList = emailsByOwner.get(pk) || [];
        for (let j = 0; j < eList.length; j++) {
          const nem = normalizeEmail(eList[j]);
          if (nem && rec.emails.indexOf(nem) === -1) {
            rec.emails.push(nem);
          }
        }

        const rList = relByOwner.get(pk) || [];
        for (let j = 0; j < rList.length; j++) {
          if (rec.relations.indexOf(rList[j]) === -1) {
            rec.relations.push(rList[j]);
          }
        }
      }
    }

    const validRecords = [];
    const lookupLike = [];
    let idx = 0;
    merged.forEach((rec) => {
      idx += 1;
      if (rec.phones_e164.length === 0 && rec.emails.length === 0) return;
      const cid = "CAND-" + idx;
      validRecords.push({ cid, rec });
      lookupLike.push({
        contact_id: cid,
        phone_e164: rec.phones_e164[0] || "",
        alt_phones_e164: rec.phones_e164.slice(1).join(","),
        email: rec.emails[0] || "",
        alt_emails: rec.emails.slice(1).join(",")
      });
    });

    const matcher = buildContactMatcher(lookupLike);
    const msgRes = processMessageRows(msgRows || [], matcher, since365);
    const callRes = processCallRows(callRows || [], matcher, since365);

    const countsByCid = new Map();
    const lastDtByCid = new Map();
    const allTouches = msgRes.touches.concat(callRes.touches);
    for (let i = 0; i < allTouches.length; i++) {
      const t = allTouches[i];
      const cid = t.contact_id;
      const dt = t._dt;
      countsByCid.set(cid, (countsByCid.get(cid) || 0) + 1);
      const prev = lastDtByCid.get(cid);
      if (!prev || dt.getTime() > prev.getTime()) {
        lastDtByCid.set(cid, dt);
      }
    }

    const scored = [];
    for (let i = 0; i < validRecords.length; i++) {
      const cid = validRecords[i].cid;
      const rec = validRecords[i].rec;
      const cnt = countsByCid.get(cid) || 0;
      const lastDt = lastDtByCid.get(cid) || null;
      const daysAgo = lastDt ? daysBetweenMtDates(now, lastDt) : null;

      let recencyPts = 0;
      if (daysAgo !== null && daysAgo <= 30) recencyPts = 4;
      else if (daysAgo !== null && daysAgo <= 90) recencyPts = 3;
      else if (daysAgo !== null && daysAgo <= 180) recencyPts = 2;
      else if (daysAgo !== null && daysAgo <= 365) recencyPts = 1;

      const hasBday = rec.birthday ? 1 : 0;
      const hasFam = rec.relations.length > 0 ? 1 : 0;
      const hasBoth = rec.phones_e164.length > 0 && rec.emails.length > 0 ? 1 : 0;

      const rawScore = 3.0 * Math.log(1 + cnt) + recencyPts + 2 * hasBday + 2 * hasFam + 1 * hasBoth;
      const score = Math.round(rawScore * 100) / 100;

      let tier = "Occasional";
      if (cnt >= 150 && daysAgo !== null && daysAgo <= 30) {
        tier = "Inner Circle";
      } else if (cnt >= 30 || hasFam) {
        tier = "Close Friends & Family";
      } else if (rec.org && cnt < 30) {
        tier = "Professional Network";
      }

      const reasons = [];
      if (cnt) reasons.push(cnt + " touches");
      if (daysAgo !== null) reasons.push("last " + daysAgo + "d ago");
      if (hasBday) reasons.push("birthday");
      if (hasFam) reasons.push("family");

      scored.push({
        name: rec.name,
        phone_raw: rec.phones_raw[0] || "",
        phone_e164: rec.phones_e164[0] || "",
        alt_phones_e164: rec.phones_e164.slice(1).join(","),
        email: rec.emails[0] || "",
        alt_emails: rec.emails.slice(1).join(","),
        birthday: rec.birthday,
        spouse_kids: rec.relations.join("; "),
        last_interaction: lastDt ? mtDateStr(lastDt) : "",
        interactions_12m: cnt,
        score: score,
        score_reason: reasons.length > 0 ? reasons.join(" · ") : "contact card",
        suggested_tier: tier,
        apple_contact_id: rec.apple_contact_id
      });
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (b.interactions_12m !== a.interactions_12m) return b.interactions_12m - a.interactions_12m;
      if (a.name < b.name) return -1;
      if (a.name > b.name) return 1;
      return 0;
    });

    return scored.slice(0, maxCandidates);
  }


  function decodeUtf8Bytes(bytes) {
    let out = "";
    let i = 0;
    while (i < bytes.length) {
      const b0 = bytes[i];
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
        i += 1;
      } else if ((b0 & 0xe0) === 0xc0 && i + 1 < bytes.length) {
        const b1 = bytes[i + 1];
        if ((b1 & 0xc0) === 0x80) {
          const cp = ((b0 & 0x1f) << 6) | (b1 & 0x3f);
          out += String.fromCharCode(cp);
          i += 2;
        } else {
          i += 1;
        }
      } else if ((b0 & 0xf0) === 0xe0 && i + 2 < bytes.length) {
        const b1 = bytes[i + 1];
        const b2 = bytes[i + 2];
        if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80) {
          const cp = ((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f);
          out += String.fromCharCode(cp);
          i += 3;
        } else {
          i += 1;
        }
      } else if ((b0 & 0xf8) === 0xf0 && i + 3 < bytes.length) {
        const b1 = bytes[i + 1];
        const b2 = bytes[i + 2];
        const b3 = bytes[i + 3];
        if ((b1 & 0xc0) === 0x80 && (b2 & 0xc0) === 0x80 && (b3 & 0xc0) === 0x80) {
          const cp =
            ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
          if (cp >= 0x10000 && cp <= 0x10ffff) {
            const u = cp - 0x10000;
            out += String.fromCharCode(0xd800 | (u >> 10), 0xdc00 | (u & 0x3ff));
          }
          i += 4;
        } else {
          i += 1;
        }
      } else {
        i += 1;
      }
    }
    return out;
  }

  /**
   * Pure-JS fallback extractor for macOS Ventura/Sonoma NSArchiver typedstream attributedBody hex.
   * Extracts the UTF-8 payload following the NSString marker + '+' (0x2B) length prefix.
   */
  function decodeAttributedBodyHexFallback(hexStr) {
    if (!hexStr) return "";
    const clean = String(hexStr).trim();
    if (!clean || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return "";
    const bytes = [];
    for (let i = 0; i < clean.length; i += 2) {
      bytes.push(parseInt(clean.slice(i, i + 2), 16));
    }
    // Find "NSString" (4E 53 53 74 72 69 6E 67)
    const marker = [0x4e, 0x53, 0x53, 0x74, 0x72, 0x69, 0x6e, 0x67];
    let pos = -1;
    for (let i = 0; i <= bytes.length - marker.length; i++) {
      let ok = true;
      for (let m = 0; m < marker.length; m++) {
        if (bytes[i + m] !== marker[m]) { ok = false; break; }
      }
      if (ok) { pos = i + marker.length; break; }
    }
    if (pos === -1) return "";

    // Find '+' (0x2B) within next 32 bytes
    let plusIdx = -1;
    const scanEnd = Math.min(bytes.length - 2, pos + 32);
    for (let j = pos; j < scanEnd; j++) {
      if (bytes[j] === 0x2b) { plusIdx = j; break; }
    }
    if (plusIdx === -1) return "";

    let lenIdx = plusIdx + 1;
    if (lenIdx >= bytes.length) return "";
    let strLen = 0;
    let startIdx = 0;
    const b = bytes[lenIdx];
    if (b < 0x80) {
      strLen = b;
      startIdx = lenIdx + 1;
    } else if (b === 0x81 && lenIdx + 2 < bytes.length) {
      strLen = bytes[lenIdx + 1] | (bytes[lenIdx + 2] << 8);
      startIdx = lenIdx + 3;
    } else if (b === 0x82 && lenIdx + 4 < bytes.length) {
      strLen =
        (bytes[lenIdx + 1]) |
        (bytes[lenIdx + 2] << 8) |
        (bytes[lenIdx + 3] << 16) |
        (bytes[lenIdx + 4] << 24);
      startIdx = lenIdx + 5;
    } else {
      return "";
    }
    if (strLen <= 0 || startIdx + strLen > bytes.length) return "";
    return decodeUtf8Bytes(bytes.slice(startIdx, startIdx + strLen));
  }

  function cleanContextSnippet(raw, maxLen) {
    const limit = maxLen || 240;
    if (raw === null || raw === undefined) return "";
    let s = String(raw)
      .replace(/[\u0000-\u001F\u007F\uFFFC]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!s) return "";
    if (s.length > limit) {
      s = s.slice(0, limit - 1).trim() + "\u2026";
    }
    return s;
  }

  /**
   * Bounded v2 snippet extractor: keeps strictly the 5 newest non-empty 1:1 iMessages
   * per matched curated contact_id, trimmed to <=240 chars single-line.
   */
  function extractRecentContextMessages(msgRows, matcher, options) {
    const opts = options || {};
    const maxPerContact = opts.maxPerContact || 5;
    const maxSnippetLen = opts.maxSnippetLen || 240;
    const decodeAttrHex = typeof opts.decodeAttrHex === "function"
      ? opts.decodeAttrHex
      : decodeAttributedBodyHexFallback;

    const byContact = Object.create(null);
    const seenKeys = Object.create(null);

    for (let i = 0; i < (msgRows || []).length; i++) {
      const row = msgRows[i];
      if (!row) continue;
      const handle = row.handle_id !== undefined ? row.handle_id : row.id;
      const matchedCids = Array.from(matchHandle(handle, matcher));
      if (!matchedCids || matchedCids.length === 0) continue;

      const dt = appleMessageDateToDate(row.date);
      if (!dt) continue;

      let rawText = row.text !== null && row.text !== undefined ? String(row.text) : "";
      if (!rawText.trim() && row.attr_hex) {
        try {
          rawText = decodeAttrHex(String(row.attr_hex)) || "";
        } catch (_) {
          rawText = "";
        }
      }
      const snippet = cleanContextSnippet(rawText, maxSnippetLen);
      if (!snippet) continue;

      const direction = Number(row.is_from_me) === 1 ? "out" : "in";
      const iso = mtIso(dt);
      const ts = dt.getTime();
      const baseKey = row.guid ? String(row.guid) : String(row.rowid || row.ROWID || ts);

      for (let ci = 0; ci < matchedCids.length; ci++) {
        const cid = matchedCids[ci];
        const sk = "imsg:" + baseKey + (matchedCids.length > 1 ? (":" + cid) : "");
        if (seenKeys[sk]) continue;
        seenKeys[sk] = true;
        if (!byContact[cid]) byContact[cid] = [];
        byContact[cid].push({
          contact_id: cid,
          channel: "iMessage",
          direction: direction,
          timestamp_iso: iso,
          _ts: ts,
          snippet: snippet,
          subject: "",
          source_key: sk
        });
      }
    }

    const out = [];
    const cids = Object.keys(byContact).sort();
    for (let i = 0; i < cids.length; i++) {
      const list = byContact[cids[i]];
      list.sort((a, b) => (b._ts !== a._ts ? b._ts - a._ts : (a.source_key < b.source_key ? 1 : -1)));
      const top = list.slice(0, maxPerContact);
      for (let j = 0; j < top.length; j++) {
        const item = top[j];
        out.push({
          contact_id: item.contact_id,
          channel: item.channel,
          direction: item.direction,
          timestamp_iso: item.timestamp_iso,
          snippet: item.snippet,
          subject: "",
          source_key: item.source_key
        });
      }
    }
    return out;
  }


  /**
   * v3: Extract curated-only contact birthdays (ZABCDRECORD.ZBIRTHDAY) and
   * anniversaries (ZABCDCUSTOMDATE where ZLABEL contains 'anniversary')
   * matched strictly against contacts returned by sync.lookup.
   */
  function extractContactDates(abDbsData, matcher) {
    const byContactId = new Map();
    for (let d = 0; d < (abDbsData || []).length; d++) {
      const db = abDbsData[d] || {};
      const phonesByOwner = new Map();
      for (let i = 0; i < (db.phones || []).length; i++) {
        const row = db.phones[i];
        if (!phonesByOwner.has(row.ZOWNER)) phonesByOwner.set(row.ZOWNER, []);
        phonesByOwner.get(row.ZOWNER).push(String(row.ZFULLNUMBER));
      }
      const emailsByOwner = new Map();
      for (let i = 0; i < (db.emails || []).length; i++) {
        const row = db.emails[i];
        if (!emailsByOwner.has(row.ZOWNER)) emailsByOwner.set(row.ZOWNER, []);
        emailsByOwner.get(row.ZOWNER).push(String(row.ZADDRESSNORMALIZED));
      }
      const annivByOwner = new Map();
      for (let i = 0; i < (db.dates || []).length; i++) {
        const row = db.dates[i];
        const lbl = cleanRelatedLabel(row.ZLABEL);
        if (lbl.indexOf("anniversary") !== -1) {
          const fmt = formatAbBirthday(row.ZDATE);
          if (fmt && !annivByOwner.has(row.ZOWNER)) {
            annivByOwner.set(row.ZOWNER, fmt);
          }
        }
      }

      for (let i = 0; i < (db.records || []).length; i++) {
        const r = db.records[i];
        const bday = formatAbBirthday(r.ZBIRTHDAY);
        const anniv = annivByOwner.get(r.Z_PK) || "";
        if (!bday && !anniv) continue;

        const handles = (phonesByOwner.get(r.Z_PK) || []).concat(emailsByOwner.get(r.Z_PK) || []);
        const matchedIds = new Set();
        for (let h = 0; h < handles.length; h++) {
          const ids = matchHandle(handles[h], matcher);
          ids.forEach((id) => matchedIds.add(id));
        }
        matchedIds.forEach((cid) => {
          const cur = byContactId.get(cid) || { contact_id: cid, birthday: "", anniversary: "" };
          if (!cur.birthday && bday) cur.birthday = bday;
          if (!cur.anniversary && anniv) cur.anniversary = anniv;
          byContactId.set(cid, cur);
        });
      }
    }
    const out = [];
    byContactId.forEach((v) => {
      if (v.birthday || v.anniversary) out.push(v);
    });
    out.sort((a, b) => String(a.contact_id).localeCompare(String(b.contact_id)));
    return out;
  }

  const exportsObj = {
    APPLE_EPOCH_UNIX,
    MT_TIMEZONE,
    ALLOWED_MSG_SERVICES,
    FAMILY_LABELS,
    SQL,
    buildCallsSql,
    decodeHexUtf8,
    parseSqliteJson,
    normalizePhoneE164,
    usLast10,
    normalizeEmail,
    appleMessageDateToDate,
    appleCallDateToDate,
    mtIso,
    mtDateStr,
    daysBetweenMtDates,
    utcMinuteKey,
    dateToAppleSeconds,
    computeSinceDate,
    buildContactMatcher,
    matchHandle,
    processMessageRows,
    mapCallChannel,
    processCallRows,
    reduceTouchesPerDay,
    formatAbBirthday,
    cleanRelatedLabel,
    extractShortlistCandidates,
    decodeAttributedBodyHexFallback,
    cleanContextSnippet,
    extractRecentContextMessages,
    extractContactDates
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exportsObj;
  }
  root.CRMCore = exportsObj;
})(typeof globalThis !== "undefined" ? globalThis : this);
