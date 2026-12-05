const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');

const source = fs.readFileSync(path.join(__dirname, '../hestengUdelukkede.gs'), 'utf8');

function sheet(rows) {
  return {
    rows: rows.map(row => row.slice()),
    getLastRow() {
      let last = 0;
      this.rows.forEach((row, i) => {
        if (row.some(value => value !== '' && value !== undefined && value !== null)) last = i + 1;
      });
      return last;
    },
    getRange(r, c, n, m) {
      return {
        getValues: () => Array.from({ length: n }, (_, i) =>
          Array.from({ length: m }, (_, j) => this.rows[r - 1 + i]?.[c - 1 + j] ?? '')),
        clearContent: () => {
          for (let i = r - 1; i < r - 1 + n; i++) {
            if (!this.rows[i]) this.rows[i] = [];
            for (let j = c - 1; j < c - 1 + m; j++) this.rows[i][j] = '';
          }
        },
        setValues: values => {
          values.forEach((row, i) => {
            if (!this.rows[r - 1 + i]) this.rows[r - 1 + i] = [];
            row.forEach((value, j) => { this.rows[r - 1 + i][c - 1 + j] = value; });
          });
        }
      };
    }
  };
}

const excluded = [
  'Oliver ..', 'Tonny Soerensen Dyhrberg', 'Peter Plys',
  'Mathias Hesteng', 'Rikke Westergaard', 'Tom Prtersen', 'Nicolaj Andersen'
];

const playerData = [
  ['Bent', 1500], ['Jens', 1450], ['William', 1420], ['Simon', 1380],
  ['Bjarne Villadsen', 1345], ['Frederik', 1339], ['Jesper', 1320],
  ['Benny', 1300], ['Jens Ole', 1290], ['Hans', 1280], ['Pia', 1250],
  ['Rikke Vestergaard', 1040], ['Tom Petersen', 909],
  ...excluded.map((name, i) => [name, 1200 - i])
];
const tabs = {
  'Udelukkede': sheet([['Navn', 'Status'], ...excluded.map(name => [name, 'Udelukket'])]),
  'Players': sheet([['Navn', 'ELO', 'Dato', 'Aktiv'], ...playerData.map(row => [...row, '', false])]),
  'Tilmelding': sheet([['Med', 'Navn', 'ELO', '', 'Tilmeldte', 28],
    [true, 'Bent', 1500], [false, 'Jens', 1450], [true, 'Pia', 1250],
    [true, 'Tom Petersen', 909], [false, 'Rikke Vestergaard', 1040]]),
  'Øvrige spillere': sheet([['Med', 'Navn', 'ELO'],
    [false, 'Bjarne Villadsen', 1345],
    ...excluded.map((name, i) => [false, name, 1200 - i]),
    [false, 'William', 1420], [false, 'Simon', 1380],
    [false, 'Frederik', 1339], [false, 'Jesper', 1320],
    [false, 'Benny', 1300], [false, 'Jens Ole', 1290],
    [false, 'Hans', 1280]])
};

const context = vm.createContext({
  SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: name => tabs[name] }) },
  Logger: { log: () => {} },
  Set, Map
});
vm.runInContext(source, context);
const names = (tab, column) => tabs[tab].rows.slice(1).map(row => row[column]).filter(Boolean);
const selected = () => tabs.Tilmelding.rows.filter(row => row[0] === true).length +
                     tabs['Øvrige spillere'].rows.filter(row => row[0] === true).length;

const selectedBefore = selected();
const first = context.hestengHaandhaevKlublister_();
assert.equal(first.removedPlayers, 7);
assert.equal(first.removedOevrige, 7);
assert.equal(first.movedTop10, 8);
assert.equal(names('Players', 0).length, 13);
assert.equal(names('Tilmelding', 1).includes('Bjarne Villadsen'), true);
assert.equal(names('Øvrige spillere', 1).includes('Bjarne Villadsen'), false);
assert.equal(names('Tilmelding', 1).includes('Pia'), true);
assert.equal(names('Tilmelding', 1).includes('Rikke Vestergaard'), true);
assert.equal(names('Tilmelding', 1).includes('Tom Petersen'), true);
assert.equal(names('Players', 0).includes('Rikke Vestergaard'), true);
assert.equal(names('Players', 0).includes('Tom Petersen'), true);
for (const name of excluded) {
  assert.equal(names('Players', 0).includes(name), false);
  assert.equal(names('Tilmelding', 1).includes(name), false);
  assert.equal(names('Øvrige spillere', 1).includes(name), false);
}
assert.equal(selected(), selectedBefore);
assert.equal(tabs.Tilmelding.rows[0][5], 28);
const repeat = context.hestengHaandhaevKlublister_();
assert.equal(repeat.playersWritten, false);
assert.equal(repeat.tilmeldingWritten, false);
assert.equal(repeat.oevrigeWritten, false);
console.log('PASS: 7 excluded, top 10, similar names, checks and idempotency');
