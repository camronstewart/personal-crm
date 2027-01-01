/* Personal CRM API client — POST text/plain JSON, idempotent request_id, localStorage session & read cache */
(function () {
  const SESSION_KEY = "crm_session_v1";
  const TODAY_CACHE_KEY = "crm_today_cache_v1";
  const RECENT_KEY = "crm_recent_contacts_v1";

  class CrmApiError extends Error {
    constructor(code, message) {
      super(message || code || "Request failed");
      this.name = "CrmApiError";
      this.code = code || "ERROR";
    }
  }

  function getConfig() {
    return window.CRM_CONFIG || { WEB_APP_URL: "", OAUTH_CLIENT_ID: "" };
  }


  const IS_DEMO = (function () {
    try {
      return new URLSearchParams(window.location.search).get("demo") === "1";
    } catch (_) {
      return false;
    }
  })();

  const DEMO_STATE = {
    contacts: [
      {
        contact_id: "P-001", name: "EXAMPLE Alex Rivera", first_name: "Alex",
        phone_raw: "(801) 555-0101", phone_e164: "+18015550101", alt_phones_e164: "",
        email: "alex@example.com", alt_emails: "", preferred_channel: "iMessage",
        tier: "Inner Circle", cadence_days: 30, cadence_days_override: "",
        birthday: "1990-12-24", anniversary: "2018-12-28",
        spouse_kids: "Sam and Riley (8)", spouse_name: "Sam", kids: "Riley (8)",
        how_we_know: "College roommate", tags: ["College", "BYU football"],
        context_note: "College roommate · loves hiking",
        pending_suggestions: 2,
        holiday_override: "", muted: false, snoozed_until: "",
        last_touched_at: "2026-11-10T10:00:00-07:00", last_touched_channel: "imessage",
        days_since: 44, overdue: true
      },
      {
        contact_id: "P-002", name: "EXAMPLE Jordan Lee", first_name: "Jordan",
        phone_raw: "(801) 555-0102", phone_e164: "+18015550102", alt_phones_e164: "",
        email: "jordan@example.com", alt_emails: "", preferred_channel: "Gmail",
        tier: "Close Friends & Family", cadence_days: 75, cadence_days_override: "",
        birthday: "01-03", anniversary: "",
        spouse_kids: "", spouse_name: "", kids: "", how_we_know: "Work mentor",
        tags: ["Work"], context_note: "Work mentor · startup advisor",
        pending_suggestions: 0,
        holiday_override: "", muted: false, snoozed_until: "",
        last_touched_at: "2026-10-01T10:00:00-07:00", last_touched_channel: "gmail",
        days_since: 84, overdue: true
      },
      {
        contact_id: "P-003", name: "EXAMPLE Casey Morgan", first_name: "Casey",
        phone_raw: "(801) 555-0103", phone_e164: "+18015550103", alt_phones_e164: "",
        email: "casey@example.com", alt_emails: "", preferred_channel: "iMessage",
        tier: "Professional Network", cadence_days: 120, cadence_days_override: "",
        birthday: "05-14", anniversary: "01-06",
        spouse_kids: "Morgan", spouse_name: "Morgan", kids: "", how_we_know: "Church ward",
        tags: ["Church", "Work"], context_note: "Work peer · church friend",
        pending_suggestions: 0,
        holiday_override: "", muted: false, snoozed_until: "",
        last_touched_at: "2026-12-10T10:00:00-07:00", last_touched_channel: "imessage",
        days_since: 14, overdue: false
      },
      {
        contact_id: "P-004", name: "EXAMPLE Taylor Brooks", first_name: "Taylor",
        phone_raw: "(801) 555-0104", phone_e164: "+18015550104", alt_phones_e164: "",
        email: "taylor@example.com", alt_emails: "", preferred_channel: "iMessage",
        tier: "Close Friends & Family", cadence_days: 75, cadence_days_override: "",
        birthday: "", anniversary: "", spouse_kids: "", spouse_name: "", kids: "",
        how_we_know: "Season tickets", tags: ["BYU football", "Neighbor"],
        context_note: "EXAMPLE contact · season tickets",
        pending_suggestions: 0, holiday_override: "", muted: false, snoozed_until: "",
        last_touched_at: "2026-12-01T10:00:00-07:00", last_touched_channel: "imessage",
        days_since: 23, overdue: false
      },
      {
        contact_id: "P-005", name: "EXAMPLE Morgan Ellis", first_name: "Morgan",
        phone_raw: "(801) 555-0105", phone_e164: "+18015550105", alt_phones_e164: "",
        email: "morgan@example.com", alt_emails: "", preferred_channel: "iMessage",
        tier: "Close Friends & Family", cadence_days: 75, cadence_days_override: "",
        birthday: "", anniversary: "", spouse_kids: "", spouse_name: "", kids: "",
        how_we_know: "College friend", tags: ["BYU football", "College"],
        context_note: "EXAMPLE contact · tailgate crew",
        pending_suggestions: 0, holiday_override: "", muted: false, snoozed_until: "",
        last_touched_at: "2026-11-18T10:00:00-07:00", last_touched_channel: "imessage",
        days_since: 36, overdue: false
      },
      {
        contact_id: "P-006", name: "EXAMPLE Jamie Park", first_name: "Jamie",
        phone_raw: "(801) 555-0106", phone_e164: "+18015550106", alt_phones_e164: "",
        email: "jamie@example.com", alt_emails: "", preferred_channel: "Gmail",
        tier: "Professional Network", cadence_days: 120, cadence_days_override: "",
        birthday: "", anniversary: "", spouse_kids: "", spouse_name: "", kids: "",
        how_we_know: "Alumni group", tags: ["BYU football"],
        context_note: "EXAMPLE contact · prefers Gmail",
        pending_suggestions: 0, holiday_override: "", muted: false, snoozed_until: "",
        last_touched_at: "2026-11-02T10:00:00-07:00", last_touched_channel: "gmail",
        days_since: 52, overdue: false
      },
      {
        contact_id: "P-007", name: "EXAMPLE Drew Carter", first_name: "Drew",
        phone_raw: "(801) 555-0107", phone_e164: "+18015550107", alt_phones_e164: "",
        email: "drew@example.com", alt_emails: "", preferred_channel: "iMessage",
        tier: "Inner Circle", cadence_days: 30, cadence_days_override: "",
        birthday: "", anniversary: "", spouse_kids: "", spouse_name: "", kids: "",
        how_we_know: "Brother-in-law", tags: ["BYU football", "Family"],
        context_note: "EXAMPLE contact · touched 2d ago",
        pending_suggestions: 0, holiday_override: "", muted: false, snoozed_until: "",
        last_touched_at: "2026-12-22T10:00:00-07:00", last_touched_channel: "imessage",
        days_since: 2, overdue: false
      }
    ],
    group_nudges: {},
    life_events: [
      {
        event_id: "E-demo0001",
        contact_id: "P-003",
        kind: "mission",
        label: "EXAMPLE Josh mission to Brazil",
        event_date: "2026-10-01",
        checkin_offsets: ["1mo", "3mo", "12mo", { date: "2028-10-01", label: "homecoming" }],
        schedule: [
          { n: 1, date: "2026-11-01", label: "1mo" },
          { n: 2, date: "2027-01-01", label: "3mo" },
          { n: 3, date: "2027-10-01", label: "12mo" },
          { n: 4, date: "2028-10-01", label: "homecoming" }
        ],
        next_checkin_on: "2027-01-01",
        checkin_n: 2,
        status: "active",
        source_note_id: "N-demo0002",
        tone: "normal"
      }
    ],
    items: [
      {
        queue_id: "Q-demo1", contact_id: "P-001", name: "EXAMPLE Alex Rivera",
        trigger_type: "birthday", badge: "🎂 Birthday", due_date: "2026-12-24",
        days_overdue: 0, channel: "iMessage", phone_e164: "+18015550101", email: "alex@example.com",
        draft_text: "Happy Birthday Alex! Hope you and Sam have an awesome day.",
        draft_subject: "", status: "pending", draft_source: "template",
        last_touched_at: "2026-11-10T10:00:00-07:00",
        context_note: "College roommate · loves hiking",
        tags: ["College", "BYU football"], spouse_name: "Sam", kids: "Riley (8)",
        how_we_know: "College roommate", spouse_kids: "Sam and Riley (8)",
        pending_suggestions: 1,
        tier: "Inner Circle", cadence_days: 30, cadence_days_override: "",
        birthday: "1990-12-24", anniversary: "2018-12-28", recent_context: []
      },
      {
        queue_id: "Q-demo-life", contact_id: "P-003", name: "EXAMPLE Casey Morgan",
        trigger_type: "life_event", badge: "🌱 Follow-up", due_date: "2027-01-01",
        days_overdue: 0, channel: "iMessage", phone_e164: "+18015550103", email: "casey@example.com",
        draft_text: "Hey Casey, can't believe it's been 3 months since Josh left for Brazil. How's it going out there?",
        draft_subject: "", status: "pending", draft_source: "template", event_id: "E-demo0001",
        life_event: {
          event_id: "E-demo0001", kind: "mission", label: "EXAMPLE Josh mission to Brazil",
          event_date: "2026-10-01", checkin_n: 2, tone: "normal",
          reason_line: "EXAMPLE Josh mission to Brazil (3 months out). Check in with Casey?"
        },
        talked_recently: false,
        last_touched_at: "2026-12-10T10:00:00-07:00",
        context_note: "Work peer · church friend", tags: ["Church", "Work"],
        tier: "Professional Network", cadence_days: 120, recent_context: []
      },
      {
        queue_id: "Q-demo2", contact_id: "P-002", name: "EXAMPLE Jordan Lee",
        trigger_type: "overdue", badge: "⏰ Overdue", due_date: "2026-12-24",
        days_overdue: 9, channel: "Gmail", phone_e164: "+18015550102", email: "jordan@example.com",
        draft_text: "Hey Jordan, been a little while — how are things going?",
        draft_subject: "Checking in", status: "pending", draft_source: "template",
        last_touched_at: "2026-10-01T10:00:00-07:00",
        context_note: "Work mentor · startup advisor",
        tags: ["Work"], spouse_name: "", kids: "", how_we_know: "Work mentor",
        spouse_kids: "", pending_suggestions: 0,
        tier: "Close Friends & Family", cadence_days: 75, cadence_days_override: "",
        birthday: "01-03", anniversary: "", recent_context: []
      }
    ],
    upcoming_dates: [
      { contact_id: "P-001", person_id: "P-001", display_name: "EXAMPLE Alex Rivera", first_name: "Alex", kind: "birthday", date_mmdd: "12-24", date_ymd: "2026-12-24", days_until: 0 },
      { contact_id: "P-001", person_id: "P-001", display_name: "EXAMPLE Alex Rivera", first_name: "Alex", kind: "anniversary", date_mmdd: "12-28", date_ymd: "2026-12-28", days_until: 4 },
      { contact_id: "P-002", person_id: "P-002", display_name: "EXAMPLE Jordan Lee", first_name: "Jordan", kind: "birthday", date_mmdd: "01-03", date_ymd: "2027-01-03", days_until: 10 },
      { contact_id: "P-003", person_id: "P-003", display_name: "EXAMPLE Casey Morgan", first_name: "Casey", kind: "anniversary", date_mmdd: "01-06", date_ymd: "2027-01-06", days_until: 13 }
    ],
    notes: {
      "P-001": [
        { note_id: "N-demo1", contact_id: "P-001", noted_on: "2026-12-20", note_text: "Asked about Riley starting soccer", created_at: "2026-12-20T10:00:00-07:00" }
      ]
    },
    suggestions: {
      "P-001": [
        { suggestion_id: "S-demo1", contact_id: "P-001", fact_text: "EXAMPLE Sam started a new job downtown", field_hint: "notes", source: "iMessage", source_date: "2026-12-18", status: "pending", created_at: "2026-12-18T18:00:00-07:00" },
        { suggestion_id: "S-demo-life-1", contact_id: "P-001", fact_text: "EXAMPLE Sam started a new job at Wasatch Tech", field_hint: "life_event", event_type: "job", event_date: "2027-01-01", checkin_offsets: ["2w", "3mo"], source: "iMessage", source_date: "2026-12-30", source_ref: "context:C-demo1", dedupe_key: "p-001|job|2027-01-01", status: "pending", created_at: "2027-01-01T07:00:00-07:00" }
      ]
    },
    tags: ["BYU football", "Church", "College", "Work", "Family", "Neighbor"],
    config: {
      cadence_inner_circle: "30", cadence_close: "75", cadence_professional: "120",
      birthday_headsup_days: "2", calendar_match_enabled: "TRUE",
      last_mac_sync_at: "2026-12-24T09:24:00-07:00", last_gmail_sync_at: "2026-12-24T19:44:00-07:00"
    }
  };


  function demoOutreachRank(triggerType) {
    const t = String(triggerType || "");
    if (t === "birthday" || t === "anniversary" || t === "birthday_heads_up" || t === "holiday" || t === "campaign") return 1;
    if (t === "life_event") return 2;
    if (t === "group") return 3;
    return 4;
  }

  function demoOffsetDate(eventDate, spec) {
  const d = String(eventDate || "2027-01-01").slice(0, 10);
  if (spec && typeof spec === "object" && spec.date) return String(spec.date).slice(0, 10);
  const s = String(spec || "").trim().toLowerCase();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = /^(\d+)(d|w|mo|y)$/.exec(s);
  const parts = d.split("-").map(Number);
  const addDays = (n) => { const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2] + n)); return dt.toISOString().slice(0, 10); };
  const addMonths = (n) => {
    const mm = parts[1] - 1 + n;
    const y = parts[0] + Math.floor(mm / 12);
    const mo = ((mm % 12) + 12) % 12;
    const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
    return y + "-" + String(mo + 1).padStart(2, "0") + "-" + String(Math.min(parts[2], last)).padStart(2, "0");
  };
  if (s === "weekly") return addDays(7);
  if (!m) return d;
  const n = Number(m[1]);
  if (m[2] === "d") return addDays(n);
  if (m[2] === "w") return addDays(n * 7);
  if (m[2] === "mo") return addMonths(n);
  return addMonths(n * 12);
}

