/**
 * HESTENG Legacy: eksisterende regler for udelukkede spillere og top 10.
 *
 * Integration i aktivt Apps Script:
 *   syncTilmeldingsLister();
 *   hestengHaandhaevKlublister_();
 *   copyLiveToAktiv();
 *
 * Dette er IKKE en ændring af DC_Matches eller historiske ELO-resultater.
 * GitHub-ændringer synkroniseres ikke automatisk til Apps Script.
 */
function hestengUdelukketNoegle_(name) {
  return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
}

function hestengHentUdelukkede_(ss) {
  const sheet = ss.getSheetByName('Udelukkede');
  if (!sheet) throw new Error('Fanen Udelukkede mangler. Ingen lister ændret.');
  if (sheet.getLastRow() < 2) return new Set();
  return new Set(sheet.getRange(2, 1, sheet.getLastRow() - 1, 1)
    .getValues().map(row => hestengUdelukketNoegle_(row[0])).filter(Boolean));
}

function hestengLaesListe_(sheet, cols) {
  const n = Math.max(0, sheet.getLastRow() - 1);
  return n ? sheet.getRange(2, 1, n, cols).getValues() : [];
}

/**
 * Ren beregning: udeluk kun navne fra fanen Udelukkede.
 * Top 10 af de resterende Players er altid på Tilmelding.
 * Øvrige spillere forbliver i deres nuværende kategori.
 */
function hestengBeregnKlublister_(players, tilmelding, oevrige, blocked) {
  const key = hestengUdelukketNoegle_;
  const eligible = players.filter(row => key(row[0]) && !blocked.has(key(row[0])));
  const seen = new Set();
  eligible.forEach(row => {
    const k = key(row[0]);
    if (seen.has(k)) throw new Error('Dublet i Players: ' + row[0]);
    seen.add(k);
  });
  const top10 = new Set(eligible.slice()
    .filter(row => Number.isFinite(Number(row[1])))
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 10).map(row => key(row[0])));

  const active = new Map();
  const other = new Map();
  tilmelding.forEach(row => {
    const k = key(row[1]);
    if (k && !blocked.has(k)) active.set(k, row.slice(0, 3));
  });
  oevrige.forEach(row => {
    const k = key(row[1]);
    if (k && !blocked.has(k)) other.set(k, row.slice(0, 3));
  });

  const newActive = [];
  const newOther = [];
  const included = new Set();
  let movedTop10 = 0;
  eligible.forEach(player => {
    const k = key(player[0]);
    const oldActive = active.get(k);
    const oldOther = other.get(k);
    const checked = Boolean((oldActive && oldActive[0] === true) ||
                            (oldOther && oldOther[0] === true));
    const row = [checked, player[0], Number(player[1]) || 0];
    if (active.has(k) || top10.has(k)) {
      newActive.push(row);
      if (!active.has(k) && top10.has(k)) movedTop10++;
    } else {
      newOther.push(row);
    }
    included.add(k);
  });

  // Bevar eventuelle ikke-udelukkede navne, som endnu ikke er i Players.
  active.forEach((row, k) => { if (!included.has(k)) newActive.push(row); });
  other.forEach((row, k) => {
    if (!included.has(k) && !active.has(k)) newOther.push(row);
  });

  newActive.sort((a, b) => Number(b[2]) - Number(a[2]));
  newOther.sort((a, b) => Number(b[2]) - Number(a[2]));
  return { players: eligible, tilmelding: newActive, oevrige: newOther,
           movedTop10: movedTop10, top10: top10 };
}

/** Skriv kun A:D/A:C. Bevar afkrydsningsvalidering, formatering og øvrige kolonner. */
function hestengSkrivListeHvisAendret_(sheet, oldRows, newRows, cols) {
  const before = oldRows.filter(row => row.some(cell => cell !== '' && cell != null));
  if (JSON.stringify(before) === JSON.stringify(newRows)) return false;
  if (oldRows.length) sheet.getRange(2, 1, oldRows.length, cols).clearContent();
  if (newRows.length) sheet.getRange(2, 1, newRows.length, cols).setValues(newRows);
  return true;
}

function hestengHaandhaevKlublister_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const blocked = hestengHentUdelukkede_(ss);
  const p = ss.getSheetByName('Players');
  const t = ss.getSheetByName('Tilmelding');
  const o = ss.getSheetByName('Øvrige spillere');
  if (!p || !t || !o) throw new Error('Mangler Players, Tilmelding eller Øvrige spillere.');

  // Læs og beregn alt før nogen skrivning.
  const beforeP = hestengLaesListe_(p, 4);
  const beforeT = hestengLaesListe_(t, 3);
  const beforeO = hestengLaesListe_(o, 3);
  const after = hestengBeregnKlublister_(beforeP, beforeT, beforeO, blocked);

  const changes = {
    removedPlayers: beforeP.filter(row => blocked.has(hestengUdelukketNoegle_(row[0]))).length,
    removedTilmelding: beforeT.filter(row => blocked.has(hestengUdelukketNoegle_(row[1]))).length,
    removedOevrige: beforeO.filter(row => blocked.has(hestengUdelukketNoegle_(row[1]))).length,
    movedTop10: after.movedTop10
  };
  changes.playersWritten = hestengSkrivListeHvisAendret_(p, beforeP, after.players, 4);
  changes.tilmeldingWritten = hestengSkrivListeHvisAendret_(t, beforeT, after.tilmelding, 3);
  changes.oevrigeWritten = hestengSkrivListeHvisAendret_(o, beforeO, after.oevrige, 3);
  Logger.log('HESTENG klublister: ' + JSON.stringify(changes));
  return changes;
}

// Behold de eksisterende navne fra tidligere kladde og manuel oprydning.
function hestengFjernUdelukkedeFraLister_() { return hestengHaandhaevKlublister_(); }
function hestengRydUdelukkede() { return hestengHaandhaevKlublister_(); }

/** Skriver ikke i arkene. */
function hestengTestUdelukkede() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const blocked = hestengHentUdelukkede_(ss);
  const p = ss.getSheetByName('Players');
  const t = ss.getSheetByName('Tilmelding');
  const o = ss.getSheetByName('Øvrige spillere');
  if (!p || !t || !o) throw new Error('Mangler klublisteark.');
  const result = hestengBeregnKlublister_(
    hestengLaesListe_(p, 4), hestengLaesListe_(t, 3),
    hestengLaesListe_(o, 3), blocked);
  Logger.log('Top 10 flyttes til Tilmelding: ' + result.movedTop10);
  return { top10ToTilmelding: result.movedTop10, exclusions: blocked.size };
}
