// Minimal in-memory Google Apps Script mock for Node.js golden & unit tests
const crypto = require('crypto');

class MockRange {
  constructor(sheet, r, c, nr, nc) {
    this.sheet = sheet;
    this.r = r; this.c = c; this.nr = nr; this.nc = nc;
  }
  getSheet() { return this.sheet; }
  getRow() { return this.r; }
  getColumn() { return this.c; }
  getNumRows() { return this.nr; }
  getNumColumns() { return this.nc; }
  getValue() { return this.sheet._get(this.r, this.c); }
  setValue(v) { this.sheet._set(this.r, this.c, v); return this; }
  getValues() {
    const out = [];
    for (let i = 0; i < this.nr; i++) {
      const row = [];
      for (let j = 0; j < this.nc; j++) row.push(this.sheet._get(this.r + i, this.c + j));
      out.push(row);
    }
    return out;
  }
  setValues(vals) {
    for (let i = 0; i < vals.length; i++) {
      for (let j = 0; j < vals[i].length; j++) {
        this.sheet._set(this.r + i, this.c + j, vals[i][j]);
      }
    }
    return this;
  }
  clearContent() {
    for (let i = 0; i < this.nr; i++) {
      for (let j = 0; j < this.nc; j++) this.sheet._set(this.r + i, this.c + j, '');
    }
    return this;
  }
}

class MockSheet {
  constructor(name) {
    this.name = name;
    this.grid = [];
    this.maxRows = 1000;
  }
  getName() { return this.name; }
  _get(r, c) {
    const row = this.grid[r - 1];
    if (!row) return '';
    return row[c - 1] === undefined ? '' : row[c - 1];
  }
  _set(r, c, v) {
    while (this.grid.length < r) this.grid.push([]);
    const row = this.grid[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = v;
  }
  getLastRow() {
    for (let r = this.grid.length; r >= 1; r--) {
      const row = this.grid[r - 1] || [];
      if (row.some(v => v !== '' && v !== null && v !== undefined)) return r;
    }
    return 0;
  }
  getLastColumn() {
    let m = 0;
    for (const row of this.grid) if (row && row.length > m) m = row.length;
    return m;
  }
  getMaxRows() { return Math.max(this.maxRows, this.grid.length); }
  getMaxColumns() {
    let m = 0;
    for (const row of this.grid) if (row && row.length > m) m = row.length;
    return Math.max(m, 26);
  }
  insertRowsAfter(pos, count) { this.maxRows = Math.max(this.maxRows, pos + count); }
  insertColumnsAfter(pos, count) { this.maxCols = Math.max(this.getMaxColumns(), pos + count); }
  setFrozenRows(n) { this.frozenRows = n; }
  getRange(a, b, c, d) {
    if (typeof a === 'string') {
      const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(a);
      const colNum = s => s.split('').reduce((acc, ch) => acc * 26 + (ch.charCodeAt(0) - 64), 0);
      const c1 = colNum(m[1]), r1 = Number(m[2]);
      const c2 = m[3] ? colNum(m[3]) : c1, r2 = m[4] ? Number(m[4]) : r1;
      return new MockRange(this, r1, c1, r2 - r1 + 1, c2 - c1 + 1);
    }
    return new MockRange(this, a, b, c || 1, d || 1);
  }
}

class MockSpreadsheet {
  constructor(id) {
    this.id = id;
    this.tz = 'America/Denver';
    this.sheets = {};
  }
  getId() { return this.id; }
  getSpreadsheetTimeZone() { return this.tz; }
  setSpreadsheetTimeZone(tz) { this.tz = tz; }
  addTab(name, rows) {
    const sh = new MockSheet(name);
    if (rows) sh.getRange(1, 1, rows.length, rows[0].length).setValues(rows);
    this.sheets[name] = sh;
    return sh;
  }
  getSheetByName(name) { return this.sheets[name] || null; }
  insertSheet(name) { const sh = new MockSheet(name); this.sheets[name] = sh; return sh; }
}

function createGasEnv(ss, propsInit = {}) {
  const props = { ...propsInit };
  const draftsStore = {};
  let draftSeq = 1;
  const gmailThreadsByQuery = {};
  let calEvents = [];
  const triggers = [];

  const env = {
    SpreadsheetApp: { openById: id => (id === ss.getId() ? ss : null) },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: k => (props[k] !== undefined ? props[k] : null),
        setProperty: (k, v) => { props[k] = String(v); },
      })
    },
    LockService: {
      getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} })
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: s => ({ text: s, setMimeType() { return this; } })
    },
    Utilities: {
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      getUuid: () => crypto.randomUUID(),
      computeDigest: (_alg, str) => {
        const buf = crypto.createHash('sha256').update(String(str), 'utf8').digest();
        return Array.from(buf).map(b => (b > 127 ? b - 256 : b));
      },
      formatDate: (date, tz, fmt) => {
        const d = date instanceof Date ? date : new Date(date);
        if (tz === 'UTC') {
          const y = d.getUTCFullYear();
          const mo = String(d.getUTCMonth() + 1).padStart(2, '0');
          const da = String(d.getUTCDate()).padStart(2, '0');
          const h = String(d.getUTCHours()).padStart(2, '0');
          const mi = String(d.getUTCMinutes()).padStart(2, '0');
          return `${y}${mo}${da}T${h}${mi}`;
        }
        const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
          timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
          hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
          timeZoneName: 'shortOffset'
        }).formatToParts(d).map(p => [p.type, p.value]));
        if (fmt === 'yyyy-MM-dd') return `${parts.year}-${parts.month}-${parts.day}`;
        let off = (parts.timeZoneName || 'GMT-7').replace('GMT', '');
        if (/^[+-]\d$/.test(off)) off = off[0] + '0' + off[1] + ':00';
        else if (/^[+-]\d\d$/.test(off)) off = off + ':00';
        else if (off === '') off = '+00:00';
        return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}${off}`;
      }
    },
    GmailApp: {
      search: (q) => gmailThreadsByQuery[q] || [],
      createDraft: (to, subject, body) => {
        const id = 'draft-' + (draftSeq++);
        draftsStore[id] = { id, to, subject, body };
        return {
          getId: () => id,
          update: (t, s, b) => { draftsStore[id] = { id, to: t, subject: s, body: b }; }
        };
      },
      getDraft: (id) => {
        if (!draftsStore[id]) return null;
        return {
          getId: () => id,
          update: (t, s, b) => { draftsStore[id] = { id, to: t, subject: s, body: b }; }
        };
      }
    },
    Calendar: {
      Events: {
        list: () => ({ items: calEvents })
      }
    },
    ScriptApp: {
      getProjectTriggers: () => triggers,
      deleteTrigger: () => {},
      newTrigger: (fn) => {
        const chain = {
          timeBased: () => chain, atHour: () => chain, nearMinute: () => chain,
          everyDays: () => chain, inTimezone: () => chain, onMonthDay: () => chain,
          after: () => chain, forSpreadsheet: () => chain, onEdit: () => chain,
          create: () => { triggers.push({ getHandlerFunction: () => fn }); }
        };
        return chain;
      }
    },
    Logger: { log: () => {} },
    _mock: {
      props,
      draftsStore,
      setGmailQuery: (q, threads) => { gmailThreadsByQuery[q] = threads; },
      setCalEvents: (evs) => { calEvents = evs; }
    }
  };
  return env;
}

module.exports = { MockSpreadsheet, createGasEnv };
