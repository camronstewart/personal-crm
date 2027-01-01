/* Personal CRM — v2 iPhone-first PWA */
(function () {
  "use strict";

  const API = window.CrmApi;
  const PARSE = window.CrmImportParse;
  const appEl = document.getElementById("app");
  const toastRoot = document.getElementById("toast-root");
  const modalRoot = document.getElementById("modal-root");

  const TIERS = [
    { value: "Inner Circle", short: "Inner" },
    { value: "Close Friends & Family", short: "Close" },
    { value: "Professional Network", short: "Pro" },
    { value: "Occasional", short: "Occ" }
  ];

  const HOLIDAY_OPTIONS = [
    { key: "christmas", label: "Christmas" },
    { key: "new_years", label: "New Year's" },
    { key: "thanksgiving", label: "Thanksgiving" },
    { key: "easter", label: "Easter" },
    { key: "mothers_day", label: "Mother's Day" },
    { key: "fathers_day", label: "Father's Day" }
  ];

  const DEFAULT_TAGS = ["BYU football", "Church", "College", "Work", "Family", "Neighbor"];

  const state = {
    tab: "today", // today | contacts | log | settings
    authError: "",
    authBusy: false,
    today: { items: [], summary: {}, upcoming_dates: [], tags: [], group_nudges: {}, pending_life_suggestions: [], tag: "", loading: false, loaded: false, error: "" },
    expandedGroupNudges: {},
    inlineTierQueueId: null,
    openNoteContactId: null,
    editingQueueId: null,
    draftEditText: "",
    draftEditSubject: "",
    expandedContext: {},
    expandedNotes: {},
    resettingQueueId: null,
    contacts: { list: [], tags: DEFAULT_TAGS.slice(), loading: false, loaded: false, error: "", q: "", tier: "", tag: "", includeMuted: false },
    quickLog: { selected: null, q: "", note: "", busy: false },
    settings: { config: {}, devices: [], loading: false, loaded: false, error: "", saving: false, syncBusy: false },
    savePill: { status: "idle", text: "", retryFn: null }, // idle | saving | saved | error
    toastTimer: null
  };

  const BUILD_VERSION = "v5.3";
  const DRAFT_SAVE_DEBOUNCE_MS = 700;
  const draftSaveTimers = {};
  const draftStatusTimers = {};
  const draftDirty = {};
  const draftSaving = {};
  const draftResave = {};
  let deferredRender = false;

  /* ---------- Utilities ---------- */
  function esc(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatMtDate(dateObj) {
    try {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Denver",
        weekday: "short",
        month: "short",
        day: "numeric"
      }).format(dateObj || new Date());
    } catch (_) {
      return new Date().toDateString();
    }
  }

  function shortSyncTime(iso) {
    if (!iso) return "not synced";
    const s = String(iso);
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(s);
    if (m) return m[1] + " " + m[2];
    return s.slice(0, 16).replace("T", " ");
  }

  function shortTier(tier) {
    const found = TIERS.find((t) => t.value === tier);
    return found ? found.short : (tier || "");
  }

  function firstNameOf(item) {
    if (item && item.first_name) return String(item.first_name).trim();
    const name = String((item && item.name) || "").trim();
    return name ? name.split(/\s+/)[0] : "";
  }

  function todayItemsFromPayload(data) {
    if (!data) return [];
    if (Array.isArray(data.items)) return data.items;
    if (Array.isArray(data.queue)) return data.queue;
    return [];
  }

  function normalizeRecentContext(raw) {
    if (!Array.isArray(raw)) return [];
    return raw.filter((row) => row && typeof row === "object").slice(0, 5);
  }

  function normalizeTags(raw) {
    if (Array.isArray(raw)) {
      return raw.map((t) => String(t || "").trim()).filter(Boolean);
    }
    return String(raw || "").split(",").map((t) => t.trim()).filter(Boolean);
  }

  function contactMatchesTag(item, tag) {
    if (!tag) return true;
    const want = String(tag).toLowerCase();
    return normalizeTags(item && item.tags).some((t) => t.toLowerCase() === want);
  }

  function renderTagPills(tags, opts) {
    const list = normalizeTags(tags);
    if (list.length === 0) return "";
    const limit = (opts && opts.limit) || 4;
    const shown = list.slice(0, limit);
    const extra = list.length - shown.length;
    return (
      '<div class="tag-pill-row">' +
        shown.map((t) => '<span class="tag-pill">' + esc(t) + "</span>").join("") +
        (extra > 0 ? '<span class="tag-pill is-more">+' + extra + "</span>" : "") +
      "</div>"
    );
  }

  function renderCollapsedNote(text, key) {
    const note = String(text || "").trim();
    if (!note) return "";
    const long = note.length > 90 || note.indexOf("\n") !== -1;
    const expanded = Boolean(state.expandedNotes[key]);
    if (!long) return '<p class="card-context">' + esc(note) + "</p>";
    return (
      '<div class="note-collapse">' +
        '<p class="card-context' + (expanded ? "" : " is-clamped") + '">' + esc(note) + "</p>" +
        '<button type="button" class="btn-link note-expand-btn" data-action="toggle-note" data-note-key="' + esc(key) + '">' +
          (expanded ? "Show less" : "Show more") +
        "</button>" +
      "</div>"
    );
  }

  function renderTagFilterRow(tags, active, attr) {
    const list = ["", ...(Array.isArray(tags) && tags.length ? tags : DEFAULT_TAGS)];
    return (
      '<div class="chip-row" role="group" aria-label="Filter by tag">' +
        list.map((t) =>
          '<button type="button" class="chip' + (String(active || "") === String(t) ? " is-active" : "") + '" ' + attr + '="' + esc(t) + '">' +
            esc(t || "All tags") +
          "</button>"
        ).join("") +
      "</div>"
    );
  }

  function suggestionSourceLabel(sug) {
    const source = String((sug && sug.source) || "suggestion").trim();
    const date = String((sug && sug.source_date) || "").trim();
    if (source && date) return "from " + source + " " + date.slice(5).replace("-", "/");
    if (source) return "from " + source;
    return "Suggested";
  }

  function denverYmd(dateObj) {
    try {
      return new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/Denver",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).format(dateObj);
    } catch (_) {
      return "";
    }
  }

  function formatContextWhen(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso).slice(0, 10);
    const today = denverYmd(new Date());
    const that = denverYmd(d);
    if (today && that) {
      const diffDays = Math.round((Date.parse(today + "T00:00:00Z") - Date.parse(that + "T00:00:00Z")) / 86400000);
      if (diffDays <= 0) return "Today";
      if (diffDays === 1) return "1d ago";
      if (diffDays < 7) return diffDays + "d ago";
    }
    try {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Denver",
        month: "short",
        day: "numeric"
      }).format(d);
    } catch (_) {
      return that || String(iso).slice(0, 10);
    }
  }

  function persistTodayCache() {
    API.setTodayCache({
      items: state.today.items,
      summary: state.today.summary || {},
      upcoming_dates: state.today.upcoming_dates || [],
      tags: state.today.tags || [],
      group_nudges: state.today.group_nudges || {}
    });
  }

  function renderDraftSourceBadge(source) {
    if (source === "ai_bot") {
      return '<span class="draft-source-badge is-ai">AI draft</span>';
    }
    if (source === "manual") {
      return '<span class="draft-source-badge is-edited">Edited</span>';
    }
    return "";
  }

  function renderRecentContextStrip(context, opts) {
    const items = normalizeRecentContext(context);
    if (items.length === 0) return "";
    const key = String((opts && opts.key) || "");
    const firstName = String((opts && opts.firstName) || "").trim();
    const expanded = Boolean(state.expandedContext[key]);
    const inboundLabel = firstName || "Them";

    const rows = items.map((row) => {
      const channel = String(row.channel || "");
      const direction = String(row.direction || "");
      const who = direction === "out" ? "You" : inboundLabel;
      const when = formatContextWhen(row.timestamp_iso);
      const subject = String(row.subject || "").trim();
      const snippet = String(row.snippet || "");
      return (
        '<div class="recent-context-item">' +
          '<div class="recent-context-meta">' +
            (channel ? '<span class="channel-pill">' + esc(channel) + "</span>" : "") +
            "<span>" + esc(who) + "</span>" +
            (when ? '<span class="tabular">' + esc(when) + "</span>" : "") +
          "</div>" +
          (channel === "Gmail" && subject
            ? '<p class="recent-context-subject">' + esc(subject) + "</p>"
            : "") +
          '<p class="recent-context-snippet">' + esc(snippet) + "</p>" +
        "</div>"
      );
    }).join("");

    return (
      '<div class="recent-context">' +
        '<button type="button" class="recent-context-toggle" data-action="toggle-context" data-context-key="' + esc(key) + '" aria-expanded="' + (expanded ? "true" : "false") + '">' +
          "<span>Last talked about (" + items.length + ")</span>" +
          '<span class="context-chevron' + (expanded ? " is-open" : "") + '" aria-hidden="true">' + svgChevron() + "</span>" +
        "</button>" +
        '<div class="recent-context-panel" data-context-panel="' + esc(key) + '"' + (expanded ? "" : " hidden") + ">" +
          rows +
        "</div>" +
      "</div>"
    );
  }

  function defaultDeviceLabel() {
    const ua = navigator.userAgent || "";
    if (/iPhone/i.test(ua)) return "iPhone";
    if (/iPad/i.test(ua)) return "iPad";
    if (/Macintosh/i.test(ua)) return "Mac";
    return "Web browser";
  }

  // Normalize a phone for an iOS sms: link. Keeps a literal leading "+" (never "%2B").
  // 10-digit US numbers become +1XXXXXXXXXX; 11-digit numbers starting with 1 become +1XXXXXXXXXX.
  function normalizeSmsPhone(phone) {
    const raw = String(phone || "").trim();
    if (!raw) return "";
    const hasPlus = raw.charAt(0) === "+" || raw.indexOf("+") !== -1;
    const digits = raw.replace(/\D/g, "");
    if (!digits || digits.length < 7) return "";
    if (hasPlus) return "+" + digits;
    if (digits.length === 10) return "+1" + digits;
    if (digits.length === 11 && digits.charAt(0) === "1") return "+" + digits;
    if (digits.indexOf("011") === 0 && digits.length >= 11) return "+" + digits.slice(3);
    return "";
  }

  function itemSmsPhone(item) {
    if (!item) return "";
    return item.phone_e164 || item.phone || item.phone_raw || "";
  }

  // iOS standard: sms:<clean-phone>&body=<encoded>. No sms:// and no encoded plus.
  function buildSmsHref(phone, body) {
    const cleanPhone = normalizeSmsPhone(phone);
    if (!cleanPhone) return "";
    return "sms:" + cleanPhone + "&body=" + encodeURIComponent(String(body || ""));
  }

  function buildSmsUrl(phoneE164, draftText) {
    return buildSmsHref(phoneE164, draftText);
  }

  async function copyToClipboard(text) {
    const str = String(text || "");
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(str);
      return true;
    }
    const ta = document.createElement("textarea");
    ta.value = str;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (!ok) throw new Error("Copy failed");
    return true;
  }

  function setSavePill(status, text, retryFn) {
    state.savePill = { status, text: text || "", retryFn: retryFn || null };
    const pillEl = document.getElementById("save-pill-slot");
    if (pillEl) pillEl.innerHTML = renderSavePillHtml();
    if (status === "saved") {
      window.setTimeout(() => {
        if (state.savePill.status === "saved") {
          state.savePill = { status: "idle", text: "", retryFn: null };
          const el = document.getElementById("save-pill-slot");
          if (el) el.innerHTML = "";
        }
      }, 2400);
    }
  }

  function showToast(message, undoFn) {
    if (state.toastTimer) clearTimeout(state.toastTimer);
    toastRoot.innerHTML = "";
    const div = document.createElement("div");
    div.className = "toast";
    div.innerHTML =
      "<span>" + esc(message) + "</span>" +
      (undoFn ? '<button type="button" class="toast-action" id="toast-undo-btn">Undo</button>' : "");
    toastRoot.appendChild(div);
    if (undoFn) {
      const btn = document.getElementById("toast-undo-btn");
      if (btn) {
        btn.addEventListener("click", () => {
          toastRoot.innerHTML = "";
          if (state.toastTimer) clearTimeout(state.toastTimer);
          undoFn();
        });
      }
    }
    state.toastTimer = window.setTimeout(() => {
      toastRoot.innerHTML = "";
    }, undoFn ? 10000 : 3500);
  }

  function closeModal() {
    modalRoot.classList.remove("is-open");
    modalRoot.setAttribute("aria-hidden", "true");
    modalRoot.innerHTML = "";
  }

  function openSheetModal(title, bodyHtml, onMount) {
    modalRoot.innerHTML =
      '<div class="modal-backdrop" id="modal-backdrop">' +
        '<div class="sheet-dialog" role="dialog" aria-modal="true" aria-labelledby="sheet-title">' +
          '<div class="sheet-header">' +
            '<h2 id="sheet-title">' + esc(title) + "</h2>" +
            '<button type="button" class="btn-icon" id="sheet-close-btn" aria-label="Close">' +
              svgClose() +
            "</button>" +
          "</div>" +
          '<div class="sheet-body" id="sheet-body">' + bodyHtml + "</div>" +
        "</div>" +
      "</div>";
    modalRoot.classList.add("is-open");
    modalRoot.setAttribute("aria-hidden", "false");

    const closeBtn = document.getElementById("sheet-close-btn");
    const backdrop = document.getElementById("modal-backdrop");
    if (closeBtn) closeBtn.addEventListener("click", closeModal);
    if (backdrop) {
      backdrop.addEventListener("click", (e) => {
        if (e.target === backdrop) closeModal();
      });
    }
    const onKey = (e) => {
      if (e.key === "Escape") {
        document.removeEventListener("keydown", onKey);
        closeModal();
      }
    };
    document.addEventListener("keydown", onKey);
    if (typeof onMount === "function") {
      onMount(document.getElementById("sheet-body"));
    }
  }

  /* ---------- Inline SVG Icons (consistent 20px stroke) ---------- */
  function svgToday() {
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="3"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="M9 16l2 2 4-4"/></svg>';
  }
  function svgContacts() {
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>';
  }
  function svgLog() {
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v8M8 12h8"/></svg>';
  }
  function svgSettings() {
    return '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
  }
  function svgRefresh() {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg>';
  }
  function svgSearch() {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.35-4.35"/></svg>';
  }
  function svgMore() {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="1.5" fill="currentColor"/><circle cx="19" cy="12" r="1.5" fill="currentColor"/><circle cx="5" cy="12" r="1.5" fill="currentColor"/></svg>';
  }
  function svgClose() {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6L6 18M6 6l12 12"/></svg>';
  }
  function svgChevron() {
    return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
  }

  /* ---------- Auth Gate (Q-21, Q-22, Q-23) ---------- */
  API.setAuthInvalidHandler((msg) => {
    state.today = { items: [], summary: {}, upcoming_dates: [], tags: [], group_nudges: {}, tag: "", loading: false, loaded: false, error: "" };
    state.contacts = { list: [], tags: DEFAULT_TAGS.slice(), loading: false, loaded: false, error: "", q: "", tier: "", tag: "", includeMuted: false };
    state.settings = { config: {}, devices: [], loading: false, loaded: false, error: "", saving: false, syncBusy: false };
    state.authError = msg || "Your session expired. Please sign in again.";
    closeModal();
    render();
  });

  function renderAuthScreen() {
    const cfg = API.getConfig();
    const hasOAuth = Boolean(cfg.OAUTH_CLIENT_ID && cfg.OAUTH_CLIENT_ID.trim());
    appEl.innerHTML =
      '<main class="auth-screen">' +
        '<div class="auth-card">' +
          '<div class="auth-brand">' +
            '<img class="auth-icon" src="./icons/icon-180.png" alt="" width="48" height="48">' +
            '<div><h1>Personal CRM</h1></div>' +
          "</div>" +
          '<p class="auth-sub">Sign in to view your private reminders and log touches. No contact data is stored on this page while signed out.</p>' +
          (state.authError ? '<div class="error-banner" role="alert">' + esc(state.authError) + "</div><div style='height:14px'></div>" : "") +
          (hasOAuth ? '<div id="gsi-button" class="gsi-wrap"></div><div class="auth-divider">or sign in with a pairing code</div>' : "") +
          '<form id="pair-code-form" class="sheet-actions" novalidate>' +
            '<div class="field">' +
              '<label for="pair-code-input">Pairing code</label>' +
              '<input id="pair-code-input" name="code" type="password" inputmode="text" autocomplete="one-time-code" spellcheck="false" placeholder="Enter one-time code" required>' +
            "</div>" +
            '<div class="field">' +
              '<label for="device-label-input">Device name</label>' +
              '<input id="device-label-input" name="device_label" type="text" autocomplete="off" value="' + esc(defaultDeviceLabel()) + '">' +
            "</div>" +
            '<button type="submit" class="btn btn-primary btn-full" id="pair-submit-btn"' + (state.authBusy ? " disabled" : "") + ">" +
              (state.authBusy ? "Signing in…" : "Sign in") +
            "</button>" +
          "</form>" +
          (!hasOAuth
            ? '<p class="auth-note">Google Sign-In will appear automatically once an OAuth Web Client ID is added to Apps Script Properties and <code>config.js</code>.</p>'
            : "") +
        "</div>" +
      "</main>";

    const form = document.getElementById("pair-code-form");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const codeInput = document.getElementById("pair-code-input");
        const labelInput = document.getElementById("device-label-input");
        const code = codeInput ? codeInput.value.trim() : "";
        const deviceLabel = (labelInput ? labelInput.value.trim() : "") || defaultDeviceLabel();
        if (!code) {
          state.authError = "Enter your pairing code to sign in.";
          renderAuthScreen();
          return;
        }
        state.authBusy = true;
        state.authError = "";
        renderAuthScreen();
        try {
          const data = await API.call("auth.code", { code: code, device_label: deviceLabel }, { idempotent: false });
          API.setSession({ token: data.session, device_id: data.device_id, label: data.label || deviceLabel });
          state.authBusy = false;
          state.authError = "";
          onSignedIn();
        } catch (err) {
          state.authBusy = false;
          state.authError = err.message || "Invalid or expired pairing code.";
          renderAuthScreen();
        }
      });
    }

    if (hasOAuth) {
      mountGoogleSignIn(cfg.OAUTH_CLIENT_ID.trim());
    }
  }

  function mountGoogleSignIn(clientId) {
    const initGsi = () => {
      const target = document.getElementById("gsi-button");
      if (!target || !window.google || !window.google.accounts || !window.google.accounts.id) return;
      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: async (response) => {
          if (!response || !response.credential) return;
          state.authBusy = true;
          state.authError = "";
          renderAuthScreen();
          try {
            const label = defaultDeviceLabel();
            const data = await API.call("auth.pair", { id_token: response.credential, device_label: label }, { idempotent: false });
            API.setSession({ token: data.session, device_id: data.device_id, label: data.label || label });
            state.authBusy = false;
            onSignedIn();
          } catch (err) {
            state.authBusy = false;
            state.authError = err.message || "Not authorized";
            renderAuthScreen();
          }
        }
      });
      window.google.accounts.id.renderButton(target, {
        theme: "outline",
        size: "large",
        shape: "rectangular",
        width: 300,
        text: "signin_with"
      });
    };

    if (window.google && window.google.accounts && window.google.accounts.id) {
      initGsi();
      return;
    }
    if (!document.getElementById("gsi-script")) {
      const s = document.createElement("script");
      s.id = "gsi-script";
      s.src = "https://accounts.google.com/gsi/client";
      s.async = true;
      s.defer = true;
      s.onload = initGsi;
      document.head.appendChild(s);
    }
  }

  /* ---------- Data Loaders ---------- */
  function onSignedIn() {
    state.tab = "today";
    const cached = API.getTodayCache();
    if (cached && cached.data) {
      state.today.items = todayItemsFromPayload(cached.data);
      state.today.summary = cached.data.summary || {};
      state.today.upcoming_dates = Array.isArray(cached.data.upcoming_dates) ? cached.data.upcoming_dates : [];
      state.today.tags = Array.isArray(cached.data.tags) ? cached.data.tags : state.today.tags;
      state.today.group_nudges = (cached.data.group_nudges && typeof cached.data.group_nudges === "object") ? cached.data.group_nudges : {};
      state.today.loaded = true;
    }
    render();
    refreshToday(false);
  }

  async function refreshToday(showSpinner) {
    if (showSpinner) {
      state.today.loading = true;
      render();
    }
    state.today.error = "";
    try {
      const data = await API.call("today.get", {}, { readOnly: true });
      state.today.items = todayItemsFromPayload(data);
      state.today.summary = data.summary || {};
      state.today.upcoming_dates = Array.isArray(data.upcoming_dates) ? data.upcoming_dates : [];
      if (Array.isArray(data.tags) && data.tags.length) state.today.tags = data.tags;
      state.today.group_nudges = (data.group_nudges && typeof data.group_nudges === "object") ? data.group_nudges : {};
      state.today.pending_life_suggestions = Array.isArray(data.pending_life_suggestions) ? data.pending_life_suggestions : [];
      state.today.loaded = true;
      state.today.loading = false;
      API.setTodayCache(data);
      render();
    } catch (err) {
      state.today.loading = false;
      state.today.error = err.message || "Could not load today's queue.";
      render();
    }
  }

  async function refreshContacts() {
    state.contacts.loading = true;
    state.contacts.error = "";
    render();
    try {
      const data = await API.call("contacts.list", {
        q: state.contacts.q || undefined,
        tier: state.contacts.tier || undefined,
        tag: state.contacts.tag || undefined,
        include_muted: state.contacts.includeMuted
      }, { readOnly: true });
      state.contacts.list = Array.isArray(data.contacts) ? data.contacts : [];
      if (Array.isArray(data.tags) && data.tags.length) state.contacts.tags = data.tags;
      state.contacts.loaded = true;
      state.contacts.loading = false;
      render();
    } catch (err) {
      state.contacts.loading = false;
      state.contacts.error = err.message || "Could not load contacts.";
      render();
    }
  }

  async function refreshSettings() {
    state.settings.loading = true;
    state.settings.error = "";
    render();
    try {
      const [cfgRes, devRes] = await Promise.all([
        API.call("config.get", {}, { readOnly: true }),
        API.call("auth.devices", {}, { readOnly: true })
      ]);
      state.settings.config = (cfgRes && cfgRes.config) || {};
      state.settings.devices = (devRes && devRes.devices) || [];
      state.settings.loaded = true;
      state.settings.loading = false;
      render();
    } catch (err) {
      state.settings.loading = false;
      state.settings.error = err.message || "Could not load settings.";
      render();
    }
  }

  /* ---------- Render Shell ---------- */
  function renderSavePillHtml() {
    if (state.savePill.status === "saving") {
      return '<span class="save-pill is-saving">Saving…</span>';
    }
    if (state.savePill.status === "saved") {
      return '<span class="save-pill is-saved">Saved ✓</span>';
    }
    if (state.savePill.status === "error") {
      return '<span class="save-pill is-error">Failed <button type="button" id="save-retry-btn">Retry</button></span>';
    }
    return "";
  }

  function render() {
    // Never rebuild the DOM while a draft is being typed: it would close the keyboard,
    // drop focus/cursor and shift scroll. Defer until the field is blurred.
    if (isDraftFieldFocused()) {
      deferredRender = true;
      return;
    }
    deferredRender = false;
    if (!API.getSession()) {
      renderAuthScreen();
      return;
    }

    const openCount = state.today.items.length;
    appEl.innerHTML =
      renderHeader() +
      '<main class="main-content" id="main-content">' +
        (state.tab === "today" ? renderTodayTab() : "") +
        (state.tab === "contacts" ? renderContactsTab() : "") +
        (state.tab === "log" ? renderQuickLogTab() : "") +
        (state.tab === "settings" ? renderSettingsTab() : "") +
      "</main>" +
      renderBottomNav(openCount);

    bindEvents();
  }

  function renderHeader() {
    const sum = state.today.summary || {};
    const macStale = sum.mac_sync_stale === true || String(sum.mac_sync_stale).toUpperCase() === "TRUE";
    const macText = sum.last_mac_sync_at
      ? "Mac " + shortSyncTime(sum.last_mac_sync_at) + (macStale ? " ⚠" : " ✓")
      : "Mac not synced";
    const gmailText = sum.last_gmail_sync_at
      ? "Gmail " + shortSyncTime(sum.last_gmail_sync_at) + " ✓"
      : "Gmail pending";

    let title = "Today";
    if (state.tab === "contacts") title = "Contacts";
    if (state.tab === "log") title = "Log a touch";
    if (state.tab === "settings") title = "Settings";

    const openCount = state.today.items.length;
    const countLabel = openCount === 1 ? "1 to reach out" : openCount + " to reach out";

    return (
      '<header class="top-header">' +
        '<div class="header-row">' +
          '<div class="header-title-wrap">' +
            '<h1 class="header-title">' + esc(title) + "</h1>" +
            (state.tab === "today" ? '<span class="header-date">' + esc(formatMtDate()) + "</span>" : "") +
          "</div>" +
          '<div class="header-actions">' +
            '<span id="save-pill-slot">' + renderSavePillHtml() + "</span>" +
            (state.tab === "today" || state.tab === "contacts"
              ? '<button type="button" class="btn btn-secondary header-btn-compact" id="open-campaign-btn">Campaign</button>' +
                '<button type="button" class="btn btn-primary header-btn-compact" id="add-contact-btn">+ Add</button>'
              : "") +
            (state.tab === "today"
              ? '<button type="button" class="btn-icon" id="refresh-today-btn" aria-label="Refresh today">' + svgRefresh() + "</button>"
              : "") +
          "</div>" +
        "</div>" +
        (state.tab === "today"
          ? '<div class="header-meta">' +
              '<span class="sync-pill tabular' + (macStale ? " is-warn" : "") + '">' +
                '<span class="sync-chunk">' + esc(countLabel) + "</span>" +
                '<span class="sync-sep" aria-hidden="true">·</span>' +
                '<span class="sync-chunk">' + esc(macText) + "</span>" +
                '<span class="sync-sep" aria-hidden="true">·</span>' +
                '<span class="sync-chunk">' + esc(gmailText) + "</span>" +
              "</span>" +
            "</div>"
          : "") +
      "</header>"
    );
  }

  function renderBottomNav(openCount) {
    const navItems = [
      { id: "today", label: "Today", icon: svgToday(), badge: openCount > 0 ? openCount : 0 },
      { id: "contacts", label: "Contacts", icon: svgContacts(), badge: 0 },
      { id: "log", label: "Log", icon: svgLog(), badge: 0 },
      { id: "settings", label: "Settings", icon: svgSettings(), badge: 0 }
    ];
    return (
      '<nav class="bottom-nav" aria-label="Main navigation">' +
        navItems.map((it) =>
          '<button type="button" class="nav-btn' + (state.tab === it.id ? " is-active" : "") + '" data-nav="' + it.id + '"' +
            (state.tab === it.id ? ' aria-current="page"' : "") + ">" +
            it.icon +
            "<span>" + esc(it.label) + "</span>" +
            (it.badge > 0 ? '<span class="nav-badge tabular">' + esc(it.badge > 99 ? "99+" : it.badge) + "</span>" : "") +
          "</button>"
        ).join("") +
      "</nav>"
    );
  }

  /* ---------- Today Tab (§9.1) ---------- */

  function renderUpcomingDatesStrip() {
    const list = state.today.upcoming_dates || [];
    if (list.length === 0) return "";
    const hasToday = list.some((d) => Number(d.days_until) === 0);
    return (
      '<section class="upcoming-strip" aria-label="Upcoming birthdays and anniversaries">' +
        '<div class="upcoming-strip-head">' +
          '<span class="upcoming-strip-title">🎂 Upcoming Birthdays &amp; Anniversaries</span>' +
          (hasToday
            ? '<button type="button" class="quick-note-btn" id="queue-today-dates-btn">Queue today\'s</button>'
            : "") +
        "</div>" +
        '<div class="upcoming-chips">' +
          list.map((d) => {
            const icon = d.kind === "anniversary" ? "💍" : "🎂";
            const isToday = Number(d.days_until) === 0;
            const when = isToday ? "Today!" : ("in " + d.days_until + "d · " + d.date_mmdd);
            return (
              '<button type="button" class="upcoming-chip' + (isToday ? " is-today" : "") + '" data-open-contact="' + esc(d.contact_id) + '">' +
                '<span>' + icon + " " + esc(d.first_name || d.display_name) + "</span>" +
                '<span class="upcoming-chip-meta">' + esc(when) + "</span>" +
              "</button>"
            );
          }).join("") +
        "</div>" +
      "</section>"
    );
  }


  function formatShortMonthDay(ymd) {
    if (!ymd) return "";
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd));
    if (!m) return String(ymd);
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const mo = Number(m[2]);
    const da = Number(m[3]);
    return (months[mo - 1] || m[2]) + " " + da;
  }

  function groupReasonLabel(reason) {
    if (reason === "game_win") return "Game win";
    if (reason === "holiday") return "Holiday";
    if (reason === "custom") return "Custom";
    return "Check-in";
  }

  function renderGroupNudgeEntry(tag) {
    if (!tag) return "";
    return (
      '<div class="group-nudge-entry">' +
        '<span class="group-nudge-entry-tag">Tag: <strong>' + esc(tag) + "</strong></span>" +
        '<button type="button" class="btn btn-primary group-nudge-entry-btn" data-open-group-nudge="' + esc(tag) + '">Group nudge</button>' +
      "</div>"
    );
  }

  function renderGroupMemberCard(item) {
    const qid = esc(item.queue_id);
    const isOpened = item.status === "opened";
    const isImessage = item.channel === "iMessage" && Boolean(itemSmsPhone(item));
    const primaryAction = isOpened
      ? '<p class="opened-hint">Opened — did you send it?</p>' +
        '<div class="opened-bar">' +
          '<button type="button" class="btn btn-primary" data-action="mark-sent" data-qid="' + qid + '">✓ Mark sent</button>' +
          '<button type="button" class="btn btn-outline" data-action="not-sent" data-qid="' + qid + '">Not sent yet</button>' +
        "</div>"
      : (isImessage
          ? '<a class="btn btn-primary btn-full" href="' + esc(buildSmsHref(itemSmsPhone(item), item.draft_text || "")) + '" data-action="open-imessage" data-qid="' + qid + '">Open in iMessage</a>'
          : '<button type="button" class="btn btn-primary btn-full" data-action="open-gmail" data-qid="' + qid + '">Open Gmail draft</button>');

    return (
      '<article class="group-member-card' + (isOpened ? " is-opened" : "") + '" data-qid="' + qid + '">' +
        '<div class="group-member-top">' +
          '<h3 class="group-member-name">' + esc(item.name) + "</h3>" +
          '<span class="header-date">' + esc(item.channel || "") + "</span>" +
        "</div>" +
        '<div class="draft-block">' +
          '<div class="draft-header">' +
            '<span class="draft-header-label">Draft</span>' +
            '<span class="draft-header-right">' +
              '<span class="draft-save-status" data-draft-status="' + qid + '" aria-live="polite"></span>' +
              '<span class="draft-source-slot" data-draft-badge="' + qid + '">' + renderDraftSourceBadge(item.draft_source) + "</span>" +
            "</span>" +
          "</div>" +
          '<div class="draft-editor draft-inline">' +
            (item.channel === "Gmail"
              ? '<input type="text" class="draft-subject-input" data-draft-subject="' + qid + '" value="' + esc(item.draft_subject || "") + '" placeholder="Email subject" aria-label="Email subject for ' + esc(item.name) + '" autocomplete="off">'
              : "") +
            '<textarea class="draft-inline-input" data-draft-input="' + qid + '" rows="2" aria-label="Group draft for ' + esc(item.name) + '. Tap to edit." placeholder="Write a message…">' + esc(item.draft_text || "") + "</textarea>" +
          "</div>" +
        "</div>" +
        primaryAction +
        '<div class="group-member-actions">' +
          '<button type="button" class="group-member-action-btn" data-action="group-skip" data-qid="' + qid + '">Skip</button>' +
          '<button type="button" class="group-member-action-btn" data-action="group-remove" data-qid="' + qid + '">Remove</button>' +
          '<button type="button" class="group-member-action-btn is-sent" data-action="mark-sent" data-qid="' + qid + '">✓ Mark sent</button>' +
        "</div>" +
      "</article>"
    );
  }

  function renderGroupNudgeCard(nudgeId, members) {
    const meta = (state.today.group_nudges && state.today.group_nudges[nudgeId]) || {};
    const tagLabel = meta.tag || (members[0] && members[0].tags && members[0].tags[0]) || "Group nudge";
    const expiresLabel = meta.expires_on ? (" · ends " + formatShortMonthDay(meta.expires_on)) : "";
    const reasonSub = [groupReasonLabel(meta.reason), meta.reason_text].filter(Boolean).join(" · ");
    const expanded = Boolean(state.expandedGroupNudges[nudgeId]);
    const icon = meta.reason === "game_win" ? "🏈 " : (meta.reason === "holiday" ? "🎉 " : "👥 ");

    return (
      '<section class="group-nudge-card" data-nudge-id="' + esc(nudgeId) + '">' +
        '<button type="button" class="group-nudge-header" data-toggle-group-nudge="' + esc(nudgeId) + '" aria-expanded="' + (expanded ? "true" : "false") + '">' +
          '<span class="group-nudge-header-main">' +
            '<span class="group-nudge-title">' + esc(icon + tagLabel + " (" + members.length + ")" + expiresLabel) + "</span>" +
            (reasonSub ? '<span class="group-nudge-sub">' + esc(reasonSub) + "</span>" : "") +
          "</span>" +
          '<span class="group-nudge-chevron" aria-hidden="true">' + (expanded ? "▴" : "▾") + "</span>" +
        "</button>" +
        (expanded
          ? '<div class="group-nudge-body">' +
              members.map(renderGroupMemberCard).join("") +
              '<div class="group-nudge-footer">' +
                '<button type="button" class="btn-link" data-action="group-close" data-nudge-id="' + esc(nudgeId) + '">Close group nudge</button>' +
              "</div>" +
            "</div>"
          : "") +
      "</section>"
    );
  }


  function renderTodayLifeSuggestions() {
    const list = Array.isArray(state.today.pending_life_suggestions) ? state.today.pending_life_suggestions : [];
    if (!list.length) return "";
    const rows = list.map((s) => {
      const kindMap = { mission: "Mission", baby: "New baby", job: "New job", move: "Move", illness: "Illness", loss: "Loss", wedding: "Wedding", promise: "Promise", custom: "Life event" };
      const kindLabel = kindMap[String(s.event_type || "").toLowerCase()] || s.event_type || "Life event";
      return (
        '<div class="life-suggestion-row" data-life-sug-id="' + esc(s.suggestion_id) + '">' +
          '<div class="life-suggestion-meta">' +
            '<span class="life-suggestion-badge">🌱 ' + esc(kindLabel) + "</span>" +
            "<strong>" + esc(s.contact_name || s.contact_id) + "</strong>" +
            (s.event_date ? "<span>· " + esc(s.event_date) + "</span>" : "") +
          "</div>" +
          '<p class="life-suggestion-text">' + esc(s.fact_text) + "</p>" +
          '<div class="life-suggestion-actions">' +
            '<button type="button" class="btn btn-primary" data-action="life-sug-accept" data-sid="' + esc(s.suggestion_id) + '">Accept</button>' +
            '<button type="button" class="btn btn-outline" data-action="life-sug-dismiss" data-sid="' + esc(s.suggestion_id) + '">Dismiss</button>' +
          "</div>" +
        "</div>"
      );
    }).join("");
    return (
      '<section class="life-suggestions-card" aria-label="Suggested life events">' +
        '<div class="life-suggestions-header">' +
          '<h2 class="life-suggestions-title">Suggested life events (' + list.length + ")</h2>" +
        "</div>" +
        rows +
      "</section>"
    );
  }

  function renderTodayTab() {
    let html = renderTodayLifeSuggestions() + renderUpcomingDatesStrip();
    if (state.today.error) {
      html += '<div class="error-banner" role="alert">' + esc(state.today.error) + "</div>";
    }
    if (state.today.loading && !state.today.loaded) {
      return html + '<div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div>';
    }
    const tag = state.today.tag || "";
    const filter = renderTagFilterRow(state.today.tags.length ? state.today.tags : state.contacts.tags, tag, "data-today-tag") + renderGroupNudgeEntry(tag);

    if (state.today.items.length === 0) {
      const sum = state.today.summary || {};
      const nextHol = sum.next_holiday ? "Next holiday: " + sum.next_holiday + "." : "";
      const b7 = Number(sum.birthdays_next_7d || 0);
      const bText = b7 > 0 ? (b7 === 1 ? "1 birthday in the next 7 days." : b7 + " birthdays in the next 7 days.") : "";
      const meta = [bText, nextHol].filter(Boolean).join(" ");
      return (
        html +
        filter +
        '<section class="empty-state">' +
          "<h2>All caught up ✓</h2>" +
          "<p>" + esc(meta || "No birthdays, holidays, or overdue check-ins left for today.") + "</p>" +
          '<button type="button" class="btn btn-secondary" id="empty-build-queue-btn">Build queue now</button>' +
        "</section>"
      );
    }

    const visible = tag ? state.today.items.filter((it) => contactMatchesTag(it, tag)) : state.today.items;
    if (visible.length === 0) {
      return html + filter + '<div class="empty-state"><h2>No one with that tag today</h2><p>Tap Group nudge above to message this circle, or clear the filter.</p></div>';
    }

    // Group items with the same nudge_id into a single collapsed card (Design §5.1)
    const chunks = [];
    const groupBuckets = {};
    const groupOrder = [];
    visible.forEach((it) => {
      if (it.trigger_type === "group" && it.nudge_id) {
        if (!groupBuckets[it.nudge_id]) {
          groupBuckets[it.nudge_id] = [];
          groupOrder.push({ kind: "group", nudge_id: it.nudge_id });
        }
        groupBuckets[it.nudge_id].push(it);
      } else {
        groupOrder.push({ kind: "single", item: it });
      }
    });
    groupOrder.forEach((entry) => {
      if (entry.kind === "group") {
        chunks.push(renderGroupNudgeCard(entry.nudge_id, groupBuckets[entry.nudge_id]));
      } else {
        chunks.push(renderQueueCard(entry.item));
      }
    });
    return html + filter + chunks.join("");
  }

  function renderQueueCard(item) {
    const qid = esc(item.queue_id);
    const isOpened = item.status === "opened";
    const isEditing = state.editingQueueId === item.queue_id;
    const isImessage = item.channel === "iMessage" && Boolean(itemSmsPhone(item));

    let badgeClass = "trigger-badge";
    if (item.trigger_type === "birthday" || item.trigger_type === "birthday_heads_up") badgeClass += " is-birthday";
    else if (item.trigger_type === "anniversary") badgeClass += " is-anniversary";
    else if (item.trigger_type === "holiday") badgeClass += " is-holiday";
    else if (item.trigger_type === "campaign") badgeClass += " is-campaign";
    else if (item.trigger_type === "life_event") badgeClass += " is-life-event";
    else if (item.trigger_type === "overdue") badgeClass += " is-overdue";

    let badgeText = item.badge || "⏰ Overdue";
    if (item.trigger_type === "overdue" && Number(item.days_overdue) > 0) {
      badgeText = "⏰ " + item.days_overdue + (Number(item.days_overdue) === 1 ? " day overdue" : " days overdue");
    }

    const canReset = item.draft_source === "ai_bot" || item.draft_source === "manual";
    const isResetting = state.resettingQueueId === item.queue_id;
    const contextKey = "today:" + String(item.queue_id || "");

    const draftSection =
      '<div class="draft-editor draft-inline">' +
        (item.channel === "Gmail"
          ? '<input type="text" class="draft-subject-input" data-draft-subject="' + qid + '" value="' + esc(item.draft_subject || "") + '" placeholder="Email subject" aria-label="Email subject for ' + esc(item.name) + '" autocomplete="off">'
          : "") +
        '<textarea class="draft-inline-input" data-draft-input="' + qid + '" rows="2" aria-label="Message draft for ' + esc(item.name) + '. Tap to edit." placeholder="Write a message…">' + esc(item.draft_text || "") + "</textarea>" +
      "</div>";

    const draftBlock =
      '<div class="draft-block">' +
        '<div class="draft-header">' +
          '<span class="draft-header-label">Draft</span>' +
          '<span class="draft-header-right">' +
            '<span class="draft-save-status" data-draft-status="' + qid + '" aria-live="polite"></span>' +
            '<span class="draft-source-slot" data-draft-badge="' + qid + '">' + renderDraftSourceBadge(item.draft_source) + "</span>" +
          "</span>" +
        "</div>" +
        draftSection +
        (canReset
          ? '<button type="button" class="btn btn-reset-template" data-action="reset-draft" data-qid="' + qid + '"' +
              (isResetting ? " disabled" : "") + ">" +
              (isResetting ? "Resetting…" : "Reset to template") +
            "</button>"
          : "") +
      "</div>";

    const primaryAction = isOpened
      ? '<p class="opened-hint">Opened — did you send it?</p>' +
        '<div class="opened-bar">' +
          '<button type="button" class="btn btn-primary" data-action="mark-sent" data-qid="' + qid + '">✓ Mark sent</button>' +
          '<button type="button" class="btn btn-outline" data-action="not-sent" data-qid="' + qid + '">Not sent yet</button>' +
        "</div>"
      : (isImessage
          ? '<a class="btn btn-primary btn-full" href="' + esc(buildSmsHref(itemSmsPhone(item), item.draft_text || "")) + '" data-action="open-imessage" data-qid="' + qid + '">Open in iMessage</a>'
          : '<button type="button" class="btn btn-primary btn-full" data-action="open-gmail" data-qid="' + qid + '">Open Gmail draft</button>');

    return (
      '<article class="queue-card' + (isOpened ? " is-opened" : "") + '" data-qid="' + qid + '">' +
        '<div class="card-top">' +
          '<span class="' + badgeClass + '">' + esc(badgeText) + "</span>" +
          '<span class="header-date">' + esc(item.channel || "") + "</span>" +
        "</div>" +
        '<div class="card-meta-bar">' +
          '<h2 class="card-contact-name">' + esc(item.name) + "</h2>" +
          '<button type="button" class="tier-inline-btn" data-action="toggle-inline-tier" data-qid="' + qid + '" aria-label="Edit tier and cadence for ' + esc(item.name) + '">' +
            esc((item.tier ? shortTier(item.tier) : "Tier") + (item.cadence_days ? " · " + item.cadence_days + "d" : "") + " ✎") +
          "</button>" +
        "</div>" +
        (state.inlineTierQueueId === item.queue_id
          ? '<form class="inline-tier-editor" data-inline-tier-form="' + esc(item.contact_id) + '" data-qid="' + qid + '">' +
              '<select aria-label="Tier" name="tier">' +
                TIERS.map((t) => '<option value="' + esc(t.value) + '"' + (item.tier === t.value ? " selected" : "") + ">" + esc(t.value) + "</option>").join("") +
              "</select>" +
              '<input type="number" name="cadence" min="1" max="730" value="' + esc(item.cadence_days_override || "") + '" placeholder="Days" aria-label="Cadence days override">' +
              '<button type="submit" class="quick-note-btn">Save</button>' +
            "</form>"
          : "") +
        renderTagPills(item.tags, { limit: 3 }) +
        (Number(item.pending_suggestions) > 0
          ? '<button type="button" class="suggestion-chip" data-open-contact="' + esc(item.contact_id) + '">' +
              esc(item.pending_suggestions + (Number(item.pending_suggestions) === 1 ? " suggested fact" : " suggested facts")) +
            "</button>"
          : "") +
        renderCollapsedNote(item.context_note, "today:" + String(item.queue_id || item.contact_id)) +
        '<form class="quick-note-row" data-quick-note-cid="' + esc(item.contact_id) + '">' +
          '<input type="text" class="quick-note-input" name="note" maxlength="300" placeholder="Add note (saved for AI drafts)…" aria-label="Add note for ' + esc(item.name) + '">' +
          '<button type="submit" class="quick-note-btn">Save</button>' +
        "</form>" +
        (item.trigger_type === "life_event" && item.life_event && item.life_event.reason_line
          ? '<p class="life-reason-line">' + esc(safeReasonLineClient(item.life_event.reason_line)) + "</p>"
          : "") +
        (item.trigger_type === "life_event" && item.talked_recently
          ? '<span class="life-recent-pill">You talked recently</span>'
          : "") +
        renderRecentContextStrip(item.recent_context, { key: contextKey, firstName: firstNameOf(item) }) +
        draftBlock +
        primaryAction +
        (item.trigger_type === "life_event"
          ? '<div class="life-card-actions">' +
              '<button type="button" class="btn btn-secondary" data-action="life-done" data-qid="' + qid + '" data-event-id="' + esc(item.event_id || (item.life_event && item.life_event.event_id) || "") + '">✓ Done</button>' +
              '<button type="button" class="snooze-pill" data-action="life-snooze-1w" data-qid="' + qid + '">⏰ +1w</button>' +
              '<button type="button" class="snooze-pill" data-action="life-snooze-1m" data-qid="' + qid + '">+1m</button>' +
              '<button type="button" class="btn btn-outline" data-action="life-end" data-qid="' + qid + '" data-event-id="' + esc(item.event_id || (item.life_event && item.life_event.event_id) || "") + '">End event</button>' +
            "</div>"
          : '<div class="touch-row">' +
              '<button type="button" class="btn btn-secondary" data-action="log-call" data-cid="' + esc(item.contact_id) + '" data-name="' + esc(item.name) + '">📞 Logged call</button>' +
              '<button type="button" class="btn btn-secondary" data-action="log-inperson" data-cid="' + esc(item.contact_id) + '" data-name="' + esc(item.name) + '">🤝 Saw in person</button>' +
            "</div>" +
            '<div class="card-footer">' +
              '<div class="snooze-group">' +
                '<button type="button" class="snooze-pill" data-action="snooze-1w" data-qid="' + qid + '">⏰ +1w</button>' +
                '<button type="button" class="snooze-pill" data-action="snooze-1m" data-qid="' + qid + '">+1m</button>' +
              "</div>" +
              '<button type="button" class="btn-link" data-action="more-menu" data-qid="' + qid + '" aria-label="More options for ' + esc(item.name) + '">' + svgMore() + "</button>" +
            "</div>") +
      "</article>"
    );
  }

  /* ---------- Contacts Tab (§9.2) ---------- */
  function renderContactsTab() {
    const tierChips = [{ value: "", short: "All" }].concat(TIERS);
    const list = state.contacts.list;

    let body = "";
    if (state.contacts.error) {
      body += '<div class="error-banner" role="alert">' + esc(state.contacts.error) + "</div>";
    }
    if (state.contacts.loading && !state.contacts.loaded) {
      body += '<div class="skeleton"></div><div class="skeleton"></div>';
    } else if (list.length === 0) {
      body += '<div class="empty-state"><h2>No contacts match</h2><p>Try clearing your search or tier filter, or add someone new.</p></div>';
    } else {
      body +=
        '<div class="contact-list">' +
          list.map((c) => {
            const daysText = c.last_touched_at ? (c.days_since + " d ago") : "no touch yet";
            const statusText = c.muted
              ? "muted 🔕"
              : (c.overdue ? (c.days_since + " d ⏰") : daysText);
            const dateBits = [
              c.birthday ? ("🎂 " + c.birthday) : "",
              c.anniversary ? ("💍 " + c.anniversary) : ""
            ].filter(Boolean).join(" · ");
            const noteOpen = state.openNoteContactId === c.contact_id;
            const familyBits = [c.spouse_name, c.kids].filter(Boolean).join(" · ");
            return (
              '<article class="contact-card-v3" data-cid="' + esc(c.contact_id) + '">' +
                '<div class="contact-card-top">' +
                  '<button type="button" class="contact-card-open" data-open-contact="' + esc(c.contact_id) + '">' +
                    '<span class="contact-row-name">' + esc(c.name) + "</span>" +
                    '<span class="contact-row-sub">' + esc((c.preferred_channel || "iMessage") + (c.cadence_days ? " · " + c.cadence_days + "d" : "") + (dateBits ? " · " + dateBits : "")) + "</span>" +
                  "</button>" +
                  '<div class="contact-row-status tabular' + (c.overdue && !c.muted ? " is-overdue" : "") + '">' + esc(statusText) + "</div>" +
                "</div>" +
                renderTagPills(c.tags, { limit: 3 }) +
                (familyBits ? '<p class="card-family">' + esc(familyBits) + "</p>" : "") +
                (Number(c.pending_suggestions) > 0
                  ? '<button type="button" class="suggestion-chip" data-open-contact="' + esc(c.contact_id) + '">' +
                      esc(c.pending_suggestions + (Number(c.pending_suggestions) === 1 ? " suggested fact" : " suggested facts")) +
                    "</button>"
                  : "") +
                renderCollapsedNote(c.context_note, "contact:" + String(c.contact_id)) +
                '<div class="contact-card-controls">' +
                  '<select class="contact-tier-select" data-inline-tier-cid="' + esc(c.contact_id) + '" aria-label="Tier for ' + esc(c.name) + '">' +
                    TIERS.map((t) => '<option value="' + esc(t.value) + '"' + (c.tier === t.value ? " selected" : "") + ">" + esc(t.value) + "</option>").join("") +
                  "</select>" +
                  '<button type="button" class="snooze-pill" data-contact-snooze-cid="' + esc(c.contact_id) + '" data-period="1w">+1w</button>' +
                  '<button type="button" class="snooze-pill" data-toggle-contact-note="' + esc(c.contact_id) + '">Note</button>' +
                "</div>" +
                (noteOpen
                  ? '<form class="quick-note-row" data-quick-note-cid="' + esc(c.contact_id) + '">' +
                      '<input type="text" class="quick-note-input" name="note" maxlength="300" placeholder="Add quick note…" aria-label="Quick note for ' + esc(c.name) + '">' +
                      '<button type="submit" class="quick-note-btn">Save</button>' +
                    "</form>"
                  : "") +
              "</article>"
            );
          }).join("") +
        "</div>";
    }

    return (
      '<div class="import-entry-row">' +
        '<button type="button" class="btn btn-secondary" id="import-contacts-tab-btn">Import contacts</button>' +
      "</div>" +
      '<div class="search-bar">' +
        '<span class="search-icon">' + svgSearch() + "</span>" +
        '<input type="search" id="contacts-search-input" value="' + esc(state.contacts.q) + '" placeholder="Search name, note, phone, email" aria-label="Search contacts">' +
      "</div>" +
      '<div class="chip-row" role="group" aria-label="Filter by tier">' +
        tierChips.map((t) =>
          '<button type="button" class="chip' + (state.contacts.tier === t.value ? " is-active" : "") + '" data-tier="' + esc(t.value) + '">' + esc(t.short) + "</button>"
        ).join("") +
      "</div>" +
      renderTagFilterRow(state.contacts.tags, state.contacts.tag, "data-contact-tag") +
      renderGroupNudgeEntry(state.contacts.tag) +
      '<div class="toggle-row">' +
        '<label class="checkbox-label">' +
          '<input type="checkbox" id="show-muted-checkbox"' + (state.contacts.includeMuted ? " checked" : "") + ">" +
          "<span>Show muted</span>" +
        "</label>" +
        '<span class="header-date tabular">' + esc(list.length + (list.length === 1 ? " contact" : " contacts")) + "</span>" +
      "</div>" +
      body
    );
  }

  /* ---------- Quick Log Tab (§9.3) ---------- */
  function renderQuickLogTab() {
    const recents = API.getRecentContacts();
    const q = state.quickLog.q.trim().toLowerCase();
    const sourceList = state.contacts.list;
    const matches = q
      ? sourceList.filter((c) => (c.name + " " + (c.context_note || "")).toLowerCase().includes(q)).slice(0, 8)
      : sourceList.slice(0, 6);

    const sel = state.quickLog.selected;

    return (
      '<section class="section-card">' +
        '<div class="search-bar">' +
          '<span class="search-icon">' + svgSearch() + "</span>" +
          '<input type="search" id="log-search-input" value="' + esc(state.quickLog.q) + '" placeholder="Search contact to log" aria-label="Search contact to log">' +
        "</div>" +
        (recents.length > 0 && !q
          ? '<div><div class="field-hint" style="margin-bottom:8px">Recent</div>' +
              '<div class="recent-chips">' +
                recents.map((r) =>
                  '<button type="button" class="chip' + (sel && sel.contact_id === r.contact_id ? " is-active" : "") + '" data-pick-log-cid="' + esc(r.contact_id) + '" data-pick-log-name="' + esc(r.name) + '">' + esc(r.name) + "</button>"
                ).join("") +
              "</div>" +
            "</div>"
          : "") +
        (matches.length > 0
          ? '<div class="contact-list">' +
              matches.map((c) =>
                '<button type="button" class="contact-row" data-pick-log-cid="' + esc(c.contact_id) + '" data-pick-log-name="' + esc(c.name) + '">' +
                  '<div class="contact-row-main"><div class="contact-row-name">' + esc(c.name) + '</div><div class="contact-row-sub">' + esc(shortTier(c.tier)) + "</div></div>" +
                  '<div class="contact-row-status">' + (sel && sel.contact_id === c.contact_id ? "Selected ✓" : "Select") + "</div>" +
                "</button>"
              ).join("") +
            "</div>"
          : (!state.contacts.loaded ? '<p class="field-hint">Loading contacts…</p>' : '<p class="field-hint">No matching contacts.</p>')) +
      "</section>" +
      '<section class="section-card">' +
        (sel
          ? '<div class="selected-banner"><span>' + esc(sel.name) + '</span><button type="button" class="btn-link" id="clear-log-pick-btn">Change</button></div>'
          : '<p class="field-hint" style="margin:0">Pick a contact above, then tap Call or In person.</p>') +
        '<div class="field">' +
          '<label for="log-note-input">Note (optional)</label>' +
          '<input id="log-note-input" type="text" maxlength="240" value="' + esc(state.quickLog.note) + '" placeholder="e.g., Caught up over lunch">' +
        "</div>" +
        '<div class="touch-row">' +
          '<button type="button" class="btn btn-primary" id="quick-log-call-btn"' + (!sel || state.quickLog.busy ? " disabled" : "") + ">📞 Logged call</button>" +
          '<button type="button" class="btn btn-primary" id="quick-log-inperson-btn"' + (!sel || state.quickLog.busy ? " disabled" : "") + ">🤝 Saw in person</button>" +
        "</div>" +
      "</section>"
    );
  }

  /* ---------- Settings Tab (§9.4) ---------- */
  function renderSettingsTab() {
    if (state.settings.loading && !state.settings.loaded) {
      return '<div class="skeleton"></div><div class="skeleton"></div>';
    }
    const cfg = state.settings.config || {};
    const sum = state.today.summary || {};
    const calEnabled = String(cfg.calendar_match_enabled || "TRUE").toUpperCase() !== "FALSE";
    const macStale = sum.mac_sync_stale === true || String(sum.mac_sync_stale).toUpperCase() === "TRUE";
    const currentSess = API.getSession();

    return (
      (state.settings.error ? '<div class="error-banner" role="alert">' + esc(state.settings.error) + "</div>" : "") +
      '<form id="settings-form" class="section-card">' +
        '<h2 class="section-title">Cadences & reminders</h2>' +
        '<div class="setting-row"><label for="cfg-inner">Inner Circle (days)</label><input id="cfg-inner" class="setting-input-sm tabular" type="number" min="1" max="365" value="' + esc(cfg.cadence_inner_circle || "30") + '"></div>' +
        '<div class="setting-row"><label for="cfg-close">Close Friends & Family (days)</label><input id="cfg-close" class="setting-input-sm tabular" type="number" min="1" max="365" value="' + esc(cfg.cadence_close || "75") + '"></div>' +
        '<div class="setting-row"><label for="cfg-pro">Professional Network (days)</label><input id="cfg-pro" class="setting-input-sm tabular" type="number" min="1" max="730" value="' + esc(cfg.cadence_professional || "120") + '"></div>' +
        '<div class="setting-row"><label for="cfg-bday">Birthday heads-up (days)</label><input id="cfg-bday" class="setting-input-sm tabular" type="number" min="0" max="14" value="' + esc(cfg.birthday_headsup_days || "2") + '"></div>' +
        '<label class="checkbox-label"><input type="checkbox" id="cfg-cal-match"' + (calEnabled ? " checked" : "") + "><span>Match past Calendar meetings as touches</span></label>" +
        '<button type="submit" class="btn btn-primary btn-full"' + (state.settings.saving ? " disabled" : "") + ">" + (state.settings.saving ? "Saving…" : "Save settings") + "</button>" +
      "</form>" +
      '<section class="section-card">' +
        '<h2 class="section-title">Holidays</h2>' +
        '<p class="field-hint" style="margin:0">' +
          esc(sum.next_holiday ? ("Next enabled holiday: " + sum.next_holiday + ".") : "Holidays 2026–2035 are scheduled automatically.") +
          " Per-contact holiday overrides (Default, ALL, NONE, or custom picks) can be changed in each contact's editor." +
        "</p>" +
      "</section>" +
      '<section class="section-card">' +
        '<h2 class="section-title">Sync health</h2>' +
        '<div class="health-line"><span>Mac (iMessage & Calls)</span><strong class="tabular">' + esc(shortSyncTime(cfg.last_mac_sync_at || sum.last_mac_sync_at) + (macStale ? " ⚠" : " ✓")) + "</strong></div>" +
        '<div class="health-line"><span>Gmail</span><strong class="tabular">' + esc(shortSyncTime(cfg.last_gmail_sync_at || sum.last_gmail_sync_at)) + "</strong></div>" +
        '<div class="health-line"><span>Calendar</span><strong class="tabular">' + esc(shortSyncTime(cfg.last_cal_sync_at || sum.last_cal_sync_at)) + "</strong></div>" +
        '<div class="touch-row">' +
          '<button type="button" class="btn btn-secondary" id="run-google-sync-btn"' + (state.settings.syncBusy ? " disabled" : "") + ">Refresh Gmail & Cal</button>" +
          '<button type="button" class="btn btn-secondary" id="run-queue-build-btn"' + (state.settings.syncBusy ? " disabled" : "") + ">Build queue now</button>" +
        "</div>" +
      "</section>" +
      '<section class="section-card">' +
        '<h2 class="section-title">Signed-in devices</h2>' +
        (state.settings.devices.length === 0
          ? '<p class="field-hint" style="margin:0">No active device sessions found.</p>'
          : state.settings.devices.map((d) => {
              const isCurrent = currentSess && currentSess.device_id === d.device_id;
              return (
                '<div class="device-row">' +
                  '<div class="device-meta">' +
                    '<div class="device-name">' + esc(d.label || d.device_id) + (isCurrent ? " (this device)" : "") + "</div>" +
                    '<div class="device-sub tabular">Last used ' + esc(shortSyncTime(d.last_used_at)) + "</div>" +
                  "</div>" +
                  '<button type="button" class="btn btn-danger" data-revoke-device="' + esc(d.device_id) + '">Revoke</button>' +
                "</div>"
              );
            }).join("")) +
        '<button type="button" class="btn btn-outline btn-full" id="sign-out-btn">Sign out</button>' +
      "</section>" +
      '<section class="section-card app-build-card">' +
        '<div class="app-build-row">' +
          '<h2 class="section-title" style="margin:0">App</h2>' +
          '<span class="build-label" id="build-label">Build ' + esc(BUILD_VERSION) + "</span>" +
        "</div>" +
        '<p class="field-hint" style="margin:0">If the app looks out of date, tap Refresh app to load the latest version. Your sign-in and data stay safe.</p>' +
        '<button type="button" class="btn btn-secondary btn-full" id="refresh-app-btn">Refresh app</button>' +
      "</section>"
    );
  }

  /* ---------- Actions ---------- */
  async function runActionWithStatus(fn, retryLabel) {
    setSavePill("saving", "Saving…");
    try {
      const res = await fn();
      setSavePill("saved", "Saved ✓");
      return res;
    } catch (err) {
      setSavePill("error", retryLabel || "Retry", () => runActionWithStatus(fn, retryLabel));
      showToast(err.message || "Action failed. Tap Retry.");
      throw err;
    }
  }

  function findTodayItem(qid) {
    return state.today.items.find((i) => i.queue_id === qid);
  }

  function toggleRecentContext(toggleEl) {
    if (!toggleEl) return;
    const key = toggleEl.getAttribute("data-context-key") || "";
    if (!key) return;
    state.expandedContext[key] = !state.expandedContext[key];
    const expanded = Boolean(state.expandedContext[key]);
    toggleEl.setAttribute("aria-expanded", expanded ? "true" : "false");
    const root = toggleEl.closest(".recent-context") || toggleEl.parentElement;
    const panel = root ? root.querySelector("[data-context-panel]") : null;
    if (panel) {
      if (expanded) panel.removeAttribute("hidden");
      else panel.setAttribute("hidden", "");
    }
    const chev = toggleEl.querySelector(".context-chevron");
    if (chev) chev.classList.toggle("is-open", expanded);
  }

  function cardFor(qid) {
    const cards = appEl.querySelectorAll("article[data-qid]");
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute("data-qid") === String(qid)) return cards[i];
    }
    return null;
  }

  function draftTextareaFor(qid) {
    const card = cardFor(qid);
    return card ? card.querySelector("textarea[data-draft-input]") : null;
  }

  function autoGrowTextarea(el) {
    if (!el) return;
    el.style.height = "auto";
    const border = el.offsetHeight - el.clientHeight;
    el.style.height = (el.scrollHeight + border) + "px";
  }

  function isDraftFieldFocused() {
    const el = document.activeElement;
    return Boolean(el && el.matches && el.matches("textarea.draft-inline-input, input.draft-subject-input") && appEl.contains(el));
  }

  function syncCardSmsHref(qid) {
    const item = findTodayItem(qid);
    const card = cardFor(qid);
    if (!item || !card) return;
    const a = card.querySelector('a[data-action="open-imessage"]');
    if (!a) return;
    const href = buildSmsHref(itemSmsPhone(item), item.draft_text || "");
    if (href) a.setAttribute("href", href);
    else a.removeAttribute("href");
  }

  function setDraftStatus(qid, kind, text) {
    const card = cardFor(qid);
    const el = card ? card.querySelector("[data-draft-status]") : null;
    if (!el) return;
    window.clearTimeout(draftStatusTimers[qid]);
    el.className = "draft-save-status" + (kind ? " is-" + kind : "");
    el.textContent = text || "";
    if (kind === "saved") {
      draftStatusTimers[qid] = window.setTimeout(() => {
        el.classList.add("is-faded");
      }, 1600);
    }
  }

  function updateDraftBadge(qid) {
    const item = findTodayItem(qid);
    const card = cardFor(qid);
    if (!item || !card) return;
    const slot = card.querySelector("[data-draft-badge]");
    if (slot) slot.innerHTML = renderDraftSourceBadge(item.draft_source);
    const resetBtn = card.querySelector('[data-action="reset-draft"]');
    const canReset = item.draft_source === "ai_bot" || item.draft_source === "manual";
    if (resetBtn && !canReset) {
      resetBtn.remove();
    } else if (!resetBtn && canReset) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-reset-template";
      btn.setAttribute("data-action", "reset-draft");
      btn.setAttribute("data-qid", String(qid));
      btn.textContent = "Reset to template";
      btn.addEventListener("click", () => { handleResetDraft(qid); });
      card.querySelector(".draft-block").appendChild(btn);
    }
  }

  function markDraftDirty(qid) {
    const item = findTodayItem(qid);
    if (!item) return;
    const ta = draftTextareaFor(qid);
    const card = cardFor(qid);
    const subj = card ? card.querySelector("input[data-draft-subject]") : null;
    if (ta) item.draft_text = ta.value;
    if (subj) item.draft_subject = subj.value;
    draftDirty[qid] = true;
    syncCardSmsHref(qid);
    window.clearTimeout(draftSaveTimers[qid]);
    draftSaveTimers[qid] = window.setTimeout(() => { saveDraftNow(qid); }, DRAFT_SAVE_DEBOUNCE_MS);
  }

  // Silent background save to the existing queue.edit_draft endpoint.
  // Updates only the tiny inline status pill — never re-renders the card.
  async function saveDraftNow(qid) {
    window.clearTimeout(draftSaveTimers[qid]);
    delete draftSaveTimers[qid];
    if (draftSaving[qid]) {
      draftResave[qid] = true;
      return draftSaving[qid];
    }
    if (!draftDirty[qid]) return;
    const item = findTodayItem(qid);
    if (!item) { delete draftDirty[qid]; return; }
    const ta = draftTextareaFor(qid);
    const card = cardFor(qid);
    const subj = card ? card.querySelector("input[data-draft-subject]") : null;
    const text = String(ta ? ta.value : (item.draft_text || ""));
    if (!text.trim()) {
      setDraftStatus(qid, "error", "Draft can't be empty");
      return;
    }
    const payload = { queue_id: qid, draft_text: text };
    if (subj) payload.draft_subject = subj.value.trim();
    draftDirty[qid] = false;
    setDraftStatus(qid, "saving", "Saving…");
    const run = (async () => {
      try {
        await API.call("queue.edit_draft", payload);
        const current = findTodayItem(qid) || item;
        if (!draftDirty[qid]) {
          current.draft_source = "manual";
        }
        persistTodayCache();
        updateDraftBadge(qid);
        setDraftStatus(qid, "saved", "Saved ✓");
      } catch (err) {
        draftDirty[qid] = true;
        setDraftStatus(qid, "error", "Not saved — tap to retry");
      }
    })();
    draftSaving[qid] = run;
    try { await run; } finally {
      delete draftSaving[qid];
      if (draftResave[qid]) {
        delete draftResave[qid];
        if (draftDirty[qid]) await saveDraftNow(qid);
      }
    }
  }

  async function flushDraftSave(qid) {
    if (draftSaveTimers[qid] || draftDirty[qid] || draftSaving[qid]) {
      await saveDraftNow(qid);
      if (draftSaving[qid]) await draftSaving[qid];
    }
  }

  function bindInlineDraftEditors() {
    appEl.querySelectorAll("textarea.draft-inline-input, input.draft-subject-input").forEach((el) => {
      const qid = el.getAttribute("data-draft-input") || el.getAttribute("data-draft-subject");
      if (el.tagName === "TEXTAREA") autoGrowTextarea(el);
      el.addEventListener("input", () => {
        if (el.tagName === "TEXTAREA") autoGrowTextarea(el);
        markDraftDirty(qid);
      });
      el.addEventListener("blur", () => {
        if (draftDirty[qid] || draftSaveTimers[qid]) saveDraftNow(qid);
        // Apply any render that was deferred while typing, once focus has moved on.
        window.setTimeout(() => {
          if (deferredRender && !isDraftFieldFocused()) render();
        }, 350);
      });
    });
    appEl.querySelectorAll(".draft-save-status.is-error").forEach((el) => {
      el.addEventListener("click", () => {
        const qid = el.getAttribute("data-draft-status");
        draftDirty[qid] = true;
        saveDraftNow(qid);
      });
    });
  }

  async function handleResetDraft(qid) {
    const item = findTodayItem(qid);
    if (!item || state.resettingQueueId) return;
    state.resettingQueueId = qid;
    window.clearTimeout(draftSaveTimers[qid]);
    delete draftSaveTimers[qid];
    const card = cardFor(qid);
    const resetBtn = card ? card.querySelector('[data-action="reset-draft"]') : null;
    if (resetBtn) { resetBtn.disabled = true; resetBtn.textContent = "Resetting…"; }
    try {
      if (draftSaving[qid]) await draftSaving[qid];
      const res = await runActionWithStatus(() => API.call("queue.reset_draft", { queue_id: qid }));
      const current = findTodayItem(qid);
      if (current) {
        if (res && res.draft_text !== undefined) current.draft_text = res.draft_text;
        if (res && res.draft_subject !== undefined) current.draft_subject = res.draft_subject;
        current.draft_source = (res && res.draft_source) || "template";
      }
      delete draftDirty[qid];
      persistTodayCache();
      const liveCard = cardFor(qid);
      const ta = draftTextareaFor(qid);
      if (ta && current) {
        ta.value = current.draft_text || "";
        autoGrowTextarea(ta);
      }
      const subj = liveCard ? liveCard.querySelector("input[data-draft-subject]") : null;
      if (subj && current) subj.value = current.draft_subject || "";
      syncCardSmsHref(qid);
      updateDraftBadge(qid);
      setDraftStatus(qid, "", "");
      showToast("Draft reset to template");
    } catch (_) {
    } finally {
      state.resettingQueueId = null;
      const c2 = cardFor(qid);
      const btn = c2 ? c2.querySelector('[data-action="reset-draft"]') : null;
      if (btn) { btn.disabled = false; btn.textContent = "Reset to template"; }
      else render();
    }
  }

  function handleOpenImessage(qid, anchorEl) {
    const item = findTodayItem(qid);
    const liveTa = item ? draftTextareaFor(qid) : null;
    if (item && liveTa) item.draft_text = liveTa.value;
    const smsUrl = item ? buildSmsHref(itemSmsPhone(item), item.draft_text || "") : "";
    if (!item || !smsUrl) {
      showToast("No phone number on file for this contact.");
      return false;
    }
    if (anchorEl && anchorEl.tagName === "A") {
      anchorEl.setAttribute("href", smsUrl);
    }
    // Optimistically switch card to opened so when Camron returns from Messages, Mark sent is ready.
    // Defer the re-render so it cannot cancel the anchor's own sms: navigation.
    item.status = "opened";
    setTimeout(function () { render(); }, 600);
    // Fire queue.opened non-blocking with keepalive so iOS does not lose the user gesture for sms:
    API.call("queue.opened", { queue_id: qid }, { keepalive: true }).catch(() => {});
    if (!anchorEl || anchorEl.tagName !== "A") {
      window.location.href = smsUrl;
    }
    return true;
  }

  async function handleOpenGmailDraft(qid) {
    const item = findTodayItem(qid);
    if (!item) return;
    // Make sure the latest inline edit is saved before the Gmail draft is built from the Sheet.
    await flushDraftSave(qid);
    const liveTa = draftTextareaFor(qid);
    if (liveTa) item.draft_text = liveTa.value;
    try {
      const res = await runActionWithStatus(() => API.call("queue.gmail_draft", { queue_id: qid }));
      item.status = "opened";
      render();
      const draftsUrl = (res && res.drafts_url) || "https://mail.google.com/mail/u/0/#drafts";
      const fb = { to: item.email || "", subject: item.draft_subject || "", body: item.draft_text || "" };
      if (res && res.copy_fallback && !item.draft_text) fb.body = res.copy_fallback.body || "";
      // Show clear action sheet with direct link + copy fallback (works reliably in iOS standalone PWA)
      openSheetModal(
        "Gmail draft ready",
        '<p class="field-hint" style="margin:0">' + esc(res && res.reused ? "Updated your existing Gmail draft." : "Saved a new draft in your Gmail Drafts folder. Nothing has been sent.") + "</p>" +
        '<a class="btn btn-primary btn-full" href="' + esc(draftsUrl) + '" target="_blank" rel="noopener noreferrer">Open Gmail Drafts</a>' +
        '<button type="button" class="btn btn-secondary btn-full" id="copy-gmail-fallback-btn">Copy email text</button>',
        (body) => {
          const cp = body.querySelector("#copy-gmail-fallback-btn");
          if (cp) {
            cp.addEventListener("click", async () => {
              const txt = "To: " + fb.to + "\nSubject: " + fb.subject + "\n\n" + fb.body;
              await copyToClipboard(txt);
              showToast("Copied email draft");
            });
          }
        }
      );
    } catch (_) {}
  }

  async function handleQueueResolution(action, payload, label, undoable) {
    const qid = payload.queue_id;
    try {
      await runActionWithStatus(() => API.call(action, payload));
      state.today.items = state.today.items.filter((i) => i.queue_id !== qid);
      render();
      showToast(label, undoable ? async () => {
        try {
          await runActionWithStatus(() => API.call("queue.undo", { queue_id: qid }));
          await refreshToday(false);
          showToast("Restored to Today");
        } catch (_) {}
      } : null);
      refreshToday(false);
    } catch (_) {}
  }

  async function handleQuickTouch(contactId, contactName, kind, note) {
    try {
      await runActionWithStatus(() => API.call("touch.log", {
        contact_id: contactId,
        kind: kind,
        note: note || ""
      }));
      API.pushRecentContact({ contact_id: contactId, name: contactName });
      showToast((kind === "in_person" ? "Logged in-person touch" : "Logged call") + " for " + contactName);
      refreshToday(false);
    } catch (_) {}
  }

  function openMoreMenu(qid) {
    const item = findTodayItem(qid);
    if (!item) return;
    openSheetModal(
      item.name,
      '<div class="sheet-actions">' +
        '<button type="button" class="btn btn-secondary btn-full" id="menu-copy-btn">Copy draft</button>' +
        '<button type="button" class="btn btn-secondary btn-full" id="menu-edit-contact-btn">Edit contact</button>' +
        '<button type="button" class="btn btn-outline btn-full" id="menu-dismiss-btn">Dismiss item</button>' +
        '<button type="button" class="btn btn-danger btn-full" id="menu-mute-btn">Mute ' + esc(item.name) + "</button>" +
      "</div>",
      (body) => {
        body.querySelector("#menu-copy-btn").addEventListener("click", async () => {
          const liveTa = draftTextareaFor(qid);
          await copyToClipboard(liveTa ? liveTa.value : (item.draft_text || ""));
          closeModal();
          showToast("Draft copied to clipboard");
        });
        body.querySelector("#menu-edit-contact-btn").addEventListener("click", () => {
          closeModal();
          openContactEditor(item.contact_id);
        });
        body.querySelector("#menu-dismiss-btn").addEventListener("click", () => {
          closeModal();
          handleQueueResolution("queue.dismiss", { queue_id: qid }, "Dismissed", true);
        });
        body.querySelector("#menu-mute-btn").addEventListener("click", async () => {
          closeModal();
          await runActionWithStatus(() => API.call("contact.mute", { contact_id: item.contact_id, muted: true }));
          state.today.items = state.today.items.filter((i) => i.contact_id !== item.contact_id);
          render();
          showToast("Muted " + item.name);
          refreshToday(false);
        });
      }
    );
  }

  /* ---------- Quick import (paste / vCard) ---------- */
  function importParser() {
    return PARSE || window.CrmImportParse;
  }

  function previewRowsFromText(text, existing) {
    const parser = importParser();
    if (!parser) return [];
    return parser.flagDuplicates(parser.parseImportText(text), existing || []);
  }

  function renderImportPreviewHtml(rows) {
    if (!rows.length) {
      return '<p class="field-hint" id="import-preview-empty">Paste one name per line to preview contacts.</p>';
    }
    return (
      '<div class="import-count" id="import-preview-count">' +
        esc(rows.length + (rows.length === 1 ? " contact" : " contacts") + " ready to review") +
      "</div>" +
      '<div class="import-preview-list" id="import-preview-list">' +
        rows.map((row, idx) => {
          const dupLabel = row.duplicate
            ? (row.duplicate_reason === "batch"
              ? "Duplicate in this list"
              : ("Possible duplicate · " + (row.duplicate_of || "existing contact")))
            : "";
          return (
            '<article class="import-preview-row' + (row.duplicate ? " is-dup" : "") + '" data-import-idx="' + idx + '">' +
              '<div class="import-preview-head">' +
                (dupLabel ? '<span class="import-dup-flag">' + esc(dupLabel) + "</span>" : "<span></span>") +
                '<button type="button" class="btn-icon import-remove-btn" data-import-remove="' + idx + '" aria-label="Remove ' + esc(row.name) + '">' + svgClose() + "</button>" +
              "</div>" +
              '<div class="field"><label for="imp-name-' + idx + '">Name</label><input id="imp-name-' + idx + '" type="text" data-import-field="name" data-import-idx="' + idx + '" value="' + esc(row.name) + '"></div>' +
              '<div class="form-grid-2">' +
                '<div class="field"><label for="imp-phone-' + idx + '">Phone</label><input id="imp-phone-' + idx + '" type="tel" inputmode="tel" data-import-field="phone" data-import-idx="' + idx + '" value="' + esc(row.phone) + '"></div>' +
                '<div class="field"><label for="imp-email-' + idx + '">Email</label><input id="imp-email-' + idx + '" type="email" inputmode="email" spellcheck="false" data-import-field="email" data-import-idx="' + idx + '" value="' + esc(row.email) + '"></div>' +
              "</div>" +
              '<div class="field"><label for="imp-note-' + idx + '">Note</label><input id="imp-note-' + idx + '" type="text" data-import-field="note" data-import-idx="' + idx + '" value="' + esc(row.note) + '"></div>' +
            "</article>"
          );
        }).join("") +
      "</div>"
    );
  }

  async function saveImportedContacts(rows, tier, skipDuplicates) {
    const payloadRows = rows.map((r) => ({
      name: String(r.name || "").trim(),
      phone_raw: String(r.phone || "").trim(),
      email: String(r.email || "").trim(),
      context_note: String(r.note || "").trim(),
      tier: tier
    })).filter((r) => r.name);

    try {
      return await API.call("contacts.import", {
        contacts: payloadRows,
        tier: tier,
        skip_existing: skipDuplicates
      });
    } catch (err) {
      const msg = String((err && err.message) || "");
      if (!/unknown action/i.test(msg)) throw err;
      const created = [];
      for (let i = 0; i < payloadRows.length; i++) {
        const saved = await API.call("contact.add", payloadRows[i]);
        if (saved && saved.contact) created.push(saved.contact);
      }
      return { created: created, created_count: created.length, skipped: [], skipped_count: 0 };
    }
  }

  async function openImportSheet() {
    openSheetModal("Import contacts", '<div class="skeleton"></div>');
    let existing = [];
    try {
      const data = await API.call("contacts.list", { include_muted: true }, { readOnly: true });
      existing = Array.isArray(data.contacts) ? data.contacts : [];
    } catch (_) {
      existing = state.contacts.list.slice();
    }

    let pasteText = "";
    let rows = [];
    let skipDuplicates = true;
    let tier = "Close Friends & Family";

    const html =
      '<form id="import-contacts-form" class="sheet-actions" novalidate>' +
        '<div id="import-error" class="error-banner" style="display:none" role="alert"></div>' +
        '<div class="field">' +
          '<label for="import-paste">Paste contacts</label>' +
          '<textarea id="import-paste" class="import-paste" placeholder="One person per line. A name is enough.&#10;EXAMPLE Riley Chen&#10;EXAMPLE Sam Taylor 801-555-0188&#10;EXAMPLE Morgan Blake from ExampleCorp"></textarea>' +
          '<p class="field-hint">Each line is one contact. Optional phone, email, or a short note such as “from ExampleCorp”. You can also paste vCard text or choose a .vcf file from Contacts.</p>' +
        "</div>" +
        '<div class="import-file-row">' +
          '<label class="btn btn-outline btn-full" for="import-vcf-file">Choose vCard file</label>' +
          '<input id="import-vcf-file" type="file" accept=".vcf,.vcard,text/vcard,text/x-vcard,text/plain" hidden>' +
        "</div>" +
        '<div class="field"><label for="import-tier">Tier for new contacts</label>' +
          '<select id="import-tier">' +
            TIERS.map((t) => '<option value="' + esc(t.value) + '"' + (t.value === tier ? " selected" : "") + ">" + esc(t.value) + "</option>").join("") +
          "</select>" +
        "</div>" +
        '<label class="checkbox-label"><input type="checkbox" id="import-skip-dups" checked><span>Skip likely duplicates</span></label>' +
        '<div id="import-preview">' + renderImportPreviewHtml([]) + "</div>" +
        '<button type="submit" class="btn btn-primary btn-full" id="import-save-btn" disabled>Save contacts</button>' +
      "</form>";

    openSheetModal("Import contacts", html, (body) => {
      const errBox = body.querySelector("#import-error");
      const pasteEl = body.querySelector("#import-paste");
      const previewEl = body.querySelector("#import-preview");
      const saveBtn = body.querySelector("#import-save-btn");
      const skipEl = body.querySelector("#import-skip-dups");
      const tierEl = body.querySelector("#import-tier");
      const fileEl = body.querySelector("#import-vcf-file");

      const showErr = (msg) => {
        errBox.textContent = msg;
        errBox.style.display = "block";
      };

      function syncSaveBtn() {
        const savable = rows.filter((r) => r.name && !(skipDuplicates && r.duplicate));
        saveBtn.disabled = savable.length === 0;
        saveBtn.textContent = savable.length ? ("Save " + savable.length + (savable.length === 1 ? " contact" : " contacts")) : "Save contacts";
      }

      function refreshPreviewFromRows() {
        const parser = importParser();
        rows = parser ? parser.flagDuplicates(rows, existing) : rows;
        previewEl.innerHTML = renderImportPreviewHtml(rows);
        bindPreviewEditors();
        syncSaveBtn();
      }

      function refreshPreviewFromPaste() {
        pasteText = pasteEl.value;
        rows = previewRowsFromText(pasteText, existing);
        previewEl.innerHTML = renderImportPreviewHtml(rows);
        bindPreviewEditors();
        syncSaveBtn();
      }

      function bindPreviewEditors() {
        previewEl.querySelectorAll("[data-import-remove]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const idx = Number(btn.getAttribute("data-import-remove"));
            rows.splice(idx, 1);
            refreshPreviewFromRows();
          });
        });
        previewEl.querySelectorAll("[data-import-field]").forEach((input) => {
          input.addEventListener("change", () => {
            const idx = Number(input.getAttribute("data-import-idx"));
            const field = input.getAttribute("data-import-field");
            if (!rows[idx]) return;
            rows[idx][field] = input.value.trim();
            refreshPreviewFromRows();
          });
        });
      }

      pasteEl.addEventListener("input", () => {
        errBox.style.display = "none";
        refreshPreviewFromPaste();
      });

      skipEl.addEventListener("change", () => {
        skipDuplicates = skipEl.checked;
        syncSaveBtn();
      });

      tierEl.addEventListener("change", () => {
        tier = tierEl.value;
      });

      fileEl.addEventListener("change", () => {
        const file = fileEl.files && fileEl.files[0];
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => {
          pasteEl.value = String(reader.result || "");
          refreshPreviewFromPaste();
        };
        reader.onerror = () => showErr("Could not read that file.");
        reader.readAsText(file);
      });

      body.querySelector("#import-contacts-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        errBox.style.display = "none";
        const savable = rows.filter((r) => String(r.name || "").trim() && !(skipDuplicates && r.duplicate));
        if (!savable.length) return showErr("Add at least one new contact to save.");
        for (let i = 0; i < savable.length; i++) {
          const phoneErr = validatePhoneField(savable[i].phone);
          if (phoneErr) return showErr(savable[i].name + ": " + phoneErr);
          const emailErr = validateEmailField(savable[i].email);
          if (emailErr) return showErr(savable[i].name + ": " + emailErr);
        }
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving…";
        try {
          const res = await runActionWithStatus(() => saveImportedContacts(savable, tier, skipDuplicates));
          const n = Number((res && res.created_count) || (res && res.created && res.created.length) || savable.length);
          closeModal();
          showToast(n === 1 ? "Imported 1 contact" : ("Imported " + n + " contacts"));
          if (state.tab === "contacts") refreshContacts();
          else {
            state.contacts.loaded = false;
          }
          refreshToday(false);
        } catch (err) {
          saveBtn.disabled = false;
          syncSaveBtn();
          showErr(err.message || "Could not import contacts.");
        }
      });

      pasteEl.focus();
    });
  }

  /* ---------- Contact Editor Modal (§9.2, Q-30) ---------- */
  function validatePhoneField(val) {
    const v = String(val || "").trim();
    if (!v) return "";
    const digits = v.replace(/\D/g, "");
    if (v.startsWith("+")) {
      if (digits.length < 8 || digits.length > 15) return "Enter a valid international phone (e.g., +44 20 7946 0958).";
      return "";
    }
    if (digits.length === 10 || (digits.length === 11 && digits.startsWith("1"))) return "";
    return "Enter a 10-digit US phone or full +country code.";
  }

  function validateEmailField(val) {
    const v = String(val || "").trim();
    if (!v) return "";
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? "" : "Enter a valid email address.";
  }

  function validateBirthdayField(val) {
    if (!val) return "";
    if (!/^(\d{4}-)?\d{2}-\d{2}$/.test(val.trim())) return "Use MM-DD or YYYY-MM-DD";
    return "";
  }

  async function openContactEditor(contactId) {
    let contact = {
      contact_id: "",
      name: "",
      first_name: "",
      phone_raw: "",
      phone_e164: "",
      alt_phones_e164: "",
      email: "",
      alt_emails: "",
      preferred_channel: "iMessage",
      tier: "Close Friends & Family",
      cadence_days_override: "",
      birthday: "",
      anniversary: "",
      spouse_kids: "",
      spouse_name: "",
      kids: "",
      how_we_know: "",
      tags: [],
      context_note: "",
      holiday_override: "",
      muted: false
    };
    let recentTouches = [];
    let recentContext = [];
    let notes = [];
    let suggestions = [];
    let lifeEvents = [];
    let catalogTags = (state.contacts.tags && state.contacts.tags.length) ? state.contacts.tags.slice() : DEFAULT_TAGS.slice();

    if (contactId) {
      openSheetModal("Loading contact…", '<div class="skeleton"></div>');
      try {
        const res = await API.call("contact.get", { contact_id: contactId }, { readOnly: true });
        if (res && res.contact) contact = res.contact;
        recentTouches = (res && res.recent_touches) || [];
        recentContext = normalizeRecentContext(
          (contact && contact.recent_context) || (res && res.recent_context)
        );
        notes = Array.isArray(res && res.notes) ? res.notes : [];
        suggestions = Array.isArray(res && res.suggestions) ? res.suggestions : [];
        lifeEvents = Array.isArray(res && res.life_events) ? res.life_events : [];
        if (Array.isArray(res && res.tags) && res.tags.length) catalogTags = res.tags;
      } catch (err) {
        closeModal();
        showToast(err.message || "Could not load contact.");
        return;
      }
    }

    const selectedTags = normalizeTags(contact.tags);
    const spouseValue = String(contact.spouse_name || (!contact.kids ? contact.spouse_kids : "") || "");
    const rememberLong = String(contact.context_note || "").length > 140 || notes.length > 3;

    const rawOv = String(contact.holiday_override || "").trim();
    let holMode = "DEFAULT";
    let holCustomSet = new Set();
    if (rawOv.toUpperCase() === "ALL") holMode = "ALL";
    else if (rawOv.toUpperCase() === "NONE") holMode = "NONE";
    else if (rawOv) {
      holMode = "CUSTOM";
      rawOv.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean).forEach((k) => holCustomSet.add(k));
    }

    const formHtml =
      '<form id="contact-editor-form" class="sheet-actions" novalidate>' +
        '<div id="ce-error" class="error-banner" style="display:none" role="alert"></div>' +
        '<div class="field"><label for="ce-name">Full name *</label><input id="ce-name" type="text" required value="' + esc(contact.name) + '"></div>' +
        '<div class="form-grid-2">' +
          '<div class="field"><label for="ce-phone">Phone</label><input id="ce-phone" type="tel" inputmode="tel" value="' + esc(contact.phone_raw || contact.phone_e164) + '" placeholder="(801) 555-0142"></div>' +
          '<div class="field"><label for="ce-channel">Channel</label>' +
            '<select id="ce-channel">' +
              '<option value="iMessage"' + (contact.preferred_channel === "iMessage" ? " selected" : "") + '>iMessage</option>' +
              '<option value="Gmail"' + (contact.preferred_channel === "Gmail" ? " selected" : "") + '>Gmail</option>' +
            "</select>" +
          "</div>" +
        "</div>" +
        '<div class="field"><label for="ce-alt-phones">Alt phones (comma-separated)</label><input id="ce-alt-phones" type="text" value="' + esc(contact.alt_phones_e164) + '"></div>' +
        '<div class="field"><label for="ce-email">Email</label><input id="ce-email" type="email" inputmode="email" spellcheck="false" value="' + esc(contact.email) + '"></div>' +
        '<div class="field"><label for="ce-alt-emails">Alt emails (comma-separated)</label><input id="ce-alt-emails" type="text" spellcheck="false" value="' + esc(contact.alt_emails) + '"></div>' +
        '<div class="form-grid-2">' +
          '<div class="field"><label for="ce-tier">Tier</label>' +
            '<select id="ce-tier">' +
              TIERS.map((t) => '<option value="' + esc(t.value) + '"' + (contact.tier === t.value ? " selected" : "") + ">" + esc(t.value) + "</option>").join("") +
            "</select>" +
          "</div>" +
          '<div class="field"><label for="ce-cadence">Cadence override (d)</label><input id="ce-cadence" type="number" min="1" max="730" value="' + esc(contact.cadence_days_override) + '" placeholder="Default"></div>' +
        "</div>" +
        '<div class="form-grid-2">' +
          '<div class="field"><label for="ce-birthday">Birthday</label><input id="ce-birthday" type="text" placeholder="MM-DD or YYYY-MM-DD" value="' + esc(contact.birthday) + '"></div>' +
          '<div class="field"><label for="ce-anniversary">Anniversary</label><input id="ce-anniversary" type="text" placeholder="MM-DD or YYYY-MM-DD" value="' + esc(contact.anniversary || "") + '"></div>' +
        "</div>" +
        '<details class="remember-block"' + (rememberLong ? "" : " open") + '>' +
          '<summary>Things to remember</summary>' +
          '<div class="remember-body">' +
            '<div class="field"><label for="ce-spouse-name">Spouse name</label><input id="ce-spouse-name" type="text" value="' + esc(spouseValue) + '" placeholder="e.g. Sarah"></div>' +
            '<div class="field"><label for="ce-kids">Kids (names, ages or birthdays)</label><input id="ce-kids" type="text" value="' + esc(contact.kids || "") + '" placeholder="e.g. Emma 8, Liam 5"></div>' +
            '<div class="field"><label for="ce-how">How we know each other</label><input id="ce-how" type="text" value="' + esc(contact.how_we_know || "") + '" placeholder="Church ward, college, work…"></div>' +
            '<div class="field"><label for="ce-note">What we talk about / ask next time</label><textarea id="ce-note" placeholder="Interests, recent life updates, questions to ask…">' + esc(contact.context_note) + "</textarea></div>" +
          "</div>" +
        "</details>" +
        '<div class="field">' +
          "<label>Tags</label>" +
          '<div class="chip-row" id="ce-tag-row" role="group" aria-label="Contact tags">' +
            catalogTags.map((t) =>
              '<button type="button" class="chip' + (selectedTags.some((s) => s.toLowerCase() === String(t).toLowerCase()) ? " is-active" : "") + '" data-ce-tag="' + esc(t) + '">' + esc(t) + "</button>"
            ).join("") +
          "</div>" +
          '<div class="quick-note-row">' +
            '<input type="text" class="quick-note-input" id="ce-new-tag" maxlength="40" placeholder="Add a tag…" aria-label="Add a new tag">' +
            '<button type="button" class="quick-note-btn" id="ce-add-tag-btn">Add</button>' +
          "</div>" +
        "</div>" +
        (contactId
          ? '<div class="field">' +
              "<label>Add note</label>" +
              '<div class="quick-note-row" id="ce-add-note-row">' +
                '<input type="text" class="quick-note-input" id="ce-add-note" maxlength="300" placeholder="e.g. Their son just left on a mission" aria-label="Add a dated note">' +
                '<button type="button" class="quick-note-btn" id="ce-add-note-btn">Save</button>' +
              "</div>" +
              (notes.length
                ? '<details class="notes-log"' + (notes.length > 3 ? "" : " open") + ">" +
                    "<summary>Dated notes (" + notes.length + ")</summary>" +
                    '<div class="notes-log-list">' +
                      notes.map((n, nIdx) =>
                        '<div class="notes-log-item">' +
                          '<div class="notes-log-item-main"><span class="tabular">' + esc(String(n.noted_on || "").slice(5).replace("-", "/")) + "</span><span>" + esc(n.note_text) + "</span></div>" +
                          '<button type="button" class="note-followup-btn" data-follow-up-note="' + nIdx + '">Follow up</button>' +
                        "</div>"
                      ).join("") +
                    "</div>" +
                  "</details>"
                : '<p class="field-hint" style="margin:6px 0 0">No dated notes yet.</p>') +
            "</div>"
          : "") +
        (contactId
          ? '<div class="life-events-section">' +
              '<div class="life-events-section-head">' +
                "<label>Life events (" + lifeEvents.length + ")</label>" +
                '<button type="button" class="btn btn-secondary" id="ce-add-life-event-btn" style="min-height:44px;padding:0 12px;font-size:13px">+ Add event</button>' +
              "</div>" +
              (lifeEvents.length
                ? lifeEvents.map((ev, eIdx) =>
                    '<div class="life-event-row">' +
                      '<div class="life-event-row-info">' +
                        '<span class="life-event-row-label">' + esc(ev.label) + "</span>" +
                        '<span class="life-event-row-meta">' + esc(ev.kind + (ev.next_checkin_on ? " · next " + ev.next_checkin_on : "")) + "</span>" +
                      "</div>" +
                      '<div class="life-event-row-btns">' +
                        '<button type="button" class="btn btn-secondary" data-edit-life-event="' + eIdx + '">Edit</button>' +
                        '<button type="button" class="btn btn-outline" data-end-life-event="' + esc(ev.event_id) + '">End</button>' +
                      "</div>" +
                    "</div>"
                  ).join("")
                : '<p class="field-hint" style="margin:0">No active life events. Tap Follow up on any note or + Add event.</p>') +
            "</div>"
          : "") +
        (contactId && suggestions.length
          ? '<div class="suggestions-block">' +
              "<label>Suggested facts</label>" +
              suggestions.map((s) =>
                '<div class="suggestion-card" data-suggestion-id="' + esc(s.suggestion_id) + '">' +
                  '<p class="suggestion-text">' + esc(s.fact_text) + "</p>" +
                  '<p class="suggestion-source">' + esc(suggestionSourceLabel(s)) + "</p>" +
                  '<div class="suggestion-actions">' +
                    '<button type="button" class="btn btn-primary" data-accept-suggestion="' + esc(s.suggestion_id) + '">Accept</button>' +
                    '<button type="button" class="btn btn-outline" data-dismiss-suggestion="' + esc(s.suggestion_id) + '">Dismiss</button>' +
                  "</div>" +
                "</div>"
              ).join("") +
            "</div>"
          : "") +
        (contactId
          ? renderRecentContextStrip(recentContext, {
              key: "contact:" + String(contactId),
              firstName: firstNameOf(contact)
            })
          : "") +
        '<div class="field"><label for="ce-hol-mode">Holidays</label>' +
          '<select id="ce-hol-mode">' +
            '<option value="DEFAULT"' + (holMode === "DEFAULT" ? " selected" : "") + '>Tier default</option>' +
            '<option value="ALL"' + (holMode === "ALL" ? " selected" : "") + '>All enabled holidays</option>' +
            '<option value="NONE"' + (holMode === "NONE" ? " selected" : "") + '>None</option>' +
            '<option value="CUSTOM"' + (holMode === "CUSTOM" ? " selected" : "") + '>Pick specific holidays…</option>' +
          "</select>" +
        "</div>" +
        '<div id="ce-hol-picks" class="holiday-picks" style="display:' + (holMode === "CUSTOM" ? "grid" : "none") + '">' +
          HOLIDAY_OPTIONS.map((h) =>
            '<label class="checkbox-label"><input type="checkbox" name="hol_pick" value="' + esc(h.key) + '"' + (holCustomSet.has(h.key) ? " checked" : "") + "><span>" + esc(h.label) + "</span></label>"
          ).join("") +
        "</div>" +
        '<label class="checkbox-label"><input type="checkbox" id="ce-muted"' + (contact.muted === true || String(contact.muted).toUpperCase() === "TRUE" ? " checked" : "") + "><span>Mute reminders for this contact</span></label>" +
        '<button type="submit" class="btn btn-primary btn-full" id="ce-save-btn">Save contact</button>' +
        (contactId
          ? '<button type="button" class="btn btn-danger btn-full" id="ce-archive-btn">Archive contact</button>'
          : "") +
      "</form>" +
      (contactId
        ? '<div class="field" style="margin-top:8px">' +
            "<label>Last 5 touches</label>" +
            (recentTouches.length === 0
              ? '<p class="field-hint" style="margin:0">No touches recorded yet.</p>'
              : '<div class="touch-history-list">' +
                  recentTouches.map((t) =>
                    '<div class="touch-history-item">' +
                      '<span class="tabular">' + esc(shortSyncTime(t.touched_at)) + "</span>" +
                      "<span>" + esc(t.channel + " · " + t.direction) + "</span>" +
                    "</div>"
                  ).join("") +
                "</div>") +
          "</div>"
        : "");

    openSheetModal(contactId ? "Edit contact" : "Add contact", formHtml, (body) => {
      const holSel = body.querySelector("#ce-hol-mode");
      const holPicks = body.querySelector("#ce-hol-picks");
      holSel.addEventListener("change", () => {
        holPicks.style.display = holSel.value === "CUSTOM" ? "grid" : "none";
      });

      const contextToggle = body.querySelector("[data-action='toggle-context']");
      if (contextToggle) {
        contextToggle.addEventListener("click", () => {
          toggleRecentContext(contextToggle);
        });
      }

      function syncTagButtons() {
        body.querySelectorAll("[data-ce-tag]").forEach((btn) => {
          const name = btn.getAttribute("data-ce-tag") || "";
          const on = selectedTags.some((s) => s.toLowerCase() === name.toLowerCase());
          btn.classList.toggle("is-active", on);
        });
      }
      body.querySelectorAll("[data-ce-tag]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const name = btn.getAttribute("data-ce-tag") || "";
          const idx = selectedTags.findIndex((s) => s.toLowerCase() === name.toLowerCase());
          if (idx >= 0) selectedTags.splice(idx, 1);
          else selectedTags.push(name);
          syncTagButtons();
        });
      });
      const addTagBtn = body.querySelector("#ce-add-tag-btn");
      const newTagInput = body.querySelector("#ce-new-tag");
      function addInlineTag() {
        const name = newTagInput ? newTagInput.value.trim() : "";
        if (!name) return;
        if (!selectedTags.some((s) => s.toLowerCase() === name.toLowerCase())) selectedTags.push(name);
        if (!catalogTags.some((s) => String(s).toLowerCase() === name.toLowerCase())) {
          catalogTags.push(name);
          const row = body.querySelector("#ce-tag-row");
          if (row) {
            const chip = document.createElement("button");
            chip.type = "button";
            chip.className = "chip is-active";
            chip.setAttribute("data-ce-tag", name);
            chip.textContent = name;
            chip.addEventListener("click", () => {
              const idx = selectedTags.findIndex((s) => s.toLowerCase() === name.toLowerCase());
              if (idx >= 0) selectedTags.splice(idx, 1);
              else selectedTags.push(name);
              syncTagButtons();
            });
            row.appendChild(chip);
          }
        }
        if (newTagInput) newTagInput.value = "";
        syncTagButtons();
      }
      if (addTagBtn) addTagBtn.addEventListener("click", addInlineTag);
      body.querySelectorAll("[data-follow-up-note]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.getAttribute("data-follow-up-note"));
          const n = notes[idx];
          if (n) openLifeEventSheet(contact, { note: n });
        });
      });
      const addLifeBtn = body.querySelector("#ce-add-life-event-btn");
      if (addLifeBtn) {
        addLifeBtn.addEventListener("click", () => openLifeEventSheet(contact, {}));
      }
      body.querySelectorAll("[data-edit-life-event]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.getAttribute("data-edit-life-event"));
          const ev = lifeEvents[idx];
          if (ev) openLifeEventSheet(contact, { event: ev });
        });
      });
      body.querySelectorAll("[data-end-life-event]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const evId = btn.getAttribute("data-end-life-event");
          if (!evId) return;
          try {
            await runActionWithStatus(() => API.call("life.end", { event_id: evId }));
            showToast("Life event ended");
            openContactEditor(contactId);
            refreshToday(false);
          } catch (err) {
            showToast(err.message || "Could not end life event");
          }
        });
      });
      if (newTagInput) {
        newTagInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            addInlineTag();
          }
        });
      }

      const addNoteBtn = body.querySelector("#ce-add-note-btn");
      const addNoteInput = body.querySelector("#ce-add-note");
      async function saveEditorNote() {
        const noteText = addNoteInput ? addNoteInput.value.trim() : "";
        if (!noteText || !contactId) return;
        try {
          await runActionWithStatus(() => API.call("contact.note", { contact_id: contactId, note: noteText }));
          showToast("Note saved ✓");
          openContactEditor(contactId);
          refreshToday(false);
          if (state.tab === "contacts") refreshContacts();
        } catch (err) {
          showErr(err.message || "Could not save note.");
        }
      }
      if (addNoteBtn && contactId) addNoteBtn.addEventListener("click", saveEditorNote);
      if (addNoteInput && contactId) {
        addNoteInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            saveEditorNote();
          }
        });
      }

      body.querySelectorAll("[data-accept-suggestion]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const sid = btn.getAttribute("data-accept-suggestion");
          const sugObj = suggestions.find((x) => x.suggestion_id === sid);
          if (sugObj && sugObj.field_hint === "life_event") {
            openLifeEventSheet(c, { suggestion: sugObj });
            return;
          }
          btn.disabled = true;
          try {
            await runActionWithStatus(() => API.call("suggestion.accept", { suggestion_id: sid }));
            showToast("Suggestion added to notes");
            openContactEditor(contactId);
            refreshToday(false);
            if (state.tab === "contacts") refreshContacts();
          } catch (err) {
            btn.disabled = false;
            showErr(err.message || "Could not accept suggestion.");
          }
        });
      });
      body.querySelectorAll("[data-dismiss-suggestion]").forEach((btn) => {
        btn.addEventListener("click", async () => {
          const sid = btn.getAttribute("data-dismiss-suggestion");
          btn.disabled = true;
          try {
            await runActionWithStatus(() => API.call("suggestion.dismiss", { suggestion_id: sid }));
            showToast("Suggestion dismissed");
            openContactEditor(contactId);
            refreshToday(false);
            if (state.tab === "contacts") refreshContacts();
          } catch (err) {
            btn.disabled = false;
            showErr(err.message || "Could not dismiss suggestion.");
          }
        });
      });

      const form = body.querySelector("#contact-editor-form");
      const errBox = body.querySelector("#ce-error");
      const showErr = (msg) => {
        errBox.textContent = msg;
        errBox.style.display = "block";
        errBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
      };

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        errBox.style.display = "none";

        const name = body.querySelector("#ce-name").value.trim();
        const phoneRaw = body.querySelector("#ce-phone").value.trim();
        const altPhones = body.querySelector("#ce-alt-phones").value.trim();
        const email = body.querySelector("#ce-email").value.trim();
        const altEmails = body.querySelector("#ce-alt-emails").value.trim();
        const bday = body.querySelector("#ce-birthday").value.trim();
        const anniv = body.querySelector("#ce-anniversary").value.trim();

        if (!name) return showErr("Full name is required.");
        const phoneErr = validatePhoneField(phoneRaw);
        if (phoneErr) return showErr(phoneErr);
        for (const ap of altPhones.split(",").map((s) => s.trim()).filter(Boolean)) {
          const ae = validatePhoneField(ap);
          if (ae) return showErr("Alt phone: " + ae);
        }
        const emailErr = validateEmailField(email);
        if (emailErr) return showErr(emailErr);
        for (const em of altEmails.split(",").map((s) => s.trim()).filter(Boolean)) {
          const ee = validateEmailField(em);
          if (ee) return showErr("Alt email: " + ee);
        }
        const bErr = validateBirthdayField(bday);
        if (bErr) return showErr("Birthday: " + bErr);
        const aErr = validateBirthdayField(anniv);
        if (aErr) return showErr("Anniversary: " + aErr);

        let holidayOverride = "";
        if (holSel.value === "ALL") holidayOverride = "ALL";
        else if (holSel.value === "NONE") holidayOverride = "NONE";
        else if (holSel.value === "CUSTOM") {
          holidayOverride = Array.from(body.querySelectorAll('input[name="hol_pick"]:checked')).map((el) => el.value).join(",");
        }

        const payload = {
          contact_id: contactId || undefined,
          name: name,
          phone_raw: phoneRaw,
          phone_e164: phoneRaw,
          alt_phones_e164: altPhones,
          email: email,
          alt_emails: altEmails,
          preferred_channel: body.querySelector("#ce-channel").value,
          tier: body.querySelector("#ce-tier").value,
          cadence_days_override: body.querySelector("#ce-cadence").value.trim(),
          birthday: bday,
          anniversary: anniv,
          spouse_name: body.querySelector("#ce-spouse-name").value.trim(),
          kids: body.querySelector("#ce-kids").value.trim(),
          how_we_know: body.querySelector("#ce-how").value.trim(),
          tags: selectedTags.slice(),
          context_note: body.querySelector("#ce-note").value.trim(),
          holiday_override: holidayOverride,
          muted: body.querySelector("#ce-muted").checked
        };

        const saveBtn = body.querySelector("#ce-save-btn");
        saveBtn.disabled = true;
        saveBtn.textContent = "Saving…";
        try {
          await runActionWithStatus(() => API.call("contact.save", payload));
          closeModal();
          showToast(contactId ? "Contact saved" : "Contact added");
          if (state.tab === "contacts") refreshContacts();
          refreshToday(false);
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = "Save contact";
          showErr(err.message || "Could not save contact.");
        }
      });

      const archBtn = body.querySelector("#ce-archive-btn");
      if (archBtn) {
        archBtn.addEventListener("click", async () => {
          if (!window.confirm("Archive " + contact.name + "? They will be hidden from Today and Contacts.")) return;
          archBtn.disabled = true;
          try {
            await runActionWithStatus(() => API.call("contact.archive", { contact_id: contactId }));
            closeModal();
            showToast("Archived " + contact.name);
            if (state.tab === "contacts") refreshContacts();
            refreshToday(false);
          } catch (_) {
            archBtn.disabled = false;
          }
        });
      }
    });
  }


  const CAMPAIGN_OCCASIONS = [
    { key: "new_years", label: "🎆 New Year's", defaultMsg: "Happy New Year {first_name}! Hope this year brings great things for you and yours." },
    { key: "thanksgiving", label: "🦃 Thanksgiving", defaultMsg: "Happy Thanksgiving {first_name}! Grateful to have you in my corner — hope you have a great day." },
    { key: "christmas", label: "🎄 Christmas", defaultMsg: "Merry Christmas {first_name}! Wishing you and your family a wonderful holiday." },
    { key: "custom", label: "✏️ Custom", defaultMsg: "Hey {first_name}, hope you're doing great! Just wanted to check in." }
  ];



  /* ---------- v5 Phase B: Life Event Form Sheet ---------- */
  const LIFE_EVENT_KINDS = [
    { value: "mission", label: "Mission" },
    { value: "baby", label: "New baby" },
    { value: "job", label: "New job" },
    { value: "move", label: "Move" },
    { value: "illness", label: "Surgery / illness" },
    { value: "loss", label: "Loss of a loved one" },
    { value: "wedding", label: "Wedding" },
    { value: "promise", label: "Promise" },
    { value: "custom", label: "Custom" }
  ];

  function addDaysClient(ymd, days) {
    const p = String(ymd || "").slice(0, 10).split("-").map(Number);
    if (p.length !== 3) return ymd;
    const d = new Date(Date.UTC(p[0], p[1] - 1, p[2] + days));
    return d.toISOString().slice(0, 10);
  }

  function addMonthsClient(ymd, months) {
    const p = String(ymd || "").slice(0, 10).split("-").map(Number);
    if (p.length !== 3) return ymd;
    const m = p[1] - 1 + months;
    const ty = p[0] + Math.floor(m / 12);
    const tm = ((m % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
    const day = Math.min(p[2], lastDay);
    return ty + "-" + String(tm + 1).padStart(2, "0") + "-" + String(day).padStart(2, "0");
  }

  function offsetLabelClient(spec) {
    if (spec && typeof spec === "object") return spec.label || "custom";
    const s = String(spec || "").trim().toLowerCase();
    if (s === "weekly") return "weekly";
    const m = /^(\d+)(d|w|mo|y)$/.exec(s);
    if (!m) return /^\d{4}-\d{2}-\d{2}$/.test(s) ? "custom" : s;
    const n = Number(m[1]);
    if (m[2] === "d") return "+" + n + (n === 1 ? " day" : " days");
    if (m[2] === "w") return "+" + n + " wk";
    if (m[2] === "mo") return "+" + n + " mo";
    return "+" + n + (n === 1 ? " yr" : " yr");
  }

  /** CRM-QA-v5-03: turn a suggestion's checkin_offsets into dated check-ins from eventDate. */
  function checkinsFromOffsetsClient(offsets, eventDate) {
    let arr = offsets;
    if (typeof arr === "string") {
      try { arr = JSON.parse(arr); } catch (e) { arr = null; }
    }
    if (!Array.isArray(arr) || !arr.length) return null;
    const d = eventDate || denverYmd(new Date());
    const out = [];
    let prev = d;
    for (const spec of arr) {
      let date = "";
      if (spec && typeof spec === "object" && spec.date) {
        date = String(spec.date).slice(0, 10);
      } else {
        const s = String(spec || "").trim().toLowerCase();
        if (/^\d{4}-\d{2}-\d{2}$/.test(s)) date = s;
        else if (s === "weekly") date = addDaysClient(prev, 7);
        else {
          const m = /^(\d+)(d|w|mo|y)$/.exec(s);
          if (!m) continue;
          const n = Number(m[1]);
          if (m[2] === "d") date = addDaysClient(d, n);
          else if (m[2] === "w") date = addDaysClient(d, n * 7);
          else if (m[2] === "mo") date = addMonthsClient(d, n);
          else date = addMonthsClient(d, n * 12);
        }
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      out.push({ date, label: offsetLabelClient(spec) });
      prev = date;
    }
    return out.length ? out : null;
  }

  function isUnsafeNameTokenClient(tok) {
    const t = String(tok || "").trim();
    if (!t) return true;
    if (/[{}<>]/.test(t)) return true;
    if (/^example$/i.test(t)) return true;
    if (/^(first_?name|last_?name|name|null|undefined|unknown|none)$/i.test(t)) return true;
    if (/\d/.test(t)) return true;
    if (t.replace(/[^A-Za-z]/g, "").length < 2) return true;
    return !/[A-Za-z]/.test(t);
  }

  /** CRM-QA-v5-04: never display a raw ID / placeholder in "Check in with X?" / "Follow up with X?". */
  function safeReasonLineClient(line) {
    return String(line || "").replace(/\b(Check in|Follow up) with (.+?)\?/g, (all, verb, who) => {
      const w = String(who).trim();
      const first = w.split(/\s+/)[0] || "";
      if (w === "them" || (!isUnsafeNameTokenClient(first) && !/[{}]/.test(w) && !/^EXAMPLE\b/i.test(w))) return all;
      return verb + " with them?";
    }).replace(/[{}]/g, "");
  }

  function defaultCheckinsClient(kind, eventDate, missionaryType) {
    const d = eventDate || denverYmd(new Date());
    if (kind === "mission") {
      const hm = missionaryType === "sister" ? 18 : 24;
      return [
        { date: addMonthsClient(d, 1), label: "+1 mo" },
        { date: addMonthsClient(d, 3), label: "+3 mo" },
        { date: addMonthsClient(d, 12), label: "+12 mo" },
        { date: addMonthsClient(d, hm), label: "homecoming" }
      ];
    }
    if (kind === "baby") return [{ date: addDaysClient(d, 14), label: "+2 wk" }, { date: addMonthsClient(d, 3), label: "+3 mo" }, { date: addMonthsClient(d, 12), label: "1st bday" }];
    if (kind === "job") return [{ date: addMonthsClient(d, 1), label: "+1 mo" }, { date: addMonthsClient(d, 6), label: "+6 mo" }];
    if (kind === "move") return [{ date: addDaysClient(d, 14), label: "+2 wk" }, { date: addMonthsClient(d, 3), label: "+3 mo" }];
    if (kind === "illness") return [{ date: addDaysClient(d, 3), label: "+3 days" }, { date: addDaysClient(d, 14), label: "+2 wk" }];
    if (kind === "loss") return [{ date: addDaysClient(d, 7), label: "+1 wk" }, { date: addMonthsClient(d, 1), label: "+1 mo" }, { date: addMonthsClient(d, 12), label: "1-yr mark" }];
    if (kind === "wedding") return [{ date: addMonthsClient(d, 1), label: "+1 mo" }, { date: addMonthsClient(d, 12), label: "1st anniv" }];
    if (kind === "promise") return [{ date: addDaysClient(d, 3), label: "+3 days" }];
    return [{ date: addDaysClient(d, 7), label: "+1 wk" }];
  }

  function isBackendUnsupportedLifeError(err) {
    const msg = String((err && err.message) || err || "").toLowerCase();
    return msg.includes("unknown action") || msg.includes("not allowed to call life");
  }

  function openLifeEventSheet(contact, opts) {
    const o = opts || {};
    const existing = o.event || null;
    const note = o.note || null;
    const suggestion = o.suggestion || null;
    const startKind = existing ? existing.kind : (suggestion && suggestion.event_type ? suggestion.event_type : "mission");
    const startDate = existing ? existing.event_date : (suggestion && suggestion.event_date ? String(suggestion.event_date).slice(0, 10) : ((note && note.noted_on) ? String(note.noted_on).slice(0, 10) : denverYmd(new Date())));
    const startLabel = existing ? existing.label : (suggestion && suggestion.fact_text ? String(suggestion.fact_text).slice(0, 120) : ((note && note.note_text) ? String(note.note_text).slice(0, 120) : ""));
    let missionaryType = "elder";

    const suggestionCheckins = (!existing && suggestion) ? checkinsFromOffsetsClient(suggestion.checkin_offsets, startDate) : null;
    let checkins = existing && Array.isArray(existing.schedule) && existing.schedule.length
      ? existing.schedule.map((s) => ({ date: s.date, label: s.label || "" }))
      : (suggestionCheckins || defaultCheckinsClient(startKind, startDate, missionaryType));

    const notePreviewHtml = note
      ? '<div class="life-note-preview">' + esc(String(note.noted_on || "").slice(5).replace("-", "/") + ' · "' + String(note.note_text || "").slice(0, 110) + '"') + "</div>"
      : "";

    const bodyHtml =
      '<form id="life-event-form" class="sheet-actions" novalidate>' +
        '<div id="le-degraded-slot"></div>' +
        notePreviewHtml +
        '<div class="field">' +
          '<label for="le-kind">Type</label>' +
          '<select id="le-kind" name="kind">' +
            LIFE_EVENT_KINDS.map((k) => '<option value="' + esc(k.value) + '"' + (k.value === startKind ? " selected" : "") + ">" + esc(k.label) + "</option>").join("") +
          "</select>" +
        "</div>" +
        '<div class="field" id="le-mission-wrap"' + (startKind === "mission" ? "" : ' style="display:none"') + ">" +
          "<label>Mission length</label>" +
          '<div class="life-mission-toggle">' +
            '<label class="group-reason-pill is-selected"><input type="radio" name="missionary_type" value="elder" checked><span>Elder (+24 mo)</span></label>' +
            '<label class="group-reason-pill"><input type="radio" name="missionary_type" value="sister"><span>Sister (+18 mo)</span></label>' +
          "</div>" +
        "</div>" +
        '<div class="field">' +
          '<label for="le-label">Label</label>' +
          '<input type="text" id="le-label" name="label" maxlength="120" value="' + esc(startLabel) + '" placeholder="e.g. Josh mission to Brazil" required>' +
        "</div>" +
        '<div class="field">' +
          '<label for="le-date">Event date</label>' +
          '<input type="date" id="le-date" name="event_date" value="' + esc(startDate) + '" required>' +
        "</div>" +
        '<div id="le-gentle-note" class="group-degraded-banner"' + ((startKind === "illness" || startKind === "loss") ? "" : ' style="display:none"') + ">Gentle tone: no jokes or exclamation points. You review every draft.</div>" +
        '<div class="field">' +
          "<label>Check-ins</label>" +
          '<div id="le-promise-hint" class="field-hint"' + (startKind === "promise" ? "" : ' style="display:none"') + ">Starts in +3 days, then repeats weekly until Done or End.</div>" +
          '<div class="life-checkin-list" id="le-checkins-list"></div>' +
          '<button type="button" class="btn btn-secondary btn-full" id="le-add-checkin-btn" style="margin-top:8px">+ Add check-in</button>' +
        "</div>" +
        '<div class="error-banner" id="le-error" style="display:none"></div>' +
        '<button type="submit" class="btn btn-primary btn-full" id="le-submit-btn">' + (existing ? "Save changes" : "Save event") + "</button>" +
      "</form>";

    openSheetModal(existing ? "Edit life event" : "Follow up on this note", bodyHtml, (body) => {
      const form = body.querySelector("#life-event-form");
      const kindSel = body.querySelector("#le-kind");
      const missionWrap = body.querySelector("#le-mission-wrap");
      const gentleNote = body.querySelector("#le-gentle-note");
      const promiseHint = body.querySelector("#le-promise-hint");
      const labelInp = body.querySelector("#le-label");
      const dateInp = body.querySelector("#le-date");
      const listEl = body.querySelector("#le-checkins-list");
      const addBtn = body.querySelector("#le-add-checkin-btn");
      const degradedSlot = body.querySelector("#le-degraded-slot");
      const errBox = body.querySelector("#le-error");
      const submitBtn = body.querySelector("#le-submit-btn");

      function renderCheckins() {
        listEl.innerHTML = checkins.map((c, idx) =>
          '<div class="life-checkin-row">' +
            '<span class="life-checkin-num">' + (idx + 1) + "</span>" +
            '<input type="date" data-le-ci-date="' + idx + '" value="' + esc(c.date) + '" aria-label="Check-in ' + (idx + 1) + ' date">' +
            '<span class="life-checkin-tag">' + esc(c.label || "custom") + "</span>" +
            '<button type="button" class="life-checkin-remove" data-le-ci-rm="' + idx + '" aria-label="Remove check-in ' + (idx + 1) + '">✕</button>' +
          "</div>"
        ).join("");
        listEl.querySelectorAll("[data-le-ci-date]").forEach((inp) => {
          inp.addEventListener("change", () => {
            const idx = Number(inp.getAttribute("data-le-ci-date"));
            if (checkins[idx]) checkins[idx].date = inp.value;
          });
        });
        listEl.querySelectorAll("[data-le-ci-rm]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const idx = Number(btn.getAttribute("data-le-ci-rm"));
            if (checkins.length > 1) {
              checkins.splice(idx, 1);
              renderCheckins();
            }
          });
        });
      }

      function recomputeDefaults() {
        const k = kindSel.value;
        missionWrap.style.display = k === "mission" ? "" : "none";
        gentleNote.style.display = (k === "illness" || k === "loss") ? "" : "none";
        promiseHint.style.display = k === "promise" ? "" : "none";
        const nd = dateInp.value || denverYmd(new Date());
        const keepSuggestion = suggestionCheckins && suggestion && k === startKind;
        checkins = (keepSuggestion && checkinsFromOffsetsClient(suggestion.checkin_offsets, nd)) || defaultCheckinsClient(k, nd, missionaryType);
        renderCheckins();
      }

      kindSel.addEventListener("change", recomputeDefaults);
      dateInp.addEventListener("change", recomputeDefaults);
      form.querySelectorAll('input[name="missionary_type"]').forEach((r) => {
        r.addEventListener("change", () => {
          missionaryType = r.value;
          form.querySelectorAll("#le-mission-wrap .group-reason-pill").forEach((pill) => {
            const inp = pill.querySelector("input");
            pill.classList.toggle("is-selected", Boolean(inp && inp.checked));
          });
          recomputeDefaults();
        });
      });

      addBtn.addEventListener("click", () => {
        const lastDate = checkins.length ? checkins[checkins.length - 1].date : (dateInp.value || denverYmd(new Date()));
        checkins.push({ date: addMonthsClient(lastDate, 1), label: "custom" });
        renderCheckins();
      });

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        errBox.style.display = "none";
        degradedSlot.innerHTML = "";
        const lbl = labelInp.value.trim();
        if (!lbl) {
          errBox.textContent = "Please enter a label for this life event.";
          errBox.style.display = "block";
          return;
        }
        const k = kindSel.value;
        const offsetsPayload = k === "promise"
          ? [{ date: checkins[0] ? checkins[0].date : addDaysClient(dateInp.value, 3), label: "+3d" }, "weekly"]
          : checkins.filter((c) => c.date).map((c) => ({ date: c.date, label: c.label || undefined }));

        submitBtn.disabled = true;
        submitBtn.textContent = "Saving…";
        try {
          await runActionWithStatus(() => API.call("life.save", {
            event_id: existing ? existing.event_id : undefined,
            contact_id: contact.contact_id,
            kind: k,
            label: lbl,
            event_date: dateInp.value,
            missionary_type: missionaryType,
            checkin_offsets: offsetsPayload,
            source_note_id: note ? note.note_id : (existing ? existing.source_note_id : ""),
            suggestion_id: suggestion ? suggestion.suggestion_id : ""
          }));
          closeModal();
          showToast(existing ? "Life event updated ✓" : "Life event saved ✓");
          if (contact && contact.contact_id) openContactEditor(contact.contact_id);
          refreshToday(false);
        } catch (err) {
          if (isBackendUnsupportedLifeError(err)) {
            degradedSlot.innerHTML = '<div class="group-degraded-banner">Life events aren\'t enabled on the server yet. Once the Apps Script Phase B update is deployed, tap <strong>Refresh app</strong> in Settings.</div>';
          } else {
            errBox.textContent = err.message || "Could not save life event.";
            errBox.style.display = "block";
          }
          submitBtn.disabled = false;
          submitBtn.textContent = existing ? "Save changes" : "Save event";
        }
      });

      renderCheckins();
    });
  }

  /* ---------- v5 Phase A: Group Nudge Composer Sheet ---------- */
  function defaultGroupTemplateClient(reason, line) {
    const t = String(line || "").trim();
    if (reason === "game_win") {
      return t ? "Cougs!! {reason_text}. Were you watching, {first_name}?" : "What a win!! Were you watching, {first_name}?";
    }
    if (reason === "holiday") {
      return t ? "Happy {reason_text}, {first_name}! Hope you and the family are having a great one." : "Happy holidays, {first_name}! Hope you and the family are doing great.";
    }
    if (reason === "custom") {
      return t ? "Hey {first_name} — {reason_text}" : "Hey {first_name}, hope you are doing well!";
    }
    return t ? "Hey {first_name}, {reason_text} — how have things been lately?" : "Hey {first_name}, been thinking about you! How have things been lately?";
  }

  function isBackendUnsupportedGroupError(err) {
    const msg = String((err && err.message) || err || "").toLowerCase();
    return msg.includes("unknown action") || msg.includes("not allowed to call group");
  }

  function openGroupNudgeSheet(initialTag) {
    const allTags = (state.contacts.tags && state.contacts.tags.length)
      ? state.contacts.tags
      : (state.today.tags && state.today.tags.length ? state.today.tags : DEFAULT_TAGS);
    const startTag = initialTag || allTags[0] || "";
    const reasons = [
      { value: "game_win", label: "Game win" },
      { value: "holiday", label: "Holiday" },
      { value: "check_in", label: "Check-in" },
      { value: "custom", label: "Custom" }
    ];

    const bodyHtml =
      '<form id="group-nudge-form" class="sheet-actions" novalidate>' +
        '<div id="gn-degraded-slot"></div>' +
        '<div class="field">' +
          '<label for="gn-tag">Tag</label>' +
          '<select id="gn-tag" name="tag">' +
            allTags.map((t) => '<option value="' + esc(t) + '"' + (String(t).toLowerCase() === String(startTag).toLowerCase() ? " selected" : "") + ">" + esc(t) + "</option>").join("") +
          "</select>" +
        "</div>" +
        '<div class="field">' +
          "<label>Reason</label>" +
          '<div class="group-reason-grid" id="gn-reasons">' +
            reasons.map((r, idx) =>
              '<label class="group-reason-pill' + (idx === 0 ? " is-selected" : "") + '">' +
                '<input type="radio" name="reason" value="' + esc(r.value) + '"' + (idx === 0 ? " checked" : "") + ">" +
                "<span>" + esc(r.label) + "</span>" +
              "</label>"
            ).join("") +
          "</div>" +
        "</div>" +
        '<div class="field">' +
          '<label for="gn-line">Line (optional)</label>' +
          '<input type="text" id="gn-line" name="reason_text" maxlength="160" placeholder="e.g. 28-24 over Utah" autocomplete="off">' +
        "</div>" +
        '<div class="field">' +
          '<label for="gn-template">Message</label>' +
          '<textarea id="gn-template" name="template_text" rows="3" placeholder="Use {first_name} and {reason_text}">' + esc(defaultGroupTemplateClient("game_win", "")) + "</textarea>" +
        "</div>" +
        '<div id="gn-members-slot" class="field">' +
          '<p class="field-hint">Loading matching contacts…</p>' +
        "</div>" +
        '<div id="gn-skipped-slot"></div>' +
        '<div id="gn-more-slot"></div>' +
        '<p class="campaign-safety-note">Drafts only. You tap Send on each.</p>' +
        '<div class="error-banner" id="gn-error" style="display:none"></div>' +
        '<button type="submit" class="btn btn-primary btn-full" id="gn-submit-btn" disabled>Queue drafts</button>' +
      "</form>";

    openSheetModal("Group nudge", bodyHtml, (body) => {
      const form = body.querySelector("#group-nudge-form");
      const tagSel = body.querySelector("#gn-tag");
      const lineInp = body.querySelector("#gn-line");
      const tplInp = body.querySelector("#gn-template");
      const membersSlot = body.querySelector("#gn-members-slot");
      const skippedSlot = body.querySelector("#gn-skipped-slot");
      const moreSlot = body.querySelector("#gn-more-slot");
      const degradedSlot = body.querySelector("#gn-degraded-slot");
      const errBox = body.querySelector("#gn-error");
      const submitBtn = body.querySelector("#gn-submit-btn");

      let tplManual = false;
      let offset = 0;
      let lastPreview = null;
      let excludedIds = new Set();
      let includedIds = new Set();
      let previewTimer = null;
      let backendUnsupported = false;

      function currentReason() {
        const checked = form.querySelector('input[name="reason"]:checked');
        return checked ? checked.value : "game_win";
      }

      function selectedCount() {
        if (!lastPreview) return 0;
        let count = 0;
        (lastPreview.members || []).forEach((m) => {
          if (!excludedIds.has(m.contact_id)) count++;
        });
        (lastPreview.skipped || []).forEach((s) => {
          if (s.can_add_back && includedIds.has(s.contact_id)) count++;
        });
        return count;
      }

      function updateSubmitLabel() {
        const n = selectedCount();
        submitBtn.disabled = backendUnsupported || n === 0;
        submitBtn.textContent = n > 0 ? ("Queue " + n + (n === 1 ? " draft" : " drafts")) : "Queue drafts";
      }

      function renderPreviewLists() {
        if (!lastPreview) return;
        const members = lastPreview.members || [];
        const skipped = lastPreview.skipped || [];
        const n = selectedCount();

        if (members.length === 0 && includedIds.size === 0) {
          membersSlot.innerHTML = '<label>Will draft (0)</label><p class="field-hint">No eligible contacts ready right now. Check Skipped below to add someone back.</p>';
        } else {
          const addedBackRows = skipped
            .filter((s) => s.can_add_back && includedIds.has(s.contact_id))
            .map((s) =>
              '<label class="group-member-check-row">' +
                '<span class="group-member-check-left">' +
                  '<input type="checkbox" data-gn-added="' + esc(s.contact_id) + '" checked>' +
                  '<span class="group-member-check-name">' + esc(s.name) + "</span>" +
                "</span>" +
                '<span class="group-member-check-meta">added back · ' + esc(s.channel || "") + "</span>" +
              "</label>"
            );
          const memberRows = members.map((m) => {
            const checked = !excludedIds.has(m.contact_id);
            const meta = (m.days_since != null ? ("last touch " + m.days_since + "d") : "no touch yet") + (m.channel === "Gmail" ? " · Gmail" : "");
            return (
              '<label class="group-member-check-row">' +
                '<span class="group-member-check-left">' +
                  '<input type="checkbox" data-gn-member="' + esc(m.contact_id) + '"' + (checked ? " checked" : "") + ">" +
                  '<span class="group-member-check-name">' + esc(m.name) + "</span>" +
                "</span>" +
                '<span class="group-member-check-meta">' + esc(meta) + "</span>" +
              "</label>"
            );
          });
          membersSlot.innerHTML =
            '<label>Will draft (' + n + ")</label>" +
            '<div class="group-member-check-list">' + memberRows.join("") + addedBackRows.join("") + "</div>";
        }

        const remainingSkipped = skipped.filter((s) => !includedIds.has(s.contact_id));
        if (remainingSkipped.length > 0) {
          skippedSlot.innerHTML =
            '<details class="group-skipped-details">' +
              "<summary>Skipped (" + remainingSkipped.length + ")</summary>" +
              '<div class="group-skipped-list">' +
                remainingSkipped.map((s) =>
                  '<div class="group-skipped-row">' +
                    '<div class="group-skipped-info">' +
                      '<span class="group-skipped-name">' + esc(s.name) + "</span>" +
                      '<span class="group-skipped-reason">' + esc(s.reason_label || s.reason) + "</span>" +
                    "</div>" +
                    (s.can_add_back
                      ? '<button type="button" class="btn btn-secondary group-add-back-btn" data-gn-add-back="' + esc(s.contact_id) + '">Add</button>'
                      : '<span class="group-skipped-reason">Unavailable</span>') +
                  "</div>"
                ).join("") +
              "</div>" +
            "</details>";
        } else {
          skippedSlot.innerHTML = "";
        }

        if (lastPreview.more_count > 0) {
          moreSlot.innerHTML = '<button type="button" class="btn btn-secondary btn-full" id="gn-show-more-btn">Show more (' + esc(lastPreview.more_count) + ")</button>";
          const moreBtn = moreSlot.querySelector("#gn-show-more-btn");
          if (moreBtn) {
            moreBtn.addEventListener("click", () => {
              offset += 15;
              loadPreview();
            });
          }
        } else {
          moreSlot.innerHTML = "";
        }

        membersSlot.querySelectorAll("[data-gn-member]").forEach((cb) => {
          cb.addEventListener("change", () => {
            const cid = cb.getAttribute("data-gn-member");
            if (cb.checked) excludedIds.delete(cid);
            else excludedIds.add(cid);
            updateSubmitLabel();
          });
        });
        membersSlot.querySelectorAll("[data-gn-added]").forEach((cb) => {
          cb.addEventListener("change", () => {
            const cid = cb.getAttribute("data-gn-added");
            if (!cb.checked) {
              includedIds.delete(cid);
              renderPreviewLists();
            }
          });
        });
        skippedSlot.querySelectorAll("[data-gn-add-back]").forEach((btn) => {
          btn.addEventListener("click", () => {
            const cid = btn.getAttribute("data-gn-add-back");
            if (cid) {
              includedIds.add(cid);
              renderPreviewLists();
            }
          });
        });

        updateSubmitLabel();
      }

      async function loadPreview() {
        errBox.style.display = "none";
        degradedSlot.innerHTML = "";
        try {
          const res = await API.call("group.preview", {
            tag: tagSel.value,
            reason: currentReason(),
            reason_text: lineInp.value.trim(),
            template_text: tplInp.value.trim(),
            offset: offset
          }, { readOnly: true });
          backendUnsupported = false;
          lastPreview = res;
          renderPreviewLists();
        } catch (err) {
          if (isBackendUnsupportedGroupError(err)) {
            backendUnsupported = true;
            lastPreview = null;
            membersSlot.innerHTML = "";
            skippedSlot.innerHTML = "";
            moreSlot.innerHTML = "";
            degradedSlot.innerHTML = '<div class="group-degraded-banner">Group nudges aren\'t enabled on the server yet. Once the Apps Script v5 update is deployed, tap <strong>Refresh app</strong> in Settings.</div>';
            updateSubmitLabel();
          } else {
            errBox.textContent = err.message || "Could not preview group nudge.";
            errBox.style.display = "block";
            submitBtn.disabled = true;
          }
        }
      }

      function schedulePreview() {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(loadPreview, 180);
      }

      tagSel.addEventListener("change", () => {
        offset = 0;
        excludedIds = new Set();
        includedIds = new Set();
        loadPreview();
      });

      form.querySelectorAll('input[name="reason"]').forEach((radio) => {
        radio.addEventListener("change", () => {
          form.querySelectorAll(".group-reason-pill").forEach((pill) => {
            const inp = pill.querySelector("input");
            pill.classList.toggle("is-selected", Boolean(inp && inp.checked));
          });
          if (!tplManual) {
            tplInp.value = defaultGroupTemplateClient(currentReason(), lineInp.value.trim());
          }
          schedulePreview();
        });
      });

      lineInp.addEventListener("input", () => {
        if (!tplManual) {
          tplInp.value = defaultGroupTemplateClient(currentReason(), lineInp.value.trim());
        }
        schedulePreview();
      });

      tplInp.addEventListener("input", () => {
        tplManual = true;
        schedulePreview();
      });

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (backendUnsupported) return;
        errBox.style.display = "none";
        submitBtn.disabled = true;
        submitBtn.textContent = "Queuing…";
        try {
          const res = await runActionWithStatus(() => API.call("group.queue", {
            tag: tagSel.value,
            reason: currentReason(),
            reason_text: lineInp.value.trim(),
            template_text: tplInp.value.trim(),
            offset: offset,
            include_ids: Array.from(includedIds),
            exclude_ids: Array.from(excludedIds)
          }));
          closeModal();
          const n = Number((res && res.queued_count) || 0);
          if (res && res.nudge_id) {
            state.expandedGroupNudges[res.nudge_id] = true;
          }
          state.tab = "today";
          state.today.tag = "";
          showToast("Queued " + n + (n === 1 ? " group draft ✓" : " group drafts ✓"));
          await refreshToday(false);
        } catch (err) {
          errBox.textContent = err.message || "Could not queue group nudge.";
          errBox.style.display = "block";
          updateSubmitLabel();
        }
      });

      loadPreview();
    });
  }

  function openCampaignSheet() {
    let selectedOccasion = "new_years";
    let lastPreview = null;

    const html =
      '<form id="campaign-form" class="sheet-actions" novalidate>' +
        '<div id="camp-error" class="error-banner" style="display:none" role="alert"></div>' +
        '<div class="field"><label>Occasion</label>' +
          '<div class="occasion-grid" role="group" aria-label="Campaign occasion">' +
            CAMPAIGN_OCCASIONS.map((o) =>
              '<button type="button" class="occasion-pill' + (o.key === selectedOccasion ? " is-active" : "") + '" data-occasion="' + esc(o.key) + '">' + esc(o.label) + "</button>"
            ).join("") +
          "</div>" +
        "</div>" +
        '<div class="field"><label>Target tiers</label>' +
          '<div class="tier-pick-grid">' +
            TIERS.map((t, idx) =>
              '<label class="checkbox-label"><input type="checkbox" name="camp_tier" value="' + esc(t.value) + '"' + (idx < 2 ? " checked" : "") + '><span>' + esc(t.short) + "</span></label>"
            ).join("") +
          "</div>" +
        "</div>" +
        '<div class="field"><label for="camp-tags">Tag / keyword filter (optional)</label>' +
          '<input id="camp-tags" type="text" placeholder="e.g. work, church, family">' +
        "</div>" +
        '<div class="field"><label for="camp-msg">Message template (supports {first_name})</label>' +
          '<textarea id="camp-msg">' + esc(CAMPAIGN_OCCASIONS[0].defaultMsg) + "</textarea>" +
        "</div>" +
        '<div class="campaign-preview-box" id="camp-preview-box">' +
          '<div class="campaign-preview-count" id="camp-preview-count">Calculating matches…</div>' +
          '<div class="field-hint" id="camp-preview-names" style="margin:0"></div>' +
          '<div class="campaign-preview-sample" id="camp-preview-sample"></div>' +
        "</div>" +
        '<button type="submit" class="btn btn-primary btn-full" id="camp-queue-btn">Queue Drafts</button>' +
        '<p class="campaign-safety-note">Drafts only — nothing sends automatically. Manual edits &amp; sent items are never overwritten.</p>' +
      "</form>";

    openSheetModal("New Campaign", html, (body) => {
      const form = body.querySelector("#campaign-form");
      const errBox = body.querySelector("#camp-error");
      const msgEl = body.querySelector("#camp-msg");
      const tagsEl = body.querySelector("#camp-tags");
      const countEl = body.querySelector("#camp-preview-count");
      const namesEl = body.querySelector("#camp-preview-names");
      const sampleEl = body.querySelector("#camp-preview-sample");
      const queueBtn = body.querySelector("#camp-queue-btn");

      function getPayload() {
        const tiers = Array.from(body.querySelectorAll('input[name="camp_tier"]:checked')).map((el) => el.value);
        const tags = tagsEl.value.split(",").map((s) => s.trim()).filter(Boolean);
        return {
          occasion: selectedOccasion,
          tiers: tiers,
          tags: tags,
          custom_message: msgEl.value.trim()
        };
      }

      let previewTimer = null;
      async function refreshPreview() {
        errBox.style.display = "none";
        const payload = getPayload();
        if (selectedOccasion === "custom" && !payload.custom_message) {
          countEl.textContent = "Enter a custom message to preview";
          namesEl.textContent = "";
          sampleEl.textContent = "";
          queueBtn.disabled = true;
          return;
        }
        try {
          const res = await API.call("campaign.preview", payload, { readOnly: true });
          lastPreview = res;
          const willQ = Number(res.will_queue_count || 0);
          const matchC = Number(res.match_count || 0);
          const skipped = Number(res.already_queued_count || 0) + Number(res.manual_protected_count || 0);
          countEl.textContent = matchC + (matchC === 1 ? " contact matches" : " contacts match") + " · " + willQ + " to queue" + (skipped > 0 ? (" (" + skipped + " skipped/protected)") : "");
          namesEl.textContent = (res.preview_names && res.preview_names.length > 0)
            ? "Preview: " + res.preview_names.join(", ") + (matchC > res.preview_names.length ? "…" : "")
            : "No matching active contacts.";
          sampleEl.textContent = res.sample_draft ? ("Sample: " + res.sample_draft) : "";
          queueBtn.disabled = willQ === 0;
          queueBtn.textContent = willQ > 0 ? ("Queue " + willQ + (willQ === 1 ? " Draft" : " Drafts")) : "No new drafts to queue";
        } catch (err) {
          countEl.textContent = "Preview unavailable";
          errBox.textContent = err.message || "Could not preview campaign.";
          errBox.style.display = "block";
        }
      }

      body.querySelectorAll("[data-occasion]").forEach((btn) => {
        btn.addEventListener("click", () => {
          selectedOccasion = btn.getAttribute("data-occasion");
          body.querySelectorAll("[data-occasion]").forEach((b) => b.classList.toggle("is-active", b === btn));
          const found = CAMPAIGN_OCCASIONS.find((o) => o.key === selectedOccasion);
          if (found) msgEl.value = found.defaultMsg;
          refreshPreview();
        });
      });

      body.querySelectorAll('input[name="camp_tier"]').forEach((cb) => {
        cb.addEventListener("change", refreshPreview);
      });
      tagsEl.addEventListener("input", () => {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(refreshPreview, 200);
      });
      msgEl.addEventListener("input", () => {
        clearTimeout(previewTimer);
        previewTimer = setTimeout(refreshPreview, 200);
      });

      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        errBox.style.display = "none";
        const payload = getPayload();
        queueBtn.disabled = true;
        queueBtn.textContent = "Queueing drafts…";
        try {
          const res = await runActionWithStatus(() => API.call("campaign.queue", payload));
          closeModal();
          const n = Number(res && res.queued || 0);
          showToast("Queued " + n + (n === 1 ? " campaign draft ✓" : " campaign drafts ✓"));
          state.tab = "today";
          await refreshToday(true);
        } catch (err) {
          queueBtn.disabled = false;
          queueBtn.textContent = "Queue Drafts";
          errBox.textContent = err.message || "Could not queue campaign.";
          errBox.style.display = "block";
        }
      });

      refreshPreview();
    });
  }

  /* ---------- Event Binding ---------- */
  function bindEvents() {
    // Bottom nav
    appEl.querySelectorAll("[data-nav]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const next = btn.getAttribute("data-nav");
        if (!next || next === state.tab) return;
        state.tab = next;
        state.editingQueueId = null;
        render();
        if (next === "today") refreshToday(false);
        if (next === "contacts" && !state.contacts.loaded) refreshContacts();
        if (next === "log" && !state.contacts.loaded) refreshContacts();
        if (next === "settings") refreshSettings();
      });
    });

    // Save pill retry
    const retryBtn = document.getElementById("save-retry-btn");
    if (retryBtn && state.savePill.retryFn) {
      retryBtn.addEventListener("click", () => state.savePill.retryFn());
    }

    // Header actions
    const refreshBtn = document.getElementById("refresh-today-btn");
    if (refreshBtn) refreshBtn.addEventListener("click", () => refreshToday(true));

    const addContactBtn = document.getElementById("add-contact-btn");
    if (addContactBtn) addContactBtn.addEventListener("click", () => openContactEditor(null));

    const importContactsTabBtn = document.getElementById("import-contacts-tab-btn");
    if (importContactsTabBtn) importContactsTabBtn.addEventListener("click", () => openImportSheet());

    const openCampaignBtn = document.getElementById("open-campaign-btn");
    if (openCampaignBtn) openCampaignBtn.addEventListener("click", () => openCampaignSheet());

    const queueDatesBtn = document.getElementById("queue-today-dates-btn");
    if (queueDatesBtn) {
      queueDatesBtn.addEventListener("click", async () => {
        queueDatesBtn.disabled = true;
        try {
          const res = await runActionWithStatus(() => API.call("dates.queue_today", {}));
          const added = Number((res && res.queued_birthdays) || 0) + Number((res && res.queued_anniversaries) || 0);
          showToast(added > 0 ? ("Queued " + added + " date draft(s) ✓") : "Today's date drafts already queued");
          await refreshToday(true);
        } finally {
          queueDatesBtn.disabled = false;
        }
      });
    }

    // Today empty build queue
    const emptyBuildBtn = document.getElementById("empty-build-queue-btn");
    if (emptyBuildBtn) {
      emptyBuildBtn.addEventListener("click", async () => {
        emptyBuildBtn.disabled = true;
        try {
          await runActionWithStatus(() => API.call("queue.build", {}));
          await refreshToday(true);
          showToast("Queue refreshed");
        } catch (_) {
          emptyBuildBtn.disabled = false;
        }
      });
    }

    // Today card delegated actions
    appEl.querySelectorAll("[data-action]").forEach((el) => {
      el.addEventListener("click", async () => {
        const act = el.getAttribute("data-action");
        const qid = el.getAttribute("data-qid");
        const cid = el.getAttribute("data-cid");
        const name = el.getAttribute("data-name");

        if (act === "toggle-context") {
          toggleRecentContext(el);
        } else if (act === "toggle-note") {
          const key = el.getAttribute("data-note-key") || "";
          state.expandedNotes[key] = !state.expandedNotes[key];
          render();
        } else if (act === "reset-draft") {
          await handleResetDraft(qid);
        } else if (act === "open-imessage") {
          const ok = handleOpenImessage(qid, el);
          if (!ok && el && el.tagName === "A") el.removeAttribute("href");
        } else if (act === "open-gmail") {
          handleOpenGmailDraft(qid);
        } else if (act === "mark-sent") {
          handleQueueResolution("queue.mark_sent", { queue_id: qid }, "Marked sent ✓", true);
        } else if (act === "not-sent") {
          const item = findTodayItem(qid);
          if (item) {
            item.status = "pending";
            render();
          }
        } else if (act === "log-call") {
          handleQuickTouch(cid, name, "call", "");
        } else if (act === "log-inperson") {
          handleQuickTouch(cid, name, "in_person", "");
        } else if (act === "snooze-1w") {
          handleQueueResolution("queue.snooze", { queue_id: qid, period: "1w" }, "Snoozed 1 week", true);
        } else if (act === "snooze-1m") {
          handleQueueResolution("queue.snooze", { queue_id: qid, period: "1m" }, "Snoozed 1 month", true);
        } else if (act === "toggle-inline-tier") {
          state.inlineTierQueueId = state.inlineTierQueueId === qid ? null : qid;
          render();
        } else if (act === "more-menu") {
          openMoreMenu(qid);
        } else if (act === "group-skip") {
          handleQueueResolution("group.update_member", { queue_id: qid, member_action: "skip" }, "Skipped", true);
        } else if (act === "group-remove") {
          handleQueueResolution("group.update_member", { queue_id: qid, member_action: "remove" }, "Removed from nudge", true);
        } else if (act === "life-done") {
          const evId = el.getAttribute("data-event-id") || "";
          handleQueueResolution("life.done", { queue_id: qid, event_id: evId }, "Check-in done ✓", true);
        } else if (act === "life-snooze-1w") {
          handleQueueResolution("life.snooze", { queue_id: qid, period: "1w" }, "Snoozed 1 week", true);
        } else if (act === "life-snooze-1m") {
          handleQueueResolution("life.snooze", { queue_id: qid, period: "1m" }, "Snoozed 1 month", true);
        } else if (act === "life-sug-accept") {
          const sid = el.getAttribute("data-sid") || "";
          const sug = (state.today.pending_life_suggestions || []).find((x) => x.suggestion_id === sid);
          if (sug) {
            openLifeEventSheet({ contact_id: sug.contact_id, name: sug.contact_name || sug.contact_id }, { suggestion: sug });
          }
        } else if (act === "life-sug-dismiss") {
          const sid = el.getAttribute("data-sid") || "";
          el.disabled = true;
          runActionWithStatus(() => API.call("suggestion.dismiss", { suggestion_id: sid }))
            .then(() => {
              state.today.pending_life_suggestions = (state.today.pending_life_suggestions || []).filter((x) => x.suggestion_id !== sid);
              showToast("Suggestion dismissed");
              render();
            })
            .catch((err) => {
              el.disabled = false;
              showToast((err && err.message) || "Could not dismiss suggestion");
            });
        } else if (act === "life-end") {
          const evId = el.getAttribute("data-event-id") || "";
          handleQueueResolution("life.end", { queue_id: qid, event_id: evId }, "Life event ended", true);
        } else if (act === "group-close") {
          const nid = el.getAttribute("data-nudge-id");
          if (nid) {
            try {
              await runActionWithStatus(() => API.call("group.close", { nudge_id: nid }));
              state.today.items = state.today.items.filter((i) => i.nudge_id !== nid);
              delete state.expandedGroupNudges[nid];
              render();
              showToast("Closed group nudge");
              refreshToday(false);
            } catch (_) {}
          }
        }
      });
    });

    // v3 Quick Note forms (on Today cards and Contact cards)
    appEl.querySelectorAll("[data-quick-note-cid]").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const cid = form.getAttribute("data-quick-note-cid");
        const inp = form.querySelector('input[name="note"]');
        const btn = form.querySelector('button[type="submit"]');
        const noteText = inp ? inp.value.trim() : "";
        if (!noteText) return;
        if (btn) btn.disabled = true;
        try {
          const res = await runActionWithStatus(() => API.call("contact.note", { contact_id: cid, note: noteText }));
          if (inp) inp.value = "";
          if (res && res.context_note) {
            state.today.items.forEach((it) => { if (it.contact_id === cid) it.context_note = res.context_note; });
            state.contacts.list.forEach((c) => { if (c.contact_id === cid) c.context_note = res.context_note; });
          }
          state.openNoteContactId = null;
          render();
          showToast("Note saved ✓");
        } catch (_) {
          if (btn) btn.disabled = false;
        }
      });
    });

    // v3 Inline Tier & Cadence editor on Today cards
    appEl.querySelectorAll("[data-inline-tier-form]").forEach((form) => {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const cid = form.getAttribute("data-inline-tier-form");
        const tierVal = form.querySelector('select[name="tier"]').value;
        const cadVal = form.querySelector('input[name="cadence"]').value.trim();
        await runActionWithStatus(() => API.call("contact.update", {
          contact_id: cid,
          tier: tierVal,
          cadence_days_override: cadVal
        }));
        state.today.items.forEach((it) => {
          if (it.contact_id === cid) {
            it.tier = tierVal;
            it.cadence_days_override = cadVal;
            if (cadVal) it.cadence_days = Number(cadVal);
          }
        });
        state.inlineTierQueueId = null;
        render();
        showToast("Tier & cadence updated ✓");
      });
    });

    // v3 Inline Tier select on Contact cards
    appEl.querySelectorAll("[data-inline-tier-cid]").forEach((sel) => {
      sel.addEventListener("change", async () => {
        const cid = sel.getAttribute("data-inline-tier-cid");
        const tierVal = sel.value;
        await runActionWithStatus(() => API.call("contact.update", { contact_id: cid, tier: tierVal }));
        state.contacts.list.forEach((c) => { if (c.contact_id === cid) c.tier = tierVal; });
        showToast("Tier updated ✓");
      });
    });

    // v3 1-tap Contact Snooze on Contact cards
    appEl.querySelectorAll("[data-contact-snooze-cid]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const cid = btn.getAttribute("data-contact-snooze-cid");
        const period = btn.getAttribute("data-period") || "1w";
        btn.disabled = true;
        try {
          await runActionWithStatus(() => API.call("contact.snooze", { contact_id: cid, period: period }));
          showToast("Snoozed 1 week ✓");
          refreshToday(false);
        } finally {
          btn.disabled = false;
        }
      });
    });

    // v3 Toggle Quick Note input on Contact cards
    appEl.querySelectorAll("[data-toggle-contact-note]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const cid = btn.getAttribute("data-toggle-contact-note");
        state.openNoteContactId = state.openNoteContactId === cid ? null : cid;
        render();
        if (state.openNoteContactId) {
          const inp = appEl.querySelector('form[data-quick-note-cid="' + cid + '"] input[name="note"]');
          if (inp) inp.focus();
        }
      });
    });

    // Contacts tab events
    const searchInput = document.getElementById("contacts-search-input");
    if (searchInput) {
      let timer = null;
      searchInput.addEventListener("input", () => {
        state.contacts.q = searchInput.value;
        clearTimeout(timer);
        timer = setTimeout(() => refreshContacts(), 250);
      });
    }
    appEl.querySelectorAll("[data-tier]").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.contacts.tier = chip.getAttribute("data-tier") || "";
        refreshContacts();
      });
    });
    appEl.querySelectorAll("[data-contact-tag]").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.contacts.tag = chip.getAttribute("data-contact-tag") || "";
        refreshContacts();
      });
    });
    appEl.querySelectorAll("[data-today-tag]").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.today.tag = chip.getAttribute("data-today-tag") || "";
        render();
      });
    });
    appEl.querySelectorAll("[data-open-group-nudge]").forEach((btn) => {
      btn.addEventListener("click", () => {
        openGroupNudgeSheet(btn.getAttribute("data-open-group-nudge") || "");
      });
    });
    appEl.querySelectorAll("[data-toggle-group-nudge]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const nid = btn.getAttribute("data-toggle-group-nudge");
        if (nid) {
          state.expandedGroupNudges[nid] = !state.expandedGroupNudges[nid];
          render();
        }
      });
    });
    const mutedBox = document.getElementById("show-muted-checkbox");
    if (mutedBox) {
      mutedBox.addEventListener("change", () => {
        state.contacts.includeMuted = mutedBox.checked;
        refreshContacts();
      });
    }
    appEl.querySelectorAll("[data-open-contact]").forEach((row) => {
      row.addEventListener("click", () => openContactEditor(row.getAttribute("data-open-contact")));
    });

    // Quick Log tab events
    const logSearch = document.getElementById("log-search-input");
    if (logSearch) {
      logSearch.addEventListener("input", () => {
        state.quickLog.q = logSearch.value;
        render();
        const again = document.getElementById("log-search-input");
        if (again) {
          again.focus();
          again.setSelectionRange(again.value.length, again.value.length);
        }
      });
    }
    const logNote = document.getElementById("log-note-input");
    if (logNote) {
      logNote.addEventListener("input", () => { state.quickLog.note = logNote.value; });
    }
    appEl.querySelectorAll("[data-pick-log-cid]").forEach((el) => {
      el.addEventListener("click", () => {
        state.quickLog.selected = {
          contact_id: el.getAttribute("data-pick-log-cid"),
          name: el.getAttribute("data-pick-log-name")
        };
        render();
      });
    });
    const clearPickBtn = document.getElementById("clear-log-pick-btn");
    if (clearPickBtn) {
      clearPickBtn.addEventListener("click", () => {
        state.quickLog.selected = null;
        render();
      });
    }
    const qlCall = document.getElementById("quick-log-call-btn");
    if (qlCall) {
      qlCall.addEventListener("click", async () => {
        if (!state.quickLog.selected) return;
        state.quickLog.busy = true;
        render();
        try {
          await handleQuickTouch(state.quickLog.selected.contact_id, state.quickLog.selected.name, "call", state.quickLog.note.trim());
          state.quickLog.note = "";
        } finally {
          state.quickLog.busy = false;
          render();
        }
      });
    }
    const qlInPerson = document.getElementById("quick-log-inperson-btn");
    if (qlInPerson) {
      qlInPerson.addEventListener("click", async () => {
        if (!state.quickLog.selected) return;
        state.quickLog.busy = true;
        render();
        try {
          await handleQuickTouch(state.quickLog.selected.contact_id, state.quickLog.selected.name, "in_person", state.quickLog.note.trim());
          state.quickLog.note = "";
        } finally {
          state.quickLog.busy = false;
          render();
        }
      });
    }

    bindInlineDraftEditors();

    const refreshAppBtn = document.getElementById("refresh-app-btn");
    if (refreshAppBtn) {
      refreshAppBtn.addEventListener("click", () => refreshApp(refreshAppBtn));
    }

    // Settings tab events
    const settingsForm = document.getElementById("settings-form");
    if (settingsForm) {
      settingsForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        state.settings.saving = true;
        render();
        try {
          const updates = {
            cadence_inner_circle: document.getElementById("cfg-inner").value,
            cadence_close: document.getElementById("cfg-close").value,
            cadence_professional: document.getElementById("cfg-pro").value,
            birthday_headsup_days: document.getElementById("cfg-bday").value,
            calendar_match_enabled: document.getElementById("cfg-cal-match").checked ? "TRUE" : "FALSE"
          };
          await runActionWithStatus(() => API.call("config.set", { updates: updates }));
          Object.assign(state.settings.config, updates);
          showToast("Settings saved");
        } finally {
          state.settings.saving = false;
          render();
        }
      });
    }

    const runGoogleBtn = document.getElementById("run-google-sync-btn");
    if (runGoogleBtn) {
      runGoogleBtn.addEventListener("click", async () => {
        state.settings.syncBusy = true;
        render();
        try {
          await runActionWithStatus(() => API.call("sync.run_google", {}));
          showToast("Gmail & Calendar synced");
          await refreshSettings();
          refreshToday(false);
        } finally {
          state.settings.syncBusy = false;
          render();
        }
      });
    }

    const runQueueBtn = document.getElementById("run-queue-build-btn");
    if (runQueueBtn) {
      runQueueBtn.addEventListener("click", async () => {
        state.settings.syncBusy = true;
        render();
        try {
          await runActionWithStatus(() => API.call("queue.build", {}));
          showToast("Today queue rebuilt");
          refreshToday(false);
        } finally {
          state.settings.syncBusy = false;
          render();
        }
      });
    }

    appEl.querySelectorAll("[data-revoke-device]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const devId = btn.getAttribute("data-revoke-device");
        if (!window.confirm("Revoke this device session?")) return;
        await runActionWithStatus(() => API.call("auth.revoke", { device_id: devId }));
        const cur = API.getSession();
        if (cur && cur.device_id === devId) {
          API.clearAllLocalData();
          render();
        } else {
          refreshSettings();
        }
      });
    });

    const signOutBtn = document.getElementById("sign-out-btn");
    if (signOutBtn) {
      signOutBtn.addEventListener("click", async () => {
        const cur = API.getSession();
        if (cur && cur.device_id) {
          API.call("auth.revoke", { device_id: cur.device_id }).catch(() => {});
        }
        API.clearAllLocalData();
        state.today = { items: [], summary: {}, loading: false, loaded: false, error: "" };
        state.contacts = { list: [], loading: false, loaded: false, error: "", q: "", tier: "", includeMuted: false };
        state.authError = "";
        render();
      });
    }
  }

  if (typeof window !== "undefined") {
    window.__crmBuildSmsHref = buildSmsHref;
    window.__crmNormalizeSmsPhone = normalizeSmsPhone;
  }

  /* ---------- Boot ---------- */
  async function refreshApp(btn) {
    if (btn) {
      btn.disabled = true;
      btn.textContent = "Refreshing…";
    }
    try {
      if ("serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if (window.caches && caches.keys) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch (_) {
    }
    window.location.reload();
  }

  if ("serviceWorker" in navigator) {
    // Reload once when a new service worker takes control, so an installed iPhone
    // Home Screen PWA never stays stuck on an old cached build.
    let reloading = false;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").then((reg) => {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") reg.update().catch(() => {});
        });
      }).catch(() => {});
    });
  }

  if (API.getSession()) {
    onSignedIn();
  } else {
    renderAuthScreen();
  }
})();