function demoFilterOneCardPerContact(items) {
    const open = items.filter((i) => i.status === "pending" || i.status === "opened");
    const bestByCid = {};
    open.forEach((it) => {
      const cid = String(it.contact_id || "");
      const prev = bestByCid[cid];
      if (!prev) {
        bestByCid[cid] = it;
        return;
      }
      const rNew = demoOutreachRank(it.trigger_type);
      const rOld = demoOutreachRank(prev.trigger_type);
      if (rNew < rOld) {
        bestByCid[cid] = it;
      } else if (rNew === rOld && it.status === "opened" && prev.status !== "opened") {
        bestByCid[cid] = it;
      }
    });
    return open.filter((it) => bestByCid[String(it.contact_id || "")] === it);
  }

  async function demoCall(action, payload) {
    const p = payload || {};
    if (action === "today.get") {
      const visibleToday = demoFilterOneCardPerContact(DEMO_STATE.items);
      return {
        items: visibleToday,
        summary: {
          due_today_count: visibleToday.length,
          last_mac_sync_at: DEMO_STATE.config.last_mac_sync_at,
          last_gmail_sync_at: DEMO_STATE.config.last_gmail_sync_at,
          mac_sync_stale: false,
          next_holiday: "Christmas (2026-12-25)"
        },
        upcoming_dates: DEMO_STATE.upcoming_dates.slice(),
        tags: DEMO_STATE.tags.slice(),
        group_nudges: Object.assign({}, DEMO_STATE.group_nudges),
        pending_life_suggestions: Object.keys(DEMO_STATE.suggestions || {}).reduce((acc, cid) => {
          const ct = DEMO_STATE.contacts.find((x) => x.contact_id === cid);
          (DEMO_STATE.suggestions[cid] || []).forEach((s) => {
            if (s.field_hint === "life_event") {
              acc.push(Object.assign({}, s, { contact_name: ct ? ct.name : "" }));
            }
          });
          return acc;
        }, [])
      };
    }
    if (action === "contacts.list") {
      let list = DEMO_STATE.contacts.slice();
      if (!p.include_muted) list = list.filter((c) => !c.muted);
      if (p.tier) list = list.filter((c) => c.tier === p.tier);
      if (p.tag) {
        const tag = String(p.tag).toLowerCase();
        list = list.filter((c) => (c.tags || []).some((t) => String(t).toLowerCase() === tag));
      }
      if (p.q) {
        const q = String(p.q).toLowerCase();
        list = list.filter((c) => (c.name + " " + c.context_note + " " + c.email + " " + c.phone_e164 + " " + (c.tags || []).join(" ") + " " + (c.spouse_name || "") + " " + (c.kids || "") + " " + (c.how_we_know || "")).toLowerCase().includes(q));
      }
      return { contacts: list, count: list.length, tags: DEMO_STATE.tags.slice() };
    }
    if (action === "contact.get") {
      const c = DEMO_STATE.contacts.find((x) => x.contact_id === p.contact_id);
      if (!c) throw new CrmApiError("NOT_FOUND", "Contact not found");
      return {
        contact: Object.assign({}, c),
        recent_touches: [],
        recent_context: [],
        notes: (DEMO_STATE.notes[c.contact_id] || []).slice(),
        suggestions: (DEMO_STATE.suggestions[c.contact_id] || []).slice(),
        life_events: DEMO_STATE.life_events.filter((e) => e.contact_id === c.contact_id && e.status === 'active'),
        tags: DEMO_STATE.tags.slice()
      };
    }
    if (action === "tags.list") {
      return { tags: DEMO_STATE.tags.slice() };
    }
    if (action === "contact.save" || action === "contact.add" || action === "contact.update") {
      let c = p.contact_id ? DEMO_STATE.contacts.find((x) => x.contact_id === p.contact_id) : null;
      if (c) {
        Object.assign(c, p, {
          cadence_days: p.cadence_days_override ? Number(p.cadence_days_override) : (c.cadence_days || 75)
        });
        DEMO_STATE.items.forEach((it) => {
          if (it.contact_id === c.contact_id) {
            it.tier = c.tier;
            it.cadence_days = c.cadence_days;
            it.cadence_days_override = c.cadence_days_override || "";
            it.context_note = c.context_note || "";
            it.birthday = c.birthday || "";
            it.anniversary = c.anniversary || "";
          }
        });
      } else {
        const nextNum = DEMO_STATE.contacts.length + 1;
        c = {
          contact_id: "P-" + String(nextNum).padStart(3, "0"),
          name: p.name || "New Contact",
          first_name: String(p.name || "New").split(/\s+/)[0],
          phone_raw: p.phone_raw || p.phone || "",
          phone_e164: p.phone_e164 || p.phone_raw || "",
          alt_phones_e164: p.alt_phones_e164 || "",
          email: p.email || "",
          alt_emails: p.alt_emails || "",
          preferred_channel: p.preferred_channel || "iMessage",
          tier: p.tier || "Close Friends & Family",
          cadence_days: p.cadence_days_override ? Number(p.cadence_days_override) : 75,
          cadence_days_override: p.cadence_days_override || "",
          birthday: p.birthday || "",
          anniversary: p.anniversary || "",
          spouse_kids: p.spouse_kids || [p.spouse_name, p.kids].filter(Boolean).join(" and "),
          spouse_name: p.spouse_name || "",
          kids: p.kids || "",
          how_we_know: p.how_we_know || "",
          tags: Array.isArray(p.tags) ? p.tags : String(p.tags || "").split(",").map((s) => s.trim()).filter(Boolean),
          context_note: p.context_note || "",
          holiday_override: p.holiday_override || "",
          muted: Boolean(p.muted),
          snoozed_until: "",
          last_touched_at: "",
          days_since: 0,
          overdue: false
        };
        DEMO_STATE.contacts.push(c);
      }
      return { contact: c };
    }
    if (action === "contacts.import") {
      const items = Array.isArray(p.contacts) ? p.contacts : [];
      const skipExisting = p.skip_existing !== false;
      const created = [];
      const skipped = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i] || {};
        const name = String(item.name || "").trim();
        if (!name) {
          skipped.push({ index: i, name: "", reason: "missing_name" });
          continue;
        }
        if (skipExisting) {
          const nameKey = name.toLowerCase();
          const emailKey = String(item.email || "").trim().toLowerCase();
          const phoneKey = String(item.phone_raw || item.phone || item.phone_e164 || "").replace(/\D/g, "");
          const hit = DEMO_STATE.contacts.find((c) => {
            if (emailKey && String(c.email || "").toLowerCase() === emailKey) return true;
            const existingPhone = String(c.phone_e164 || c.phone_raw || "").replace(/\D/g, "");
            if (phoneKey && existingPhone && (existingPhone === phoneKey || existingPhone.slice(-10) === phoneKey.slice(-10))) return true;
            return String(c.name || "").toLowerCase() === nameKey;
          });
          if (hit) {
            skipped.push({ index: i, name: name, reason: "duplicate", contact_id: hit.contact_id });
            continue;
          }
        }
        const added = await demoCall("contact.add", {
          name: name,
          phone_raw: item.phone_raw || item.phone || "",
          email: item.email || "",
          context_note: item.context_note || item.note || "",
          tier: item.tier || p.tier || "Close Friends & Family"
        });
        created.push(added.contact);
      }
      return { created: created, created_count: created.length, skipped: skipped, skipped_count: skipped.length };
    }
    if (action === "contact.note") {
      const c = DEMO_STATE.contacts.find((x) => x.contact_id === p.contact_id);
      if (!c) throw new CrmApiError("NOT_FOUND", "Contact not found");
      const stamped = "[2026-12-24] " + String(p.note || "").trim();
      c.context_note = c.context_note ? (stamped + "\n" + c.context_note) : stamped;
      if (!DEMO_STATE.notes[c.contact_id]) DEMO_STATE.notes[c.contact_id] = [];
      DEMO_STATE.notes[c.contact_id].unshift({
        note_id: "N-demo-" + Date.now(),
        contact_id: c.contact_id,
        noted_on: "2026-12-24",
        note_text: String(p.note || "").trim(),
        created_at: "2026-12-24T10:00:00-07:00"
      });
      DEMO_STATE.items.forEach((it) => { if (it.contact_id === c.contact_id) it.context_note = c.context_note; });
      return { contact_id: c.contact_id, context_note: c.context_note, added_note: stamped };
    }
    if (action === "suggestion.accept" || action === "suggestion.dismiss") {
      let found = null;
      let cid = "";
      Object.keys(DEMO_STATE.suggestions).forEach((id) => {
        const hit = (DEMO_STATE.suggestions[id] || []).find((s) => s.suggestion_id === p.suggestion_id);
        if (hit) { found = hit; cid = id; }
      });
      if (!found) throw new CrmApiError("NOT_FOUND", "Suggestion not found");
      if (action === "suggestion.accept" && found.field_hint === "life_event") {
        return {
          suggestion_id: found.suggestion_id,
          contact_id: cid,
          status: "pending",
          requires_form_save: true,
          prefill: {
            suggestion_id: found.suggestion_id,
            contact_id: cid,
            kind: found.event_type || "custom",
            label: found.fact_text || "",
            event_date: found.event_date || "2027-01-01",
            checkin_offsets: Array.isArray(found.checkin_offsets) ? found.checkin_offsets : [],
            source_ref: found.source_ref || "",
            source: found.source || "",
            source_date: found.source_date || ""
          }
        };
      }
      DEMO_STATE.suggestions[cid] = (DEMO_STATE.suggestions[cid] || []).filter((s) => s.suggestion_id !== p.suggestion_id);
      const contact = DEMO_STATE.contacts.find((x) => x.contact_id === cid);
      if (contact) contact.pending_suggestions = (DEMO_STATE.suggestions[cid] || []).length;
      DEMO_STATE.items.forEach((it) => { if (it.contact_id === cid) it.pending_suggestions = contact ? contact.pending_suggestions : 0; });
      if (action === "suggestion.accept" && contact) {
        const stamped = "[2026-12-24] " + found.fact_text;
        contact.context_note = contact.context_note ? (stamped + "\n" + contact.context_note) : stamped;
        if (!DEMO_STATE.notes[cid]) DEMO_STATE.notes[cid] = [];
        DEMO_STATE.notes[cid].unshift({
          note_id: "N-acc-" + Date.now(),
          contact_id: cid,
          noted_on: "2026-12-24",
          note_text: found.fact_text,
          created_at: "2026-12-24T10:00:00-07:00"
        });
        return { suggestion_id: found.suggestion_id, contact_id: cid, status: "accepted", context_note: contact.context_note };
      }
      return { suggestion_id: found.suggestion_id, contact_id: cid, status: "dismissed" };
    }
    if (action === "contact.snooze") {
      const until = p.period === "1m" ? "2027-01-24" : "2026-12-31";
      const c = DEMO_STATE.contacts.find((x) => x.contact_id === p.contact_id);
      if (c) c.snoozed_until = until;
      const ids = [];
      DEMO_STATE.items.forEach((it) => {
        if (it.contact_id === p.contact_id && (it.status === "pending" || it.status === "opened")) {
          it.status = "snoozed";
          ids.push(it.queue_id);
        }
      });
      return { contact_id: p.contact_id, snoozed_until: until, snoozed_queue_ids: ids };
    }
    if (action === "queue.snooze" || action === "queue.mark_sent" || action === "queue.dismiss") {
      const it = DEMO_STATE.items.find((x) => x.queue_id === p.queue_id);
      if (it) it.status = action === "queue.snooze" ? "snoozed" : (action === "queue.mark_sent" ? "sent" : "dismissed");
      return { queue_id: p.queue_id, status: it ? it.status : "done" };
    }
    if (action === "queue.edit_draft") {
      const it = DEMO_STATE.items.find((x) => x.queue_id === p.queue_id);
      if (it) { it.draft_text = p.draft_text; it.draft_source = "manual"; }
      return { queue_id: p.queue_id, draft_source: "manual" };
    }
    if (action === "dates.queue_today") {
      return { date: "2026-12-24", queued_birthdays: 0, queued_anniversaries: 0, skipped_existing: 1, queued_ids: [] };
    }
    if (action === "campaign.preview" || action === "campaign.queue") {
      const tiers = Array.isArray(p.tiers) ? p.tiers : [];
      const tags = Array.isArray(p.tags) ? p.tags.map((t) => String(t).toLowerCase()).filter(Boolean) : [];
      const matched = DEMO_STATE.contacts.filter((c) => {
        if (c.muted) return false;
        if (tiers.length > 0 && !tiers.includes(c.tier)) return false;
        if (tags.length > 0) {
          const hay = ((c.context_note || "") + " " + (c.tags || []).join(" ") + " " + (c.how_we_know || "")).toLowerCase();
          if (!tags.some((tg) => hay.includes(tg))) return false;
        }
        return true;
      });
      const tpl = p.custom_message || "Happy New Year {first_name}! Hope this year brings great things.";
      const sample = tpl.replace(/\{first_name\}/g, matched[0] ? matched[0].first_name : "Friend");
      if (action === "campaign.preview") {
        return {
          occasion: p.occasion || "new_years",
          label: p.occasion || "New Year's",
          match_count: matched.length,
          will_queue_count: matched.length,
          already_queued_count: 0,
          manual_protected_count: 0,
          preview_names: matched.slice(0, 8).map((c) => c.name),
          sample_draft: sample
        };
      }
      const qids = [];
      matched.forEach((c, idx) => {
        const qid = "Q-camp-" + Date.now() + "-" + idx;
        qids.push(qid);
        DEMO_STATE.items.push({
          queue_id: qid, contact_id: c.contact_id, name: c.name,
          trigger_type: "campaign", badge: "📣 Campaign", due_date: "2026-12-24",
          days_overdue: 0, channel: c.preferred_channel || "iMessage",
          phone_e164: c.phone_e164, email: c.email,
          draft_text: tpl.replace(/\{first_name\}/g, c.first_name),
          draft_subject: "", status: "pending", draft_source: "template",
          last_touched_at: c.last_touched_at, context_note: c.context_note,
          tier: c.tier, cadence_days: c.cadence_days, cadence_days_override: c.cadence_days_override || "",
          birthday: c.birthday, anniversary: c.anniversary, recent_context: []
        });
      });
      return { occasion: p.occasion || "new_years", queued: qids.length, skipped_existing: 0, skipped_manual: 0, queue_ids: qids };
    }

    if (action === "group.preview" || action === "group.queue") {
      const wantTag = String(p.tag || "").trim();
      const catalogTag = DEMO_STATE.tags.find((t) => String(t).toLowerCase() === wantTag.toLowerCase());
      if (!catalogTag) throw new CrmApiError("VALIDATION", "Tag not found in TagCatalog: " + wantTag);
      const reason = String(p.reason || "check_in").toLowerCase();
      const reasonText = String(p.reason_text || "").trim();
      const defaultTpl = reason === "game_win"
        ? (reasonText ? "Cougs!! {reason_text}. Were you watching, {first_name}?" : "What a win!! Were you watching, {first_name}?")
        : reason === "holiday"
          ? (reasonText ? "Happy {reason_text}, {first_name}! Hope you and the family are having a great one." : "Happy holidays, {first_name}! Hope you and the family are doing great.")
          : reason === "custom"
            ? (reasonText ? "Hey {first_name} — {reason_text}" : "Hey {first_name}, hope you are doing well!")
            : (reasonText ? "Hey {first_name}, {reason_text} — how have things been lately?" : "Hey {first_name}, been thinking about you! How have things been lately?");
      const templateText = String(p.template_text || "").trim() || defaultTpl;
      const renderDraft = (c) => templateText.replace(/\{first_name\}/g, c.first_name).replace(/\{reason_text\}/g, reasonText).replace(/\s{2,}/g, " ").trim();
      const openByCid = {};
      DEMO_STATE.items.forEach((it) => {
        if (it.status === "pending" || it.status === "opened") openByCid[it.contact_id] = it;
      });
      const matched = DEMO_STATE.contacts.filter((c) => !c.muted && (c.tags || []).some((t) => String(t).toLowerCase() === catalogTag.toLowerCase()));
      const eligible = [];
      const skipped = [];
      matched.forEach((c) => {
        const ch = c.preferred_channel === "Gmail" && c.email ? "Gmail" : (c.phone_e164 ? "iMessage" : (c.email ? "Gmail" : ""));
        if (!ch) {
          skipped.push({ contact_id: c.contact_id, name: c.name, first_name: c.first_name, reason: "no_channel", reason_label: "No phone or email", can_add_back: false, days_since: c.days_since });
        } else if (typeof c.days_since === "number" && c.days_since <= 3) {
          skipped.push({ contact_id: c.contact_id, name: c.name, first_name: c.first_name, channel: ch, reason: "recent_touch", reason_label: "touched " + c.days_since + "d ago", can_add_back: true, days_since: c.days_since });
        } else if (openByCid[c.contact_id]) {
          skipped.push({ contact_id: c.contact_id, name: c.name, first_name: c.first_name, channel: ch, reason: "has_card", reason_label: "already on Today (" + openByCid[c.contact_id].trigger_type + ")", can_add_back: true, days_since: c.days_since });
        } else {
          eligible.push({ contact_id: c.contact_id, name: c.name, first_name: c.first_name, channel: ch, days_since: c.days_since, draft_preview: renderDraft(c) });
        }
      });
      eligible.sort((a, b) => (b.days_since || 9999) - (a.days_since || 9999));
      const offset = Math.max(0, Number(p.offset || 0) || 0);
      const page = eligible.slice(offset, offset + 15);
      const moreCount = Math.max(0, eligible.length - (offset + page.length));
      if (action === "group.preview") {
        return {
          tag: catalogTag, reason, reason_text: reasonText, template_text: templateText,
          today_ymd: "2027-01-01", expires_on: "2027-01-04", offset, limit: 15,
          nudge: null, members: page, skipped, more_count: moreCount, total_eligible: eligible.length,
          sample_draft: page[0] ? page[0].draft_preview : renderDraft({ first_name: "Alex" })
        };
      }
      const excludeSet = new Set(Array.isArray(p.exclude_ids) ? p.exclude_ids : []);
      const includeList = Array.isArray(p.include_ids) ? p.include_ids : [];
      const targetIds = page.map((m) => m.contact_id).filter((id) => !excludeSet.has(id));
      includeList.forEach((id) => {
        if (!excludeSet.has(id) && !targetIds.includes(id)) targetIds.push(id);
        // DF-2 / CRM-QA-v5-02: add-back supersedes only unedited pending overdue
        DEMO_STATE.items.forEach((it) => {
          if (it.contact_id === id && it.trigger_type === "overdue" && it.status === "pending" && it.draft_source !== "manual") {
            it.status = "superseded";
          }
        });
      });
      const nudgeId = "G-demo" + String(Date.now()).slice(-4);
      const nudge = { nudge_id: nudgeId, tag: catalogTag, reason, reason_text: reasonText, created_on: "2027-01-01", expires_on: "2027-01-04", status: "open" };
      DEMO_STATE.group_nudges[nudgeId] = nudge;
      const qids = [];
      targetIds.forEach((cid, idx) => {
        const c = DEMO_STATE.contacts.find((x) => x.contact_id === cid);
        if (!c) return;
        const ch = c.preferred_channel === "Gmail" && c.email ? "Gmail" : (c.phone_e164 ? "iMessage" : "Gmail");
        const qid = "Q-grp-" + Date.now() + "-" + idx;
        qids.push(qid);
        DEMO_STATE.items.push({
          queue_id: qid, contact_id: c.contact_id, name: c.name,
          trigger_type: "group", badge: "👥 Group nudge", due_date: "2027-01-01",
          days_overdue: 0, channel: ch, phone_e164: c.phone_e164, email: c.email,
          draft_text: renderDraft(c), draft_subject: ch === "Gmail" ? (reasonText || "Checking in") : "",
          status: "pending", draft_source: "template", nudge_id: nudgeId,
          last_touched_at: c.last_touched_at, context_note: c.context_note,
          tags: c.tags || [], tier: c.tier, cadence_days: c.cadence_days, recent_context: []
        });
      });
      return { nudge_id: nudgeId, nudge, queued_count: qids.length, skipped_count: skipped.length, queue_ids: qids };
    }
    if (action === "group.update_member") {
      const it = DEMO_STATE.items.find((x) => x.queue_id === p.queue_id);
      if (!it) throw new CrmApiError("NOT_FOUND", "Queue item not found");
      if (p.member_action === "edit") {
        it.draft_text = p.draft_text || it.draft_text;
        it.draft_source = "manual";
        return { queue_id: it.queue_id, action: "edit", draft_source: "manual" };
      }
      it.status = "dismissed";
      return { queue_id: it.queue_id, action: p.member_action || "skip", status: "dismissed" };
    }
    if (action === "group.close") {
      let closed = 0;
      DEMO_STATE.items.forEach((it) => {
        if (it.nudge_id === p.nudge_id && (it.status === "pending" || it.status === "opened")) {
          it.status = "dismissed";
          closed++;
        }
      });
      if (DEMO_STATE.group_nudges[p.nudge_id]) DEMO_STATE.group_nudges[p.nudge_id].status = "done";
      return { nudge_id: p.nudge_id, status: "done", closed_count: closed };
    }


    if (action === "life.list") {
      const list = DEMO_STATE.life_events.filter((e) => (!p.contact_id || e.contact_id === p.contact_id) && (p.include_closed || e.status === "active"));
      return { events: list };
    }
    if (action === "life.save") {
      const kind = String(p.kind || "custom").toLowerCase();
      const label = String(p.label || "").trim();
      if (!label) throw new CrmApiError("VALIDATION", "label is required");
      const eventDate = String(p.event_date || "2027-01-01");
      let linkedSug = null;
      if (p.suggestion_id) {
        let owner = "";
        Object.keys(DEMO_STATE.suggestions || {}).forEach((id) => {
          if ((DEMO_STATE.suggestions[id] || []).some((s) => s.suggestion_id === p.suggestion_id)) owner = id;
        });
        const cand = owner ? (DEMO_STATE.suggestions[owner] || []).find((s) => s.suggestion_id === p.suggestion_id) : null;
        if (!cand) throw new CrmApiError("VALIDATION", "suggestion_mismatch: suggestion not found: " + p.suggestion_id);
        if (String(cand.contact_id) !== String(p.contact_id || owner)) throw new CrmApiError("VALIDATION", "suggestion_mismatch: suggestion belongs to a different contact");
        if (cand.field_hint !== "life_event") throw new CrmApiError("VALIDATION", "suggestion_mismatch: suggestion is not a life_event suggestion");
        linkedSug = cand;
      }
      let offsets = Array.isArray(p.checkin_offsets) && p.checkin_offsets.length ? p.checkin_offsets : null;
      if (!offsets && linkedSug && Array.isArray(linkedSug.checkin_offsets) && linkedSug.checkin_offsets.length) offsets = linkedSug.checkin_offsets;
      if (!offsets) offsets = ["1mo", "3mo"];
      const tone = p.tone || ((kind === "illness" || kind === "loss") ? "gentle" : "normal");
      const nextDate = demoOffsetDate(eventDate, offsets[0]);
      if (p.event_id) {
        const ex = DEMO_STATE.life_events.find((e) => e.event_id === p.event_id);
        if (!ex) throw new CrmApiError("NOT_FOUND", "Life event not found");
        ex.kind = kind; ex.label = label; ex.event_date = eventDate; ex.checkin_offsets = offsets; ex.tone = tone; ex.next_checkin_on = nextDate;
        return { event: Object.assign({}, ex), created: false };
      }
      const ev = {
        event_id: "E-demo-" + String(Date.now()).slice(-4),
        contact_id: p.contact_id,
        kind, label, event_date: eventDate,
        checkin_offsets: offsets,
        next_checkin_on: nextDate,
        checkin_n: 1,
        status: "active",
        source_note_id: p.source_note_id || "",
        tone
      };
      DEMO_STATE.life_events.push(ev);
      if (linkedSug && !p.event_id) {
        DEMO_STATE.suggestions[ev.contact_id] = (DEMO_STATE.suggestions[ev.contact_id] || []).filter((s) => s.suggestion_id !== linkedSug.suggestion_id);
        const ct = DEMO_STATE.contacts.find((x) => x.contact_id === ev.contact_id);
        if (ct) ct.pending_suggestions = (DEMO_STATE.suggestions[ev.contact_id] || []).length;
      }
      return { event: Object.assign({}, ev), created: true, suggestion_linked: Boolean(linkedSug) };
    }
    if (action === "life.done") {
      const it = p.queue_id ? DEMO_STATE.items.find((x) => x.queue_id === p.queue_id) : null;
      if (it) it.status = "sent";
      const evId = p.event_id || (it && it.event_id);
      const ev = DEMO_STATE.life_events.find((e) => e.event_id === evId);
      if (ev) {
        ev.checkin_n = (ev.checkin_n || 1) + 1;
        if (ev.schedule && ev.checkin_n <= ev.schedule.length) {
          ev.next_checkin_on = ev.schedule[ev.checkin_n - 1].date;
        } else {
          ev.status = "done";
          ev.next_checkin_on = "";
        }
      }
      return { queue_id: it ? it.queue_id : "", event: ev || null, status: "sent" };
    }
    if (action === "life.snooze") {
      const it = DEMO_STATE.items.find((x) => x.queue_id === p.queue_id);
      if (it) it.status = "snoozed";
      return { queue_id: p.queue_id, status: "snoozed", snoozed_until: p.period === "1m" ? "2027-02-01" : "2027-01-08" };
    }
    if (action === "life.end") {
      const ev = DEMO_STATE.life_events.find((e) => e.event_id === p.event_id);
      if (ev) { ev.status = "ended"; ev.next_checkin_on = ""; }
      DEMO_STATE.items.forEach((it) => { if (it.event_id === p.event_id && (it.status === "pending" || it.status === "opened")) it.status = "dismissed"; });
      return { event_id: p.event_id, status: "ended" };
    }

    if (action === "config.get") return { config: DEMO_STATE.config };
    if (action === "auth.devices") return { devices: [] };
    return { ok: true };
  }

  function getSession() {
    if (IS_DEMO) return { token: "demo", device_id: "demo", label: "Demo iPhone" };
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return parsed && parsed.token ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function setSession(sess) {
    if (!sess || !sess.token) {
      clearAllLocalData();
      return;
    }
    localStorage.setItem(SESSION_KEY, JSON.stringify({
      token: String(sess.token),
      device_id: String(sess.device_id || ""),
      label: String(sess.label || "iPhone")
    }));
  }

  function clearAllLocalData() {
    try {
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(TODAY_CACHE_KEY);
      localStorage.removeItem(RECENT_KEY);
    } catch (_) {}
  }

  function getTodayCache() {
    if (!getSession()) return null;
    try {
      const raw = localStorage.getItem(TODAY_CACHE_KEY);
      if (!raw) return null;
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function setTodayCache(data) {
    if (!getSession()) return;
    try {
      localStorage.setItem(TODAY_CACHE_KEY, JSON.stringify({
        saved_at: Date.now(),
        data: data
      }));
    } catch (_) {}
  }

  function getRecentContacts() {
    if (!getSession()) return [];
    try {
      const raw = localStorage.getItem(RECENT_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (_) {
      return [];
    }
  }

  function pushRecentContact(contact) {
    if (!getSession() || !contact || !contact.contact_id) return;
    const list = getRecentContacts().filter((c) => c.contact_id !== contact.contact_id);
    list.unshift({
      contact_id: contact.contact_id,
      name: contact.name || contact.first_name || "Contact"
    });
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, 6)));
    } catch (_) {}
  }

  function makeRequestId() {
    const rand = (typeof crypto !== "undefined" && crypto.randomUUID)
      ? crypto.randomUUID().slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
    return "req_" + Date.now().toString(36) + "_" + rand;
  }

  let onAuthInvalid = null;

  async function call(action, payload, options) {
    if (IS_DEMO) return demoCall(action, payload);
    const cfg = getConfig();
    if (!cfg.WEB_APP_URL) {
      throw new CrmApiError("CONFIG", "WEB_APP_URL is not configured.");
    }
    const opts = options || {};
    const isPublic = action === "auth.pair" || action === "auth.code";
    const sess = getSession();
    if (!isPublic && !sess) {
      throw new CrmApiError("AUTH", "Please sign in first.");
    }

    const body = Object.assign({}, payload || {}, { action: action });
    if (!isPublic) {
      body.session = sess.token;
    }
    if (opts.idempotent !== false && !body.request_id && !opts.readOnly) {
      body.request_id = makeRequestId();
    }

    let resp;
    try {
      resp = await fetch(cfg.WEB_APP_URL, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(body),
        redirect: "follow",
        keepalive: Boolean(opts.keepalive)
      });
    } catch (err) {
      throw new CrmApiError("NETWORK", "Network error. Check your connection and retry.");
    }

    let json;
    try {
      json = await resp.json();
    } catch (_) {
      throw new CrmApiError("PARSE", "Unexpected server response (" + resp.status + ").");
    }

    if (!json || !json.ok) {
      const code = (json && json.error && json.error.code) || "ERROR";
      const msg = (json && json.error && json.error.message) || "Request failed";
      if (code === "AUTH" && !isPublic) {
        clearAllLocalData();
        if (typeof onAuthInvalid === "function") {
          onAuthInvalid(msg);
        }
      }
      throw new CrmApiError(code, msg);
    }

    return json.data;
  }

  window.CrmApi = {
    CrmApiError,
    getConfig,
    getSession,
    setSession,
    clearAllLocalData,
    getTodayCache,
    setTodayCache,
    getRecentContacts,
    pushRecentContact,
    makeRequestId,
    call,
    setAuthInvalidHandler(fn) {
      onAuthInvalid = fn;
    }
  };
})();
