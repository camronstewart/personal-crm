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

  function getSession() {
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
