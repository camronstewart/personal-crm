/* Personal CRM — paste / vCard contact parser (no personal data; synthetic tests only) */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.CrmImportParse = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
  const PHONE_RE = /(?:\+?\d[\d\s().-]{7,}\d)/g;

  function trimStr(v) {
    return String(v == null ? "" : v).trim();
  }

  function collapseWs(v) {
    return trimStr(v).replace(/\s+/g, " ");
  }

  function digitsOnly(v) {
    return String(v || "").replace(/\D/g, "");
  }

  function looksLikePhone(raw) {
    const s = trimStr(raw);
    if (!s) return false;
    const digits = digitsOnly(s);
    if (s.charAt(0) === "+") return digits.length >= 8 && digits.length <= 15;
    return digits.length === 10 || (digits.length === 11 && digits.charAt(0) === "1");
  }

  function looksLikeEmail(raw) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimStr(raw));
  }

  function normalizeNameKey(name) {
    return collapseWs(name).toLowerCase().replace(/[^a-z0-9\s]/g, "").replace(/\s+/g, " ").trim();
  }

  function normalizeEmailKey(email) {
    return trimStr(email).toLowerCase();
  }

  function normalizePhoneKey(phone) {
    const digits = digitsOnly(phone);
    if (!digits) return "";
    if (digits.length === 11 && digits.charAt(0) === "1") return digits.slice(1);
    return digits;
  }

  function emptyContact() {
    return { name: "", phone: "", email: "", note: "", source: "line" };
  }

  function decodeQuotedPrintable(input) {
    const s = String(input || "").replace(/=\r?\n/g, "");
    return s.replace(/=([0-9A-Fa-f]{2})/g, function (_, hex) {
      return String.fromCharCode(parseInt(hex, 16));
    });
  }

  function unfoldVCard(text) {
    return String(text || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n[ \t]/g, "");
  }

  function parseVCardProperty(line) {
    const idx = line.indexOf(":");
    if (idx === -1) return null;
    const left = line.slice(0, idx);
    let value = line.slice(idx + 1);
    const parts = left.split(";");
    const name = String(parts[0] || "").toUpperCase();
    const params = parts.slice(1).map(function (p) { return p.toUpperCase(); });
    const encoding = params.some(function (p) { return p.indexOf("QUOTED-PRINTABLE") !== -1 || p === "ENCODING=QUOTED-PRINTABLE"; });
    if (encoding) value = decodeQuotedPrintable(value);
    value = value.replace(/\\n/gi, "\n").replace(/\\,/g, ",").replace(/\\;/g, ";").replace(/\\\\/g, "\\");
    return { name: name, value: trimStr(value) };
  }

  function nameFromN(nValue) {
    const bits = String(nValue || "").split(";");
    const family = trimStr(bits[0]);
    const given = trimStr(bits[1]);
    const additional = trimStr(bits[2]);
    const prefix = trimStr(bits[3]);
    const suffix = trimStr(bits[4]);
    return collapseWs([prefix, given, additional, family, suffix].filter(Boolean).join(" "));
  }

  function parseVCards(text) {
    const unfolded = unfoldVCard(text);
    const cards = [];
    const re = /BEGIN:VCARD([\s\S]*?)END:VCARD/gi;
    let match;
    while ((match = re.exec(unfolded))) {
      const body = match[1] || "";
      const lines = body.split("\n").map(function (l) { return l.trim(); }).filter(Boolean);
      let fn = "";
      let nName = "";
      const phones = [];
      const emails = [];
      const notes = [];
      let org = "";
      for (let i = 0; i < lines.length; i++) {
        const prop = parseVCardProperty(lines[i]);
        if (!prop || !prop.value) continue;
        if (prop.name === "FN") fn = prop.value;
        else if (prop.name === "N") nName = nameFromN(prop.value);
        else if (prop.name === "TEL" && looksLikePhone(prop.value)) phones.push(prop.value);
        else if (prop.name === "EMAIL" && looksLikeEmail(prop.value)) emails.push(prop.value);
        else if (prop.name === "NOTE") notes.push(prop.value.replace(/\s+/g, " "));
        else if (prop.name === "ORG") org = prop.value.split(";")[0].trim();
        else if (prop.name === "TITLE" && !notes.length) notes.push(prop.value);
      }
      const name = collapseWs(fn || nName);
      if (!name) continue;
      let note = notes.join(" · ");
      if (!note && org) note = "from " + org;
      cards.push({
        name: name,
        phone: phones[0] || "",
        email: emails[0] || "",
        note: note,
        source: "vcard"
      });
    }
    return cards;
  }

  function extractEmails(text) {
    const found = [];
    const leftover = String(text || "").replace(EMAIL_RE, function (m) {
      found.push(m);
      return " ";
    });
    return { emails: found, leftover: leftover };
  }

  function extractPhones(text) {
    const found = [];
    const leftover = String(text || "").replace(PHONE_RE, function (m) {
      if (looksLikePhone(m)) {
        found.push(collapseWs(m));
        return " ";
      }
      return m;
    });
    return { phones: found, leftover: leftover };
  }

  function splitNameAndNote(text) {
    const raw = collapseWs(String(text || "").replace(/[|,;]+/g, " ").replace(/^[\s,;|]+|[\s,;|]+$/g, ""));
    if (!raw) return { name: "", note: "" };

    const paren = /^(.*?)\s*\((.+)\)\s*$/.exec(raw);
    if (paren && collapseWs(paren[1])) {
      return { name: collapseWs(paren[1]), note: collapseWs(paren[2]) };
    }

    const dash = /^(.*?)\s+[—–-]\s+(.+)$/.exec(raw);
    if (dash && collapseWs(dash[1])) {
      return { name: collapseWs(dash[1]), note: collapseWs(dash[2]) };
    }

    const fromAt = /^(.*?)\s+((?:from|at)\s+.+)$/i.exec(raw);
    if (fromAt && collapseWs(fromAt[1])) {
      const name = collapseWs(fromAt[1]);
      const words = name.split(" ");
      if (words.length <= 4) {
        return { name: name, note: collapseWs(fromAt[2]) };
      }
    }

    return { name: raw, note: "" };
  }

  function parseLine(line) {
    const original = trimStr(line);
    if (!original) return null;

    const emailHit = extractEmails(original);
    const phoneHit = extractPhones(emailHit.leftover);
    let leftover = collapseWs(phoneHit.leftover.replace(/[<>]/g, " "));

    const commaParts = leftover.split(",").map(function (p) { return collapseWs(p); }).filter(Boolean);
    let name = "";
    let note = "";
    if (commaParts.length > 1) {
      name = commaParts[0];
      note = commaParts.slice(1).join(", ");
      const nested = splitNameAndNote(name);
      if (nested.note && !note) {
        name = nested.name;
        note = nested.note;
      } else if (nested.note) {
        name = nested.name;
        note = collapseWs(nested.note + " · " + note);
      }
    } else {
      const split = splitNameAndNote(leftover);
      name = split.name;
      note = split.note;
    }

    name = collapseWs(name.replace(/^["']+|["']+$/g, ""));
    if (!name) return null;

    return {
      name: name,
      phone: phoneHit.phones[0] || "",
      email: emailHit.emails[0] || "",
      note: note,
      source: "line"
    };
  }

  function parseImportText(text) {
    const raw = String(text || "");
    if (/BEGIN:VCARD/i.test(raw)) return parseVCards(raw);
    const lines = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const parsed = parseLine(lines[i]);
      if (parsed) out.push(parsed);
    }
    return out;
  }

  function contactKeys(contact) {
    return {
      name: normalizeNameKey(contact && (contact.name || contact.display_name)),
      email: normalizeEmailKey(contact && contact.email),
      phone: normalizePhoneKey(contact && (contact.phone || contact.phone_raw || contact.phone_e164))
    };
  }

  function findDuplicateMatch(candidate, existingList) {
    const keys = contactKeys(candidate);
    const list = Array.isArray(existingList) ? existingList : [];
    for (let i = 0; i < list.length; i++) {
      const other = list[i];
      if (!other) continue;
      const ok = contactKeys(other);
      if (keys.email && ok.email && keys.email === ok.email) {
        return { reason: "email", match: other };
      }
      if (keys.phone && ok.phone && keys.phone === ok.phone) {
        return { reason: "phone", match: other };
      }
      if (keys.name && ok.name && keys.name === ok.name) {
        return { reason: "name", match: other };
      }
    }
    return null;
  }

  function flagDuplicates(parsedList, existingContacts) {
    const rows = Array.isArray(parsedList) ? parsedList : [];
    const existing = Array.isArray(existingContacts) ? existingContacts : [];
    const seen = [];
    return rows.map(function (row, idx) {
      const copy = {
        name: row.name || "",
        phone: row.phone || "",
        email: row.email || "",
        note: row.note || "",
        source: row.source || "line",
        duplicate: false,
        duplicate_reason: "",
        duplicate_of: ""
      };
      const existingHit = findDuplicateMatch(copy, existing);
      if (existingHit) {
        copy.duplicate = true;
        copy.duplicate_reason = existingHit.reason;
        copy.duplicate_of = existingHit.match.name || existingHit.match.contact_id || "existing contact";
      } else {
        const batchHit = findDuplicateMatch(copy, seen);
        if (batchHit) {
          copy.duplicate = true;
          copy.duplicate_reason = "batch";
          copy.duplicate_of = batchHit.match.name || "another pasted contact";
        }
      }
      seen.push(copy);
      copy._idx = idx;
      return copy;
    });
  }

  return {
    parseImportText: parseImportText,
    parseLine: parseLine,
    parseVCards: parseVCards,
    flagDuplicates: flagDuplicates,
    findDuplicateMatch: findDuplicateMatch,
    normalizeNameKey: normalizeNameKey,
    looksLikePhone: looksLikePhone,
    looksLikeEmail: looksLikeEmail
  };
});
