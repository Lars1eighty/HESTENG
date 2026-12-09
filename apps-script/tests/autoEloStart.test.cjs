const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const source = fs.readFileSync(path.join(__dirname, '../hestengAutoEloStart.gs'), 'utf8');

function sheet(initial) {
  const sh = {
    rows: initial.map(row => row.slice()),
    hidden: false,
    getLastRow() {
      let last = 0;
      sh.rows.forEach((row, i) => {
        if (row.some(x => x !== '' && x !== undefined && x !== null)) last = i + 1;
      });
      return last;
    },
    getRange(a, b, count, cols) {
      let row = a, col = b, n = count, m = cols;
      if (typeof a === 'string') {
        const match = a.match(/^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
        if (!match) throw new Error('Bad A1: ' + a);
        col = match[1].split('').reduce((sum, c) => sum * 26 + c.charCodeAt(0) - 64, 0);
        row = Number(match[2]);
        m = match[3] ? match[3].charCodeAt(0) - match[1].charCodeAt(0) + 1 : 1;
        n = match[4] ? Number(match[4]) - row + 1 : 1;
      }
      return {
        getValue: () => sh.rows[row - 1]?.[col - 1] ?? '',
        getValues: () => Array.from({ length: n }, (_, i) =>
          Array.from({ length: m }, (_, j) => sh.rows[row - 1 + i]?.[col - 1 + j] ?? '')),
        setValues: values => {
          assert.equal(values.length, n);
          values.forEach((data, i) => {
            assert.equal(data.length, m);
            if (!sh.rows[row - 1 + i]) sh.rows[row - 1 + i] = [];
            data.forEach((value, j) => { sh.rows[row - 1 + i][col - 1 + j] = value; });
          });
        },
        clearContent: () => {
          for (let i = row - 1; i < row - 1 + n; i++) {
            if (!sh.rows[i]) sh.rows[i] = [];
            for (let j = col - 1; j < col - 1 + m; j++) sh.rows[i][j] = '';
          }
        }
      };
    },
    hideSheet() { sh.hidden = true; }
  };
  return sh;
}

let clock = '2026-12-09T17:31:00Z';
class TestDate extends Date {
  constructor(...args) { super(...(args.length ? args : [clock])); }
}
const mockUtilities = {
  formatDate(date, tz, format) {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hour12: false
    }).formatToParts(date);
    const lookup = Object.fromEntries(parts.map(part => [part.type, part.value]));
    if (format === 'yyyyMMdd') return lookup.year + lookup.month + lookup.day;
    if (format === 'HHmm') return lookup.hour + lookup.minute;
    throw new Error('Unexpected format: ' + format);
  }
};

const workbook = {
  sheets: {
    Players: sheet([['Navn', 'ELO'], ['A', 1450], ['B', 1200], ['Away', 999], ['C', 1300]]),
    'Live Aktiv': sheet([['Rank', 'Name', 'ELO'], [1, 'A', 1450],
      [2, 'C', 1300], [3, 'B', 1200], [4, 'Away', 999]]),
    Udelukkede: sheet([['Navn'], ['Away']]),
    DC_Matches: sheet([['MatchID', 'Dato', 'Vinder', 'Taber', 'W', 'L', 'ELO_Processed'],
      ['old', 46359, 'A', 'B', 3, 0, 'X']]),
    LIVE_START_AKTUEL: sheet([['Navn', 'Placering', 'ELO', 'Dato'],
      ['A', 1, 1440, 46359], ['B', 2, 1180, '']])
  },
  getSheetByName(name) { return this.sheets[name] || null; },
  insertSheet(name) {
    if (this.sheets[name]) throw new Error('Duplicate sheet: ' + name);
    return this.sheets[name] = sheet([]);
  }
};
let flushCount = 0;
const installed = [];
const context = vm.createContext({
  Date: TestDate, Set, Map, Number, String, Math, Error, JSON,
  Utilities: mockUtilities,
  SpreadsheetApp: { getActiveSpreadsheet: () => workbook, flush: () => { flushCount++; } },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
  ScriptApp: {
    getProjectTriggers: () => installed,
    newTrigger(handler) {
      const item = { getHandlerFunction: () => handler };
      return { timeBased: () => ({ everyMinutes: n => ({
        create: () => { assert.equal(n, 5); installed.push(item); }
      }) }) };
    }
  },
  Logger: { log: () => {} }
});
vm.runInContext(source, context);
const call = () => context.hestengEloStartTrigger();

assert.equal(call().status, 'udenfor_vindue');
assert.equal(workbook.getSheetByName('LIVE_START_20261210'), null);
clock = '2026-12-10T17:28:00Z'; // 18:28 dansk tid
assert.equal(call().status, 'udenfor_vindue');
clock = '2026-12-10T17:33:00Z'; // 18:33 dansk tid
assert.equal(call().status, 'klar');
assert.equal(workbook.sheets.LIVE_START_AKTUEL.rows[1][3], 46366);
assert.equal(workbook.sheets.LIVE_START_AKTUEL.rows[1][0], 'A');
assert.equal(workbook.sheets.LIVE_START_AKTUEL.rows[2][0], 'C');
assert.equal(workbook.sheets.LIVE_START_AKTUEL.rows[3][0], 'B');
assert.equal(workbook.sheets.LIVE_START_20261210.hidden, true);
const saved = JSON.stringify(workbook.sheets.LIVE_START_20261210.rows);

workbook.sheets.Players.rows[1][1] = 900;
assert.equal(call().status, 'allerede_oprettet');
assert.equal(JSON.stringify(workbook.sheets.LIVE_START_20261210.rows), saved);
assert.equal(workbook.sheets.LIVE_START_AKTUEL.rows[1][2], 1450);

// Recovery from already written archive, never recompute from changed Players.
workbook.sheets.LIVE_START_AKTUEL.rows[1][3] = 46359;
assert.equal(call().status, 'klar');
assert.equal(workbook.sheets.LIVE_START_AKTUEL.rows[1][2], 1450);

// The next Thursday must get a fresh but stable baseline.
clock = '2026-12-17T17:34:00Z';
assert.equal(call().status, 'klar');
assert.equal(workbook.sheets.LIVE_START_AKTUEL.rows[1][3], 46373);
assert.equal(workbook.sheets.LIVE_START_AKTUEL.rows[1][0], 'C');
assert.equal(JSON.stringify(workbook.sheets.LIVE_START_20261210.rows), saved);

// No snapshot after a match was already ELO processed the same day.
clock = '2026-12-24T17:40:00Z';
workbook.sheets.DC_Matches.rows.push(['new', 46380, 'A', 'B', 3, 1, 'X']);
assert.throws(() => call(), /allerede beregnet/);
assert.equal(workbook.getSheetByName('LIVE_START_20261224'), null);

assert.equal(context.hestengInstallerEloStartTrigger().status, 'oprettet');
assert.equal(context.hestengInstallerEloStartTrigger().status, 'eksisterer');
assert.equal(installed.length, 1);
assert.equal(flushCount, 3);

console.log('PASS: ELO snapshot Thu 18:30, idempotent, archived, recovery, new week, preflight, trigger');
